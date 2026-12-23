package software

import (
	"bytes"
	"context"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"testing"

	"auroraops/internal/module/ops"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func setupSoftwareTestHandler(t *testing.T) (*Handler, *gorm.DB) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	gdb, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if err := AutoMigrate(gdb); err != nil {
		t.Fatalf("automigrate software: %v", err)
	}
	if err := gdb.AutoMigrate(&ops.OpsDevice{}); err != nil {
		t.Fatalf("automigrate device: %v", err)
	}
	h, err := NewHandler(gdb, nil, t.TempDir(), "test-secret-1234567890")
	if err != nil {
		t.Fatalf("new handler: %v", err)
	}
	return h, gdb
}

func TestPlatformScriptRoutingAndAutoEnrollQueue(t *testing.T) {
	h, gdb := setupSoftwareTestHandler(t)

	scripts := []PlatformScript{
		{
			Platform:    "linux",
			Arch:        "arm64",
			Shell:       "bash",
			Prepare:     "echo prepare-step",
			PreInstall:  "echo pre-install-step",
			Script:      "echo arm64-install {file}",
			PostInstall: "echo post-install-step",
			Verify:      "echo verify-step",
		},
		{Platform: "linux", Arch: "all", Shell: "bash", Script: "echo linux-generic {file}"},
		{Platform: "windows", Arch: "amd64", Shell: "powershell", Script: "Write-Output win64"},
	}
	rawScripts, _ := json.Marshal(scripts)
	pkg := Package{
		Name:                "OpsHelper",
		Version:             "1.2.0",
		Category:            "运维脚本",
		Platform:            "all",
		Arch:                "all",
		Filename:            "script-only",
		InstallPreset:       "custom",
		InstallScriptsJSON:  string(rawScripts),
		AutoInstallOnEnroll: true,
		AutoInstallOnOnline: true,
	}
	if err := gdb.Create(&pkg).Error; err != nil {
		t.Fatalf("create pkg: %v", err)
	}

	armDev := ops.OpsDevice{Name: "Kylin-ARM", OsName: "Kylin V10 Linux", Architecture: "aarch64"}
	cmd := buildDeviceInstallCommand(pkg, armDev, "", "", "")
	expectedArm := "set -e\nif [ \"$(id -u)\" -eq 0 ]; then sudo() { \"$@\"; }; fi\necho prepare-step\necho pre-install-step\necho arm64-install \"$tmp\"\necho post-install-step\necho verify-step"
	if cmd != expectedArm {
		t.Fatalf("unexpected arm64 lifecycle script:\ngot:\n%s\nwant:\n%s", cmd, expectedArm)
	}

	amdDev := ops.OpsDevice{Name: "Ubuntu-X64", OsName: "Ubuntu Linux", Architecture: "x86_64"}
	cmd2 := buildDeviceInstallCommand(pkg, amdDev, "", "", "")
	if cmd2 != "set -e\nif [ \"$(id -u)\" -eq 0 ]; then sudo() { \"$@\"; }; fi\necho linux-generic \"$tmp\"" {
		t.Fatalf("unexpected linux fallback routing: %q", cmd2)
	}

	if err := gdb.Create(&armDev).Error; err != nil {
		t.Fatalf("create dev: %v", err)
	}
	h.OnDeviceEnrolled(context.Background(), armDev.ID)

	var queued []TaskItem
	if err := gdb.Where("device_id = ? AND status = ?", armDev.ID, "queued").Find(&queued).Error; err != nil {
		t.Fatalf("query queued: %v", err)
	}
	if len(queued) != 1 || queued[0].PackageID != pkg.ID {
		t.Fatalf("expected 1 queued auto-enroll item, got %+v", queued)
	}
}

func TestExportAndImportAospkgRoundTrip(t *testing.T) {
	h1, _ := setupSoftwareTestHandler(t)
	h2, gdb2 := setupSoftwareTestHandler(t)

	r1 := gin.New()
	r1.POST("/packages", h1.CreatePackage)
	r1.POST("/export", h1.ExportPackages)

	// Upload a file-backed package into server 1
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	_ = mw.WriteField("name", "KylinAgentTool")
	_ = mw.WriteField("version", "2.3.4")
	_ = mw.WriteField("category", "系统工具")
	_ = mw.WriteField("description", "测试工具包")
	_ = mw.WriteField("autoInstallOnOnline", "true")
	_ = mw.WriteField("installScripts", `[{"platform":"linux","arch":"arm64","shell":"bash","script":"bash {file}"}]`)
	fw, _ := mw.CreateFormFile("file", "tool-linux-arm64.sh")
	_, _ = fw.Write([]byte("#!/bin/sh\necho hello\n"))
	_ = mw.Close()

	req := httptest.NewRequest(http.MethodPost, "/packages", &body)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	w := httptest.NewRecorder()
	r1.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("create failed: %d %s", w.Code, w.Body.String())
	}
	var createRes struct {
		Data Package `json:"data"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &createRes)
	if createRes.Data.ID == 0 {
		t.Fatalf("expected package id, got %s", w.Body.String())
	}

	// Export .aospkg from server 1
	expReq := httptest.NewRequest(http.MethodPost, "/export", bytes.NewBufferString(`{"packageIds":[1]}`))
	expReq.Header.Set("Content-Type", "application/json")
	expW := httptest.NewRecorder()
	r1.ServeHTTP(expW, expReq)
	if expW.Code != http.StatusOK || expW.Body.Len() == 0 {
		t.Fatalf("export failed: %d", expW.Code)
	}

	// Import .aospkg into server 2
	r2 := gin.New()
	r2.POST("/import", h2.ImportPackages)
	var impBody bytes.Buffer
	imw := multipart.NewWriter(&impBody)
	ifw, _ := imw.CreateFormFile("file", "bundle.aospkg")
	_, _ = ifw.Write(expW.Body.Bytes())
	_ = imw.Close()

	impReq := httptest.NewRequest(http.MethodPost, "/import", &impBody)
	impReq.Header.Set("Content-Type", imw.FormDataContentType())
	impW := httptest.NewRecorder()
	r2.ServeHTTP(impW, impReq)
	if impW.Code != http.StatusOK {
		t.Fatalf("import failed: %d %s", impW.Code, impW.Body.String())
	}

	var importedPkgs []Package
	if err := gdb2.Find(&importedPkgs).Error; err != nil || len(importedPkgs) != 1 {
		t.Fatalf("expected 1 imported pkg in server 2, got %d (err=%v)", len(importedPkgs), err)
	}
	importedPkgs[0].hydrateScripts()
	if importedPkgs[0].Name != "KylinAgentTool" || importedPkgs[0].Category != "系统工具" ||
		!importedPkgs[0].AutoInstallOnOnline || len(importedPkgs[0].InstallScripts) != 1 ||
		importedPkgs[0].SHA256 != createRes.Data.SHA256 {
		t.Fatalf("imported pkg mismatch: %+v", importedPkgs[0])
	}
}
