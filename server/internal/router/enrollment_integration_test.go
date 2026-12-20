package router_test

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"auroraops/internal/config"
	"auroraops/internal/module/auth"
	"auroraops/internal/module/enrollment"
	"auroraops/internal/module/ops"
	"auroraops/internal/module/system"
	"auroraops/internal/module/tunnel"
	"auroraops/internal/pkg/db"
	jwtpkg "auroraops/internal/pkg/jwt"
	"auroraops/internal/pkg/password"
	"auroraops/internal/pkg/rbac"
	"auroraops/internal/router"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

func TestEnrollmentHTTPSLoopbackTLSVerificationAndRBAC(t *testing.T) {
	cfg := config.Default()
	cfg.Server.Mode = "test"
	cfg.Server.StaticAdminDir = ""
	cfg.Database.Driver = "sqlite"
	cfg.Database.DSN = "file:enroll_tls_rbac?mode=memory&cache=shared"
	cfg.RBAC.ModelPath = ""

	gdb, err := db.Open(cfg.Database)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	if err := system.AutoMigrate(gdb); err != nil {
		t.Fatalf("system migrate: %v", err)
	}
	if err := auth.AutoMigrateSessions(gdb); err != nil {
		t.Fatalf("auth migrate: %v", err)
	}
	if err := ops.AutoMigrate(gdb); err != nil {
		t.Fatalf("ops migrate: %v", err)
	}
	if err := enrollment.AutoMigrate(gdb); err != nil {
		t.Fatalf("enrollment migrate: %v", err)
	}

	enforcer, err := rbac.New(gdb, "", cfg.Database.TablePrefix, cfg.RBAC.SuperRoleKey)
	if err != nil {
		t.Fatalf("rbac: %v", err)
	}
	sysSvc := system.NewService(gdb, enforcer)
	tunnelMgr := tunnel.NewManager()
	jwtMgr := jwtpkg.NewManager(cfg.JWT.Secret, cfg.JWT.Issuer, cfg.JWT.ExpireHours)

	superRole := system.AdminRole{Name: "Super", Key: "super", Status: system.StatusEnabled}
	viewerRole := system.AdminRole{Name: "Viewer", Key: "viewer", Status: system.StatusEnabled}
	gdb.Create(&superRole)
	gdb.Create(&viewerRole)

	superHash, _ := password.Hash("super-pass")
	viewerHash, _ := password.Hash("viewer-pass")
	gdb.Create(&system.AdminMember{Username: "admin", RealName: "Admin", RoleID: superRole.ID, PasswordHash: superHash, Status: system.StatusEnabled})
	gdb.Create(&system.AdminMember{Username: "viewer", RealName: "Viewer", RoleID: viewerRole.ID, PasswordHash: viewerHash, Status: system.StatusEnabled})

	enrollSvc := enrollment.NewService(gdb, tunnelMgr, filepath.Join(t.TempDir(), "imgs"), "AuroraOps-TLS-Test")
	engine := router.New(router.Dependencies{
		Config:   cfg,
		JWT:      jwtMgr,
		Enforcer: enforcer,
		AuthH:    auth.NewHandler(sysSvc, jwtMgr, auth.NewSessionStore(gdb)),
		SysH:     system.NewHandler(sysSvc),
		OpsH:     ops.NewHandler(gdb, tunnelMgr),
		EnrollH:  enrollment.NewHandler(enrollSvc),
		Tunnel:   tunnelMgr,
	})

	tlsSrv := httptest.NewTLSServer(engine)
	defer tlsSrv.Close()

	// 1. Strict TLS negative test: default client (does NOT trust synthetic CA) MUST fail.
	untrustedClient := &http.Client{
		Transport: &http.Transport{
			TLSClientConfig: &tls.Config{
				MinVersion: tls.VersionTLS12,
				RootCAs:    x509.NewCertPool(), // empty trust pool
			},
		},
	}
	if _, err := untrustedClient.Get(tlsSrv.URL + "/api/v1/client/server-info"); err == nil {
		t.Fatal("expected untrusted TLS certificate to be rejected")
	}

	// 2. Trusted CA client (strict certificate verification enabled, never InsecureSkipVerify).
	certPool := x509.NewCertPool()
	certPool.AddCert(tlsSrv.Certificate())
	trustedClient := &http.Client{
		Transport: &http.Transport{
			TLSClientConfig: &tls.Config{
				MinVersion: tls.VersionTLS12,
				RootCAs:    certPool,
			},
		},
	}

	// 3. Login as admin and viewer; verify viewer is blocked from issuing enrollment tokens.
	adminToken := loginOverClient(t, trustedClient, tlsSrv.URL, "admin", "super-pass")
	viewerToken := loginOverClient(t, trustedClient, tlsSrv.URL, "viewer", "viewer-pass")

	req, _ := http.NewRequest(http.MethodPost, tlsSrv.URL+"/admin/enrollment/tokens", bytes.NewBufferString(`{"label":"unauth"}`))
	req.Header.Set("Authorization", "Bearer "+viewerToken)
	req.Header.Set("Content-Type", "application/json")
	resp, err := trustedClient.Do(req)
	if err != nil {
		t.Fatalf("viewer token req: %v", err)
	}
	var viewerBody struct {
		Code int `json:"code"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&viewerBody)
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden && viewerBody.Code != 403 {
		t.Fatalf("expected viewer to be forbidden (http 403 or envelope code 403), got http=%d code=%d", resp.StatusCode, viewerBody.Code)
	}

	// 4. Admin issues one-time enrollment token over HTTPS.
	req, _ = http.NewRequest(http.MethodPost, tlsSrv.URL+"/admin/enrollment/tokens", bytes.NewBufferString(`{"label":"tls-loopback","ttlMinutes":15}`))
	req.Header.Set("Authorization", "Bearer "+adminToken)
	req.Header.Set("Content-Type", "application/json")
	resp, err = trustedClient.Do(req)
	if err != nil {
		t.Fatalf("admin token req: %v", err)
	}
	defer resp.Body.Close()
	var issueBody struct {
		Code int `json:"code"`
		Data struct {
			EnrollmentToken string `json:"enrollmentToken"`
		} `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&issueBody); err != nil || issueBody.Data.EnrollmentToken == "" {
		t.Fatalf("decode issued token failed: code=%d err=%v", issueBody.Code, err)
	}

	// 5. Client enrolls over HTTPS using strict CA verification.
	enrollPayload, _ := json.Marshal(map[string]any{
		"enrollmentToken": issueBody.Data.EnrollmentToken,
		"deviceUuid":      uuid.NewString(),
		"deviceName":      "tls-client-01",
		"clientCore":      "go",
		"clientGui":       "mygo",
		"profileValues":   map[string]any{},
	})
	resp2, err := trustedClient.Post(tlsSrv.URL+"/api/v1/client/enrollment/register", "application/json", bytes.NewReader(enrollPayload))
	if err != nil {
		t.Fatalf("client enroll over TLS: %v", err)
	}
	defer resp2.Body.Close()
	if resp2.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on valid enrollment, got %d", resp2.StatusCode)
	}
	var regBody struct {
		Code int `json:"code"`
		Data struct {
			DeviceID         uint64 `json:"deviceId"`
			BindingState     string `json:"bindingState"`
			Online           bool   `json:"online"`
			DeviceCredential string `json:"deviceCredential"`
		} `json:"data"`
	}
	if err := json.NewDecoder(resp2.Body).Decode(&regBody); err != nil {
		t.Fatalf("decode enroll result: %v", err)
	}
	if regBody.Data.DeviceID == 0 || regBody.Data.BindingState != "enrolled" || regBody.Data.Online || regBody.Data.DeviceCredential == "" {
		t.Fatalf("unexpected enroll result: %+v", regBody.Data)
	}
}

