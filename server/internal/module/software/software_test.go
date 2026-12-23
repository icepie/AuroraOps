package software

import (
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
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
