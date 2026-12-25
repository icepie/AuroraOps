package software

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"auroraops/internal/module/ops"
	"auroraops/internal/module/tunnel"
	"auroraops/internal/pkg/agentproto"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/gorilla/websocket"
	"gorm.io/gorm"
)

func setupSoftwareTest(t *testing.T) (*Handler, *gin.Engine) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if err := AutoMigrate(db); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	h, err := NewHandler(db, nil, t.TempDir(), "test-software-signing-secret")
	if err != nil {
		t.Fatalf("new handler: %v", err)
	}
	r := gin.New()
	r.GET("/admin/opsSoftware/packages", h.ListPackages)
	r.POST("/admin/opsSoftware/packages", h.CreatePackage)
	r.POST("/admin/opsSoftware/packages/:id/delete", h.DeletePackage)
	r.GET("/admin/opsSoftware/packages/:id/agent-download", h.AgentDownload)
	return h, r
}

func TestPackageUploadSignedDownloadAndDelete(t *testing.T) {
	h, r := setupSoftwareTest(t)

	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	_ = mw.WriteField("name", "Test App")
	_ = mw.WriteField("version", "1.0.0")
	_ = mw.WriteField("platform", "linux")
	_ = mw.WriteField("arch", "arm64")
	fw, err := mw.CreateFormFile("file", "test-app.deb")
	if err != nil {
		t.Fatalf("create form file: %v", err)
	}
	payload := []byte("fake-deb-binary-content")
	_, _ = fw.Write(payload)
	_ = mw.Close()

	req := httptest.NewRequest(http.MethodPost, "/admin/opsSoftware/packages", &body)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("upload status=%d body=%s", rec.Code, rec.Body.String())
	}
	var uploadResp struct {
		Code int     `json:"code"`
		Data Package `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &uploadResp); err != nil || uploadResp.Code != 0 {
		t.Fatalf("unexpected upload resp: %s", rec.Body.String())
	}
	if uploadResp.Data.InstallPreset != "deb" {
		t.Fatalf("expected inferred preset deb, got %q", uploadResp.Data.InstallPreset)
	}

	// Signed download succeeds; tampered signature fails.
	exp := time.Now().Add(5 * time.Minute).Unix()
	sig := h.signDownload(uploadResp.Data.ID, exp)
	dlReq := httptest.NewRequest(http.MethodGet, "/admin/opsSoftware/packages/1/agent-download?exp="+
		strconvI64(exp)+"&sig="+sig, nil)
	dlRec := httptest.NewRecorder()
	r.ServeHTTP(dlRec, dlReq)
	if dlRec.Code != http.StatusOK || !bytes.Equal(dlRec.Body.Bytes(), payload) {
		t.Fatalf("signed download failed: status=%d len=%d", dlRec.Code, dlRec.Body.Len())
	}

	badReq := httptest.NewRequest(http.MethodGet, "/admin/opsSoftware/packages/1/agent-download?exp="+
		strconvI64(exp)+"&sig=deadbeef", nil)
	badRec := httptest.NewRecorder()
	r.ServeHTTP(badRec, badReq)
	if badRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for bad signature, got %d", badRec.Code)
	}

	// Delete package.
	delReq := httptest.NewRequest(http.MethodPost, "/admin/opsSoftware/packages/1/delete", nil)
	delRec := httptest.NewRecorder()
	r.ServeHTTP(delRec, delReq)
	if delRec.Code != http.StatusOK {
		t.Fatalf("delete failed: %d", delRec.Code)
	}
}

func strconvI64(v int64) string {
	return json.Number(string(bytes.TrimSpace([]byte(
		func() string {
			b, _ := json.Marshal(v)
			return string(b)
		}(),
	)))).String()
}

func TestDeployCountsAndRetryUsesOriginalOptions(t *testing.T) {
	h, router := setupSoftwareTest(t)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	check(h.db.AutoMigrate(&ops.OpsDevice{}))
	router.POST("/admin/opsSoftware/deploy", h.Deploy)
	router.GET("/admin/opsSoftware/tasks/:id", h.GetTask)
	pkg := Package{Name: "Linux App", Platform: "linux", Arch: "arm64"}
	check(h.db.Create(&pkg).Error)
	devices := []ops.OpsDevice{
		{ID: 1, Name: "Linux", OsName: "Kylin", Architecture: "aarch64"},
		{ID: 2, Name: "Windows", OsName: "Windows", Architecture: "arm64"},
	}
	check(h.db.Create(&devices).Error)

	type details struct {
		Task  Task       `json:"task"`
		Items []TaskItem `json:"items"`
	}
	call := func(method, path, body string, code int) details {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		var result struct {
			Code int     `json:"code"`
			Data details `json:"data"`
		}
		check(json.Unmarshal(rec.Body.Bytes(), &result))
		if result.Code != code {
			t.Fatalf("got %s, want code %d", rec.Body.String(), code)
		}
		return result.Data
	}

	first := call(http.MethodPost, "/admin/opsSoftware/deploy",
		fmt.Sprintf(`{"packageId":%d,"deviceIds":[1,2],"installArgs":"--original","timeoutSec":245}`, pkg.ID), 0)
	if first.Task.Queued != 1 || first.Task.Failed != 1 || first.Task.Running != 0 ||
		first.Task.Status != "queued" || first.Task.FinishedAt != nil || first.Items[1].Code != "platform_mismatch" {
		t.Fatalf("unexpected initial task: %+v", first)
	}
	check(h.db.Model(&ops.OpsDevice{}).Where("id = ?", 2).Update("os_name", "Linux").Error)
	h.SetDeviceScope(func(_ *gin.Context, ids []uint64) []uint64 {
		var result []uint64
		for _, id := range ids {
			if id == 2 {
				result = append(result, id)
			}
		}
		return result
	})
	retryBody := fmt.Sprintf(`{"retryTaskId":%d,"packageId":999,"deviceIds":[1,2],"installArgs":"--other","timeoutSec":20}`, first.Task.ID)
	second := call(http.MethodPost, "/admin/opsSoftware/deploy", retryBody, 0)
	if second.Task.ID == first.Task.ID || second.Task.PackageID != pkg.ID || second.Task.TimeoutSec != 245 ||
		len(second.Items) != 1 || second.Items[0].DeviceID != 2 || second.Items[0].Status != "queued" {
		t.Fatalf("unexpected retry: %+v", second)
	}
	var stored TaskItem
	check(h.db.First(&stored, second.Items[0].ID).Error)
	if stored.InstallArgs != "--original" {
		t.Fatalf("retry used incorrect options: %+v", stored)
	}

	check(h.db.Model(&stored).Update("status", "running").Error)
	running := call(http.MethodGet, fmt.Sprintf("/admin/opsSoftware/tasks/%d", second.Task.ID), "", 0)
	if running.Task.Status != "running" || running.Task.Running != 1 || running.Task.Queued != 0 || running.Task.FinishedAt != nil {
		t.Fatalf("unexpected running status: %+v", running.Task)
	}
	check(h.db.Delete(&pkg).Error)
	call(http.MethodPost, "/admin/opsSoftware/deploy", retryBody, 404)
}

func TestDeployRollsBackWhenTaskItemsCannotBeSaved(t *testing.T) {
	h, router := setupSoftwareTest(t)
	if err := h.db.AutoMigrate(&ops.OpsDevice{}); err != nil {
		t.Fatal(err)
	}
	pkg := Package{Name: "App", Platform: "all", Arch: "all"}
	if err := h.db.Create(&pkg).Error; err != nil {
		t.Fatal(err)
	}
	if err := h.db.Migrator().DropTable(&TaskItem{}); err != nil {
		t.Fatal(err)
	}
	router.POST("/admin/opsSoftware/deploy", h.Deploy)
	req := httptest.NewRequest(http.MethodPost, "/admin/opsSoftware/deploy",
		strings.NewReader(fmt.Sprintf(`{"packageId":%d,"deviceIds":[1]}`, pkg.ID)))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	var result struct {
		Code int `json:"code"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil || result.Code != 500 {
		t.Fatalf("should reject unpersisted task: %s", rec.Body.String())
	}
	var count int64
	if err := h.db.Model(&Task{}).Count(&count).Error; err != nil || count != 0 {
		t.Fatalf("task was not rolled back: count=%d, err=%v", count, err)
	}
}

