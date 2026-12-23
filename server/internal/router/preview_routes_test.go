package router_test

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"auroraops/internal/config"
	"auroraops/internal/pkg/response"
	"auroraops/internal/router"
)

func TestDeptOptionContractAndRBAC(t *testing.T) {
	handler, _ := setupTestServer(t, "dept_option_rbac")
	const path = "/admin/dept/option?pageSize=100"
	if env := doJSON(t, handler, http.MethodGet, path, "", nil); env.Code != response.CodeUnauthorized {
		t.Fatalf("anonymous department options = %d; want unauthorized", env.Code)
	}
	super := login(t, handler, "admin", "super123")
	opsToken := login(t, handler, "opsuser", "ops123")
	if env := doJSON(t, handler, http.MethodGet, path, opsToken, nil); env.Code != response.CodeForbidden {
		t.Fatalf("ungranted department options = %d; want forbidden", env.Code)
	}
	get := func(token string) []interface{} {
		t.Helper()
		env := doJSON(t, handler, http.MethodGet, path, token, nil)
		if env.Code != response.CodeOK {
			t.Fatalf("department options failed: %d %s", env.Code, env.Message)
		}
		return env.Data.(map[string]interface{})["list"].([]interface{})
	}
	if list := get(super); len(list) != 0 {
		t.Fatalf("empty database should return an empty array: %v", list)
	}
	add := func(name string, parent float64, sort, status int) float64 {
		t.Helper()
		env := doJSON(t, handler, http.MethodPost, "/admin/dept/edit", super,
			map[string]interface{}{"name": name, "pid": parent, "sort": sort, "status": status})
		if env.Code != response.CodeOK {
			t.Fatalf("create department %s: %d %s", name, env.Code, env.Message)
		}
		return env.Data.(map[string]interface{})["id"].(float64)
	}
	root := add("Operations", 0, 30, 1)
	other := add("Engineering", 0, 10, 1)
	child := add("Devices", root, 10, 1)
	add("Disabled", root, 5, 2)
	add("Other team", other, 10, 1)
	list := get(super)
	if len(list) != 2 || list[0].(map[string]interface{})["id"] != other {
		t.Fatalf("super options must include all ordered roots: %v", list)
	}
	checkChild := func(value interface{}) {
		t.Helper()
		m := value.(map[string]interface{})
		if m["label"] != "Devices" || m["name"] != "Devices" || m["id"] != child || m["value"] != child || m["pid"] != root {
			t.Fatalf("invalid department option shape: %v", m)
		}
	}
	children := list[1].(map[string]interface{})["children"].([]interface{})
	if len(children) != 1 {
		t.Fatalf("disabled department should not appear: %v", children)
	}
	checkChild(children[0])

	for _, action := range []struct {
		path string
		data map[string]interface{}
	}{
		{"/admin/role/updatePermissions", map[string]interface{}{"id": 2, "menuIds": []int64{1}}},
		{"/admin/member/edit", map[string]interface{}{"id": 2, "deptId": root, "roleId": 2, "username": "opsuser"}},
	} {
		if env := doJSON(t, handler, http.MethodPost, action.path, super, action.data); env.Code != response.CodeOK {
			t.Fatalf("test setup %s failed: %d %s", action.path, env.Code, env.Message)
		}
	}
	scoped := get(opsToken)
	if len(scoped) != 1 {
		t.Fatalf("non-super can only select descendants of their current department: %v", scoped)
	}
	checkChild(scoped[0])
}

func TestConfiguredAdminStaticAliases(t *testing.T) {
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "assets"), 0700); err != nil {
		t.Fatal(err)
	}
	files := map[string]string{
		"index.html": "<html>preview</html>", "app.config.js": "window.test=true;",
		"favicon.ico": "favicon", "assets/main.js": "console.log('ok')",
		"assets/main-Ab1_Cd2E.js": "console.log('versioned')",
	}
	for name, contents := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(contents), 0600); err != nil {
			t.Fatal(err)
		}
	}
	cfg := config.Default()
	cfg.Server.Mode = "test"
	cfg.Server.StaticAdminDir = dir
	cfg.Server.AdminPrefix = "/console/"
	h := router.New(router.Dependencies{Config: cfg})
	for path, name := range map[string]string{
		"/": "index.html", "/favicon.ico": "favicon.ico", "/app.config.js": "app.config.js", "/assets/main.js": "assets/main.js",
		"/console/favicon.ico": "favicon.ico", "/console/app.config.js?v=1": "app.config.js", "/console/assets/main.js": "assets/main.js",
	} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusOK || rec.Body.String() != files[name] {
			t.Errorf("static request %s: %d, %q", path, rec.Code, rec.Body.String())
		}
	}
	for _, prefix := range []string{"/assets/", "/console/assets/"} {
		for _, item := range []struct {
			name   string
			status int
			cache  string
		}{
			{"main-Ab1_Cd2E.js", http.StatusOK, "public, max-age=31536000, immutable"},
			{"main.js", http.StatusOK, ""},
			{"missing-Ab1_Cd2E.js", http.StatusNotFound, ""},
		} {
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, prefix+item.name, nil))
			if rec.Code != item.status || rec.Header().Get("Cache-Control") != item.cache {
				t.Errorf("asset %s%s: status=%d cache=%q", prefix, item.name, rec.Code, rec.Header().Get("Cache-Control"))
			}
		}
	}

}
