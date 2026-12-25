package ops

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"auroraops/internal/middleware"
	"auroraops/internal/module/tunnel"
	"auroraops/internal/pkg/agentproto"
	jwtpkg "auroraops/internal/pkg/jwt"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/gorilla/websocket"
	"gorm.io/gorm"
)

func TestWallpaperBatchReceiptAndPresetDoNotModifyPolicy(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	check(err)
	check(db.AutoMigrate(&OpsDevice{}, &OpsWallpaperPolicy{}, &OpsWallpaperPreset{}))
	check(db.Create(&OpsDevice{ID: 1, Name: "Offline"}).Error)
	policy := OpsWallpaperPolicy{ID: 1, Version: 42, Fit: "center", ServerFilePath: "wallpapers/original.png",
		AutoOnOnline: true, EnforceEnabled: true, EnforceIntervalMin: 120}
	check(db.Create(&policy).Error)
	var imageBytes bytes.Buffer
	check(png.Encode(&imageBytes, image.NewRGBA(image.Rect(0, 0, 4, 4))))
	manager := tunnel.NewManager()
	h := NewHandler(db, manager).WithWallpaperConfig(t.TempDir(), []byte("test"),
		func(_ context.Context, path string) (io.ReadCloser, int64, string, error) {
			return io.NopCloser(bytes.NewReader(imageBytes.Bytes())), int64(imageBytes.Len()), path, nil
		})
	r := gin.New()
	r.Use(func(c *gin.Context) {
		owner := int64(1)
		if c.GetHeader("X-Test-User") == "other" {
			owner = 2
		}
		middleware.SetClaims(c, &jwtpkg.Claims{UserID: owner, RoleKey: "super"})
	})
	r.POST("/batch", h.BatchWallpaper)
	r.GET("/batch/:jobId", h.GetWallpaperJob)
	r.POST("/preset", h.SaveWallpaperPreset)
	r.GET("/admin/opsDevice/wallpaper/:name", h.AgentWallpaperDownload)
	r.GET("/agent", manager.HandleDeviceChannelWS(func(_ context.Context, _, _ string) (uint64, error) {
		return 1, nil
	}, nil))
	call := func(method, route, body, user string, code int) wallpaperReceipt {
		t.Helper()
		req := httptest.NewRequest(method, route, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Test-User", user)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		var data struct {
			Code int              `json:"code"`
			Data wallpaperReceipt `json:"data"`
		}
		check(json.Unmarshal(rec.Body.Bytes(), &data))
		if data.Code != code {
			t.Fatalf("got %s, want code %d", rec.Body.String(), code)
		}
		return data.Data
	}
	call(http.MethodPost, "/preset", `{"name":"Draft","serverFilePath":"other.png","autoOnOnline":true}`, "", 0)
	sync := call(http.MethodPost, "/batch", `{"deviceIds":[1],"serverFilePath":"other.png"}`, "", 0)
	if len(sync.Results) != 1 || sync.Failed != 1 || sync.JobID != "" {
		t.Fatalf("invalid synchronous response: %+v", sync)
	}
	async := call(http.MethodPost, "/batch", `{"deviceIds":[1,1],"serverFilePath":"other.png","async":true}`, "", 0)
	if async.JobID == "" || async.Status != "running" || async.Total != 1 {
		t.Fatalf("invalid initial asynchronous response: %+v", async)
	}
	path := "/batch/" + async.JobID
	call(http.MethodGet, path, "", "other", 404)
	waitForReceipt := func(path string) wallpaperReceipt {
		t.Helper()
		for deadline := time.Now().Add(2 * time.Second); ; {
			result := call(http.MethodGet, path, "", "", 0)
			if result.Status == "completed" {
				return result
			}
			if time.Now().After(deadline) {
				t.Fatal("background batch did not finish")
			}
			time.Sleep(time.Millisecond)
		}
	}
	result := waitForReceipt(path)
	if result.Failed != 1 || len(result.Results) != 1 || result.Results[0].Message != "设备离线" {
		t.Fatalf("invalid final receipt: %+v", result)
	}
	retryBody := `{"retryJobId":"` + async.JobID + `","deviceIds":[1]}`
	call(http.MethodPost, "/batch", retryBody, "", 400)

	// Changing the library file must not change the wallpaper retried from the receipt.
	expected := bytes.Clone(imageBytes.Bytes())
	imageBytes.Reset()
	_, _ = imageBytes.WriteString("replacement")
	server := httptest.NewServer(r)
	defer server.Close()
	agent, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http")+"/agent",
		http.Header{"X-Device-Uuid": {"fixture"}, "Authorization": {"Bearer test-credential"}})
	check(err)
	defer agent.Close()
	for deadline := time.Now().Add(time.Second); !manager.HasAgentChannel(1); {
		if time.Now().After(deadline) {
			t.Fatal("agent did not connect")
		}
		time.Sleep(time.Millisecond)
	}
	retry := call(http.MethodPost, "/batch", retryBody, "", 0)
	check(agent.SetReadDeadline(time.Now().Add(2 * time.Second)))
	var frame agentproto.Frame
	check(agent.ReadJSON(&frame))
	var request struct {
		URL string `json:"url"`
	}
	check(json.Unmarshal(frame.Payload, &request))
	if frame.Type != agentproto.FrameSetWallpaper {
		t.Fatalf("unexpected RPC: %s", frame.Type)
	}
	client := &http.Client{Timeout: time.Second}
	download, err := client.Get(request.URL)
	check(err)
	defer download.Body.Close()
	actual, err := io.ReadAll(download.Body)
	check(err)
	if download.StatusCode != http.StatusOK || !bytes.Equal(actual, expected) {
		t.Fatalf("retry downloaded different wallpaper: status %d", download.StatusCode)
	}
	check(agent.WriteJSON(agentproto.Frame{Type: agentproto.FrameSetWallpaperRes, RequestID: frame.RequestID,
		Payload: json.RawMessage(`{"ok":true,"message":"已应用"}`)}))
	success := waitForReceipt("/batch/" + retry.JobID)
	if success.Succeeded != 1 || success.Failed != 0 {
		t.Fatalf("retry did not record success: %+v", success)
	}

	var saved OpsWallpaperPolicy
	check(db.First(&saved, 1).Error)
	if saved.ServerFilePath != policy.ServerFilePath || saved.Version != policy.Version ||
		!saved.AutoOnOnline || !saved.EnforceEnabled || saved.EnforceIntervalMin != 120 {
		t.Fatalf("manual or preset action rewrote policy: %+v", saved)
	}
}