func TestQueuedInstallStartsWhenAgentConnectsWithOriginalTimeout(t *testing.T) {
	h, router := setupSoftwareTest(t)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	sql, err := h.db.DB()
	check(err)
	sql.SetMaxOpenConns(1)
	check(h.db.AutoMigrate(&ops.OpsDevice{}))
	check(h.db.Create(&ops.OpsDevice{ID: 1, Name: "终端", OsName: "Kylin"}).Error)
	pkg := Package{Name: "App", Platform: "linux", Arch: "all", InstallPreset: "custom"}
	check(h.db.Create(&pkg).Error)
	h.tunnel = tunnel.NewManager()
	router.POST("/deploy", h.Deploy)
	router.GET("/agent", h.tunnel.HandleDeviceChannelWS(func(_ context.Context, id, credential string) (uint64, error) {
		if id == "test-device" && credential == "test-credential" {
			return 1, nil
		}
		return 0, fmt.Errorf("unknown test agent")
	}, nil))
	server := httptest.NewServer(router)
	defer server.Close()

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/deploy", strings.NewReader(
		fmt.Sprintf(`{"packageId":%d,"deviceIds":[1],"timeoutSec":237,"customCommand":"printf fixture"}`, pkg.ID)))
	req.Header.Set("Content-Type", "application/json")
	router.ServeHTTP(rec, req)
	var queued struct {
		Code int `json:"code"`
		Data struct {
			Task Task `json:"task"`
		} `json:"data"`
	}
	check(json.Unmarshal(rec.Body.Bytes(), &queued))
	if queued.Code != 0 || queued.Data.Task.Status != "queued" {
		t.Fatalf("expected queued task, got %s", rec.Body.String())
	}

	header := http.Header{"X-Device-Uuid": {"test-device"}, "Authorization": {"Bearer test-credential"}}
	agent, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http")+"/agent", header)
	check(err)
	defer agent.Close()
	check(agent.SetReadDeadline(time.Now().Add(2 * time.Second)))
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		h.OnDeviceOnline(context.Background(), 1)
	}()
	var rpc agentproto.Frame
	check(agent.ReadJSON(&rpc))
	var install struct {
		Command string `json:"command"`
		Timeout int    `json:"timeoutSec"`
	}
	check(json.Unmarshal(rpc.Payload, &install))
	if rpc.Type != agentproto.FrameExecCommand || install.Timeout != 237 || !strings.Contains(install.Command, "printf fixture") {
		t.Fatalf("queued execution lost its original settings: %+v", install)
	}
	check(agent.WriteJSON(agentproto.Frame{Type: agentproto.FrameExecCommandRes, RequestID: rpc.RequestID,
		Payload: json.RawMessage(`{"exitCode":0,"stdout":"installed"}`)}))
	select {
	case <-finished:
	case <-time.After(2 * time.Second):
		t.Fatal("queued install did not finish")
	}
	var task Task
	check(h.db.First(&task, queued.Data.Task.ID).Error)
	if task.Status != "completed" || task.Succeeded != 1 || task.Queued != 0 || task.FinishedAt == nil {
		t.Fatalf("queued task did not reach completion: %+v", task)
	}
}
