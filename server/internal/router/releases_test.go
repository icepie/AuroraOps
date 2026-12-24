package router_test

import (
	"bytes"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"auroraops/internal/config"
	"auroraops/internal/module/auth"
	"auroraops/internal/module/releases"
	"auroraops/internal/module/system"
	"auroraops/internal/pkg/db"
	jwtpkg "auroraops/internal/pkg/jwt"
	"auroraops/internal/pkg/password"
	"auroraops/internal/pkg/rbac"
	"auroraops/internal/pkg/response"
	"auroraops/internal/router"
)

func TestClientDownloadsThroughHTTPRouter(t *testing.T) {
	cfg := config.Default()
	cfg.Server.Mode = "test"
	cfg.Database.Driver = "sqlite"
	dir := t.TempDir()
	cfg.Database.DSN = filepath.Join(dir, "data.db")
	cfg.Server.StaticAdminDir = filepath.Join(dir, "web")
	cfg.RBAC.ModelPath = ""
	if err := os.Mkdir(cfg.Server.StaticAdminDir, 0700); err != nil {
		t.Fatal(err)
	}
	const index = "<!doctype html><title>Client download or admin entry</title>"
	if err := os.WriteFile(filepath.Join(cfg.Server.StaticAdminDir, "index.html"), []byte(index), 0600); err != nil {
		t.Fatal(err)
	}
	gdb, err := db.Open(cfg.Database)
	if err != nil {
		t.Fatal(err)
	}
	if err := system.AutoMigrate(gdb); err != nil {
		t.Fatal(err)
	}
	if err := releases.AutoMigrate(gdb); err != nil {
		t.Fatal(err)
	}
	rbacEngine, err := rbac.New(gdb, "", cfg.Database.TablePrefix, cfg.RBAC.SuperRoleKey)
	if err != nil {
		t.Fatal(err)
	}
	const secret = "fixturepass123"
	hash, err := password.Hash(secret)
	if err != nil {
		t.Fatal(err)
	}
	for i, key := range []string{cfg.RBAC.SuperRoleKey, "ops"} {
		role := system.AdminRole{Key: key, Name: key, Status: system.StatusEnabled}
		if err := gdb.Create(&role).Error; err != nil {
			t.Fatal(err)
		}
		user := system.AdminMember{Username: []string{"admin", "opsuser"}[i], RoleID: role.ID, PasswordHash: hash, Status: system.StatusEnabled}
		if err := gdb.Create(&user).Error; err != nil {
			t.Fatal(err)
		}
	}
	svc := system.NewService(gdb, rbacEngine)
	jwt := jwtpkg.NewManager(cfg.JWT.Secret, cfg.JWT.Issuer, cfg.JWT.ExpireHours)
	releaseH, err := releases.NewHandler(gdb, filepath.Join(dir, "artifacts"), cfg.Server.AdminPrefix)
	if err != nil {
		t.Fatal(err)
	}
	engine := router.New(router.Dependencies{
		Config: cfg, JWT: jwt, Enforcer: rbacEngine, AuthH: auth.NewHandler(svc, jwt),
		SysH: system.NewHandler(svc), ReleasesH: releaseH,
	})
	for _, p := range []string{"/", "/admin", "/admin/"} {
		w := httptest.NewRecorder()
		engine.ServeHTTP(w, httptest.NewRequest("GET", p, nil))
		if p == "/admin/" {
			if w.Code != 307 || w.Header().Get("Location") != "/admin" {
				t.Fatalf("wrong admin redirect: %d %v", w.Code, w.Header())
			}
			w = httptest.NewRecorder()
			engine.ServeHTTP(w, httptest.NewRequest("GET", "/admin", nil))
		}
		if w.Code != 200 || w.Body.String() != index {
			t.Fatalf("entry %s: %d %s", p, w.Code, w.Body.String())
		}
	}
	admin := login(t, engine, "admin", secret)
	viewer := login(t, engine, "opsuser", secret)
	if err := rbacEngine.ReplaceRolePolicies("ops", []string{"GET:/settings/releases", "POST:/settings/releases", "POST:/settings/releases/*"}); err != nil {
		t.Fatal(err)
	}

	const settings = "/admin/settings/releases"
	const public = "/admin/site/releases"
	for _, token := range []string{"", viewer} {
		want := response.CodeUnauthorized
		if token != "" {
			want = response.CodeForbidden
		}
		for _, target := range []struct{ method, path string }{
			{"GET", settings}, {"POST", settings}, {"POST", settings + "/0123456789abcdef0123456789abcdef/edit"},
			{"POST", settings + "/0123456789abcdef0123456789abcdef/publish"}, {"POST", settings + "/0123456789abcdef0123456789abcdef/unpublish"},
		} {
			if env := doJSON(t, engine, target.method, target.path, token, nil); env.Code != want {
				t.Fatalf("%s %s returned %d, want %d", target.method, target.path, env.Code, want)
			}
		}
	}
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	for k, v := range map[string]string{"version": "1.0.0", "platform": "linux", "arch": "arm64", "notes": "fixture"} {
		if err := form.WriteField(k, v); err != nil {
			t.Fatal(err)
		}
	}
	part, err := form.CreateFormFile("artifact", "client.deb")
	if err != nil {
		t.Fatal(err)
	}
	const fixture = "harmless test fixture"
	if _, err := io.WriteString(part, fixture); err != nil {
		t.Fatal(err)
	}
	if err := form.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("POST", settings, &body)
	req.Header.Set("Authorization", "Bearer "+admin)
	req.Header.Set("Content-Type", form.FormDataContentType())
	w := httptest.NewRecorder()
	engine.ServeHTTP(w, req)
	var env response.Envelope
	if err := json.Unmarshal(w.Body.Bytes(), &env); err != nil || env.Code != 0 {
		t.Fatalf("valid draft upload returned %s: %v", w.Body.String(), err)
	}
	id := env.Data.(map[string]any)["id"].(string)
	edit := map[string]string{"version": "1.0.1", "platform": "linux", "arch": "arm64", "notes": "fixture edited"}
	if out := doJSON(t, engine, "POST", settings+"/"+id+"/edit", admin, edit); out.Code != 0 {
		t.Fatalf("edit draft: %+v", out)
	}
	if out := doJSON(t, engine, "POST", settings+"/"+id+"/publish", admin, nil); out.Code != 0 {
		t.Fatalf("publish: %+v", out)
	}
	if out := doJSON(t, engine, "POST", settings+"/"+id+"/edit", admin, edit); out.Code != response.CodeBadRequest {
		t.Fatalf("published edit was allowed: %+v", out)
	}
	out := doJSON(t, engine, "GET", public, "", nil)
	if out.Code != 0 {
		t.Fatalf("download list: %+v", out)
	}
	rows := out.Data.(map[string]any)["list"].([]any)
	if len(rows) != 1 || rows[0].(map[string]any)["version"] != "1.0.1" {
		t.Fatalf("wrong public list: %+v", out)
	}
	url := rows[0].(map[string]any)["downloadUrl"].(string)
	w = httptest.NewRecorder()
	engine.ServeHTTP(w, httptest.NewRequest("GET", url, nil))
	if w.Code != 200 || w.Body.String() != fixture || w.Header().Get("Content-Disposition") != "attachment; filename=auroraops-1.0.1-linux-arm64.deb" {
		t.Fatalf("invalid public attachment: %d %v %s", w.Code, w.Header(), w.Body.String())
	}
	if out := doJSON(t, engine, "POST", settings+"/"+id+"/unpublish", admin, nil); out.Code != 0 || out.Data.(map[string]any)["published"] != false {
		t.Fatalf("unpublish: %+v", out)
	}
	w = httptest.NewRecorder()
	engine.ServeHTTP(w, httptest.NewRequest("GET", url, nil))
	if w.Code != 404 {
		t.Fatalf("unpublished artifact still available: %d", w.Code)
	}
}