func loginOverClient(t *testing.T, client *http.Client, baseURL, username, pass string) string {
	t.Helper()
	body, _ := json.Marshal(map[string]string{"username": username, "password": pass})
	resp, err := client.Post(baseURL+"/admin/site/accountLogin", "application/json", bytes.NewReader(body))
	if err != nil {
		t.Fatalf("login %s: %v", username, err)
	}
	defer resp.Body.Close()
	var parsed struct {
		Data struct {
			Token string `json:"token"`
		} `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil || parsed.Data.Token == "" {
		t.Fatalf("login %s decode failed: %v", username, err)
	}
	return parsed.Data.Token
}

func TestEnrollmentImageRBACAndDeviceScoping(t *testing.T) {
	tmpDir := t.TempDir()
	cfg := config.Default()
	cfg.Server.Mode = "test"
	cfg.Server.StaticAdminDir = ""
	cfg.Server.EnrollmentImageDir = filepath.Join(tmpDir, "private-enroll-images")
	cfg.Database.Driver = "sqlite"
	cfg.Database.DSN = filepath.Join(tmpDir, "enroll_images.sqlite")
	cfg.RBAC.ModelPath = ""

	gdb, err := db.Open(cfg.Database)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	for _, m := range []func(*gorm.DB) error{
		system.AutoMigrate,
		auth.AutoMigrateSessions,
		ops.AutoMigrate,
		enrollment.AutoMigrate,
	} {
		if err := m(gdb); err != nil {
			t.Fatalf("migrate: %v", err)
		}
	}
	if err := system.EnsureDeviceAndEnrollmentMenus(context.Background(), gdb); err != nil {
		t.Fatalf("ensure enrollment menus: %v", err)
	}

	enforcer, err := rbac.New(gdb, "", cfg.Database.TablePrefix, cfg.RBAC.SuperRoleKey)
	if err != nil {
		t.Fatalf("rbac: %v", err)
	}
	sysSvc := system.NewService(gdb, enforcer)
	tunnelMgr := tunnel.NewManager()
	jwtMgr := jwtpkg.NewManager(cfg.JWT.Secret, cfg.JWT.Issuer, cfg.JWT.ExpireHours)

	superRole := system.AdminRole{Name: "Super", Key: "super", Status: system.StatusEnabled}
	noImgRole := system.AdminRole{Name: "EnrollNoImg", Key: "enroll_no_img", Status: system.StatusEnabled}
	withImgRole := system.AdminRole{Name: "EnrollWithImg", Key: "enroll_with_img", Status: system.StatusEnabled}
	gdb.Create(&superRole)
	gdb.Create(&noImgRole)
	gdb.Create(&withImgRole)

	var enrollMenu, imgBtn system.AdminMenu
	if err := gdb.Where("name = ?", "settings_enrollment").First(&enrollMenu).Error; err != nil {
		t.Fatalf("load settings_enrollment menu: %v", err)
	}
	if err := gdb.Where("name = ?", "settings_enrollment_images").First(&imgBtn).Error; err != nil {
		t.Fatalf("load settings_enrollment_images button permission: %v", err)
	}
	if imgBtn.Type != 3 || imgBtn.Permissions != "GET:/enrollment/images/*" {
		t.Fatalf("unexpected image button permission: %+v", imgBtn)
	}

	if err := sysSvc.UpdateRolePermissions(context.Background(), noImgRole.ID, []int64{enrollMenu.ID}); err != nil {
		t.Fatalf("grant noImgRole: %v", err)
	}
	if err := sysSvc.UpdateRolePermissions(context.Background(), withImgRole.ID, []int64{enrollMenu.ID, imgBtn.ID}); err != nil {
		t.Fatalf("grant withImgRole: %v", err)
	}

	superHash, _ := password.Hash("super-pass")
	noImgHash, _ := password.Hash("noimg-pass")
	withImgHash, _ := password.Hash("withimg-pass")
	gdb.Create(&system.AdminMember{Username: "admin", RealName: "Admin", RoleID: superRole.ID, PasswordHash: superHash, Status: system.StatusEnabled})
	gdb.Create(&system.AdminMember{Username: "noimg", RealName: "NoImg", RoleID: noImgRole.ID, PasswordHash: noImgHash, Status: system.StatusEnabled})
	gdb.Create(&system.AdminMember{Username: "withimg", RealName: "WithImg", RoleID: withImgRole.ID, PasswordHash: withImgHash, Status: system.StatusEnabled})

	imgDir, err := enrollment.ValidateStorageDir(cfg.Server.EnrollmentImageDir, cfg.Server.StaticAdminDir)
	if err != nil {
		t.Fatalf("validate storage dir: %v", err)
	}
	enrollSvc := enrollment.NewService(gdb, tunnelMgr, imgDir, "AuroraOps-ImgTest")
	engine := router.New(router.Dependencies{
		Config:   cfg,
		JWT:      jwtMgr,
		Enforcer: enforcer,
		AuthH:    auth.NewHandler(sysSvc, jwtMgr, auth.NewSessionStore(gdb)),
		SysH:     system.NewHandler(sysSvc),
		OpsH:     ops.NewHandler(gdb, tunnelMgr),
		EnrollH:  enrollment.NewHandler(enrollSvc),
		Tunnel:   tunnelMgr,
	})

	superTok := login(t, engine, "admin", "super-pass")
	noImgTok := login(t, engine, "noimg", "noimg-pass")
	withImgTok := login(t, engine, "withimg", "withimg-pass")

	// Define image field
	saveFieldEnv := doJSON(t, engine, http.MethodPost, "/admin/enrollment/fields/save", superTok, map[string]any{
		"fieldKey":   "device_photo",
		"label":      "设备外观照片",
		"fieldType":  "image",
		"enabled":    true,
		"configJson": `{"maxImages":2,"maxImageBytes":1048576}`,
	})
	if saveFieldEnv.Code != 0 {
		t.Fatalf("save image field failed: %+v", saveFieldEnv)
	}

	// Issue two tokens and stage a valid PNG for device A
	tokAEnv := doJSON(t, engine, http.MethodPost, "/admin/enrollment/tokens", superTok, map[string]any{"label": "img-dev-a", "ttlMinutes": 15})
	tokA := tokAEnv.Data.(map[string]any)["enrollmentToken"].(string)
	tokBEnv := doJSON(t, engine, http.MethodPost, "/admin/enrollment/tokens", superTok, map[string]any{"label": "img-dev-b", "ttlMinutes": 15})
	tokB := tokBEnv.Data.(map[string]any)["enrollmentToken"].(string)

	pngImg := image.NewRGBA(image.Rect(0, 0, 8, 8))
	pngImg.Set(0, 0, color.RGBA{R: 16, G: 185, B: 129, A: 255})
	var pngBuf bytes.Buffer
	if err := png.Encode(&pngBuf, pngImg); err != nil {
		t.Fatal(err)
	}
	pngBytes := pngBuf.Bytes()

	var mpBody bytes.Buffer
	mw := multipart.NewWriter(&mpBody)
	_ = mw.WriteField("fieldKey", "device_photo")
	fw, _ := mw.CreateFormFile("file", "unit.png")
	_, _ = fw.Write(pngBytes)
	_ = mw.Close()

	stageReq := httptest.NewRequest(http.MethodPost, "/api/v1/client/enrollment/images", &mpBody)
	stageReq.Header.Set("Content-Type", mw.FormDataContentType())
	stageReq.Header.Set("X-Enrollment-Token", tokA)
	stageRec := httptest.NewRecorder()
	engine.ServeHTTP(stageRec, stageReq)
	if stageRec.Code != http.StatusOK {
		t.Fatalf("stage image failed: status=%d body=%s", stageRec.Code, stageRec.Body.String())
	}
	var stageEnv struct {
		Code int `json:"code"`
		Data struct {
			FileID string `json:"fileId"`
		} `json:"data"`
	}
	if err := json.Unmarshal(stageRec.Body.Bytes(), &stageEnv); err != nil || stageEnv.Data.FileID == "" {
		t.Fatalf("decode staged image: %v raw=%s", err, stageRec.Body.String())
	}
	fileID := stageEnv.Data.FileID

	getImg := func(path, bearer string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		rec := httptest.NewRecorder()
		engine.ServeHTTP(rec, req)
		return rec
	}

	// 1. Uncommitted staged image must NOT be served even to super admin.
	if rec := getImg("/admin/enrollment/images/"+fileID+"?deviceId=1", superTok); rec.Code != http.StatusNotFound || bytes.Equal(rec.Body.Bytes(), pngBytes) {
		t.Fatalf("uncommitted image must be denied (404), got status=%d len=%d", rec.Code, rec.Body.Len())
	}

	// Register Device A (commits fileID) and Device B (no image).
	regA := doJSON(t, engine, http.MethodPost, "/api/v1/client/enrollment/register", "", map[string]any{
		"enrollmentToken": tokA,
		"deviceUuid":      uuid.NewString(),
		"deviceName":      "img-device-a",
		"profileValues":   map[string]any{"device_photo": []string{fileID}},
	})
	if regA.Code != 0 {
		t.Fatalf("register device A: %+v", regA)
	}
	devAID := uint64(regA.Data.(map[string]any)["deviceId"].(float64))

	regB := doJSON(t, engine, http.MethodPost, "/api/v1/client/enrollment/register", "", map[string]any{
		"enrollmentToken": tokB,
		"deviceUuid":      uuid.NewString(),
		"deviceName":      "img-device-b",
		"profileValues":   map[string]any{},
	})
	if regB.Code != 0 {
		t.Fatalf("register device B: %+v", regB)
	}
	devBID := uint64(regB.Data.(map[string]any)["deviceId"].(float64))

	validPath := fmt.Sprintf("/admin/enrollment/images/%s?deviceId=%d", fileID, devAID)

	// 2. Unauthenticated caller -> default deny (401), never exposes blob bytes.
	unauthRec := getImg(validPath, "")
	if unauthRec.Code == http.StatusOK && bytes.Equal(unauthRec.Body.Bytes(), pngBytes) {
		t.Fatal("unauthenticated caller must never receive enrollment image blob")
	}
	if !strings.Contains(unauthRec.Body.String(), `"code":401`) && unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated image fetch, got status=%d body=%s", unauthRec.Code, unauthRec.Body.String())
	}

	// 3. Authenticated caller with settings_enrollment ONLY (default deny without image permission) -> 403.
	noImgRec := getImg(validPath, noImgTok)
	if bytes.Equal(noImgRec.Body.Bytes(), pngBytes) || (!strings.Contains(noImgRec.Body.String(), `"code":403`) && noImgRec.Code != http.StatusForbidden) {
		t.Fatalf("expected 403 default deny without settings_enrollment_images, got status=%d body=%s", noImgRec.Code, noImgRec.Body.String())
	}

	// 4. Authorized caller (withImgTok): missing deviceId -> 400, wrong deviceId -> 404, invalid fileId -> 400.
	if rec := getImg("/admin/enrollment/images/"+fileID, withImgTok); !strings.Contains(rec.Body.String(), `"code":400`) && rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 when deviceId is omitted, got status=%d body=%s", rec.Code, rec.Body.String())
	}
	wrongDevPath := fmt.Sprintf("/admin/enrollment/images/%s?deviceId=%d", fileID, devBID)
	if rec := getImg(wrongDevPath, withImgTok); rec.Code != http.StatusNotFound || bytes.Equal(rec.Body.Bytes(), pngBytes) {
		t.Fatalf("expected 404 on cross-device image access, got status=%d len=%d", rec.Code, rec.Body.Len())
	}
	if rec := getImg(fmt.Sprintf("/admin/enrollment/images/invalid!id?deviceId=%d", devAID), withImgTok); rec.Code != http.StatusBadRequest && rec.Code != http.StatusNotFound {
		t.Fatalf("expected 400/404 on invalid fileId, got status=%d", rec.Code)
	}

	// 5. Authorized caller with matching deviceId -> 200 with exact PNG bytes and hardened headers.
	okRec := getImg(validPath, withImgTok)
	if okRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for authorized scoped image fetch, got status=%d body=%s", okRec.Code, okRec.Body.String())
	}
	gotBytes, _ := io.ReadAll(okRec.Body)
	if !bytes.Equal(gotBytes, pngBytes) {
		t.Fatalf("returned image bytes mismatch: got %d bytes, want %d bytes", len(gotBytes), len(pngBytes))
	}
	if okRec.Header().Get("Cache-Control") != "private, no-store" ||
		okRec.Header().Get("X-Content-Type-Options") != "nosniff" ||
		!strings.Contains(okRec.Header().Get("Content-Security-Policy"), "default-src 'none'") {
		t.Fatalf("unexpected image security headers: %+v", okRec.Header())
	}
}
