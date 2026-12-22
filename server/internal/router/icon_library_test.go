package router_test

import (
	"net/http"
	"testing"

	"auroraops/internal/pkg/response"
)

func TestCustomIconsForLocationsDeptsAndMenus(t *testing.T) {
	handler, _, _ := setupTestServerWithDB(t, "custom_icons")
	token := login(t, handler, "admin", "super123")

	// 1. Location icon create / list / option / invalid rejection.
	env := doJSON(t, handler, http.MethodPost, "/admin/opsLocation/edit", token, map[string]any{
		"name": "华东核心机房",
		"code": "DC-CORE",
		"type": "room",
		"icon": "server",
		"sort": 10,
	})
	if env.Code != response.CodeOK {
		t.Fatalf("create location with icon failed: %+v", env)
	}
	if bad := doJSON(t, handler, http.MethodPost, "/admin/opsLocation/edit", token, map[string]any{
		"name": "非法图标位置",
		"icon": "../bad icon",
	}); bad.Code != response.CodeBadRequest {
		t.Fatalf("expected 400 for invalid location icon, got %+v", bad)
	}

	optEnv := doJSON(t, handler, http.MethodGet, "/admin/opsLocation/option", token, nil)
	if optEnv.Code != response.CodeOK {
		t.Fatalf("location option failed: %+v", optEnv)
	}
	optList := optEnv.Data.(map[string]any)["list"].([]any)
	foundLocIcon := false
	for _, raw := range optList {
		item := raw.(map[string]any)
		if item["name"] == "华东核心机房" && item["icon"] == "server" {
			foundLocIcon = true
		}
	}
	if !foundLocIcon {
		t.Fatalf("expected location option to include icon=server, got %+v", optList)
	}

	// 2. Department icon create / list / option / invalid rejection.
	deptEnv := doJSON(t, handler, http.MethodPost, "/admin/dept/edit", token, map[string]any{
		"name":   "基础设施研发部",
		"code":   "INFRA-DEV",
		"icon":   "code",
		"sort":   10,
		"status": 1,
	})
	if deptEnv.Code != response.CodeOK {
		t.Fatalf("create dept with icon failed: %+v", deptEnv)
	}
	if bad := doJSON(t, handler, http.MethodPost, "/admin/dept/edit", token, map[string]any{
		"name":   "非法图标部门",
		"icon":   "INVALID SPACE!",
		"status": 1,
	}); bad.Code != response.CodeBadRequest {
		t.Fatalf("expected 400 for invalid dept icon, got %+v", bad)
	}

	deptOptEnv := doJSON(t, handler, http.MethodGet, "/admin/dept/option", token, nil)
	if deptOptEnv.Code != response.CodeOK {
		t.Fatalf("dept option failed: %+v", deptOptEnv)
	}
	deptOpts := deptOptEnv.Data.(map[string]any)["list"].([]any)
	foundDeptIcon := false
	for _, raw := range deptOpts {
		item := raw.(map[string]any)
		if item["label"] == "基础设施研发部" && item["icon"] == "code" {
			foundDeptIcon = true
		}
	}
	if !foundDeptIcon {
		t.Fatalf("expected dept option to include icon=code, got %+v", deptOpts)
	}

	// 3. Menu accepts both new catalog icon slugs and legacy *Outlined icons, and rejects invalid keys.
	menuNew := doJSON(t, handler, http.MethodPost, "/admin/menu/edit", token, map[string]any{
		"title":    "机房监控入口",
		"name":     "roomMonitorLink",
		"path":     "room-monitor",
		"type":     2,
		"frameSrc": "https://monitor.example.com",
		"icon":     "server",
		"status":   1,
		"sort":     10,
	})
	if menuNew.Code != response.CodeOK {
		t.Fatalf("create menu with catalog icon failed: %+v", menuNew)
	}
	menuLegacy := doJSON(t, handler, http.MethodPost, "/admin/menu/edit", token, map[string]any{
		"title":    "旧图标兼容入口",
		"name":     "legacyIconLink",
		"path":     "legacy-icon",
		"type":     2,
		"frameSrc": "https://legacy.example.com",
		"icon":     "DesktopOutlined",
		"status":   1,
		"sort":     20,
	})
	if menuLegacy.Code != response.CodeOK {
		t.Fatalf("create menu with legacy icon failed: %+v", menuLegacy)
	}
	menuBad := doJSON(t, handler, http.MethodPost, "/admin/menu/edit", token, map[string]any{
		"title":    "非法图标入口",
		"name":     "badIconLink",
		"path":     "bad-icon",
		"type":     2,
		"frameSrc": "https://bad.example.com",
		"icon":     "<script>",
		"status":   1,
		"sort":     30,
	})
	if menuBad.Code != response.CodeBadRequest {
		t.Fatalf("expected 400 for invalid menu icon, got %+v", menuBad)
	}
}
