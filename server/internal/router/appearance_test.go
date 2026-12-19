package router_test

import (
	"net/http"
	"strings"
	"testing"

	"auroraops/internal/module/appearance"
	"auroraops/internal/pkg/response"
)

func TestLoginAppearanceRoutesArePublicReadSuperOnlyWrite(t *testing.T) {
	h, _, gdb := setupTestServerWithDB(t, "login_appearance")
	view := func() map[string]any {
		t.Helper()
		v := doJSON(t, h, http.MethodGet, "/admin/site/appearance", "", nil)
		if v.Code != response.CodeOK {
			t.Fatalf("public appearance: %+v", v)
		}
		return v.Data.(map[string]any)
	}
	write := func(tok string, v map[string]any, want int) response.Envelope {
		t.Helper()
		e := doJSON(t, h, http.MethodPost, "/admin/settings/appearance", tok, v)
		if e.Code != want {
			t.Fatalf("update appearance response: %+v, want %d", e, want)
		}
		return e
	}
	if v := view(); len(v) != 4 || v["layout"] != "dual" || v["background"] != "neutral" ||
		v["backgroundColor"] != "" || v["copyright"] != "© AuroraOps" {
		t.Fatalf("incorrect public appearance defaults: %v", v)
	}
	ops := login(t, h, "opsuser", "ops123")
	admin := login(t, h, "admin", "super123")
	write("", map[string]any{"layout": "single"}, response.CodeUnauthorized)
	write(ops, map[string]any{"layout": "single"}, response.CodeForbidden)
	button := doJSON(t, h, http.MethodPost, "/admin/menu/edit", admin, map[string]any{
		"name": "appearance-test", "title": "Test", "type": 3, "pid": 1, "permissions": "POST:/settings/appearance",
	})
	if button.Code != response.CodeOK {
		t.Fatalf("test role fixture: %+v", button)
	}
	grant := doJSON(t, h, http.MethodPost, "/admin/role/updatePermissions", admin, map[string]any{
		"id": 2, "menuIds": []any{button.Data.(map[string]any)["id"]},
	})
	if grant.Code != response.CodeOK {
		t.Fatalf("grant fixture: %+v", grant)
	}
	write(ops, map[string]any{"layout": "single"}, response.CodeForbidden)

	for _, invalid := range []map[string]any{
		{}, {"layout": "wide"}, {"background": "gradient"}, {"background": "custom"},
		{"background": "custom", "backgroundColor": "red"}, {"backgroundColor": "rgb(64,64,64)"},
		{"copyright": strings.Repeat("北", 121)}, {"copyright": "line\nbreak"},
		{"copyright": nil}, {"image": "https://example.org/background.png"},
	} {
		write(admin, invalid, response.CodeBadRequest)
	}
	write(admin, map[string]any{"layout": "single", "background": "custom", "backgroundColor": "#ABC123", "copyright": " 北极运维 "}, response.CodeOK)
	if v := view(); v["layout"] != "single" || v["background"] != "custom" || v["backgroundColor"] != "#abc123" || v["copyright"] != "北极运维" {
		t.Fatalf("custom settings not normalized/persisted: %+v", v)
	}
	write(admin, map[string]any{"copyright": ""}, response.CodeOK)
	write(admin, map[string]any{"layout": "invalid", "copyright": "should not apply"}, response.CodeBadRequest)
	if v := view(); v["copyright"] != "" || v["layout"] != "single" || v["backgroundColor"] != "#abc123" {
		t.Fatalf("partial edit or rollback failed: %+v", v)
	}
	write(admin, map[string]any{"background": "slate"}, response.CodeOK)
	if err := appearance.AutoMigrate(gdb); err != nil {
		t.Fatalf("repeat migration: %v", err)
	}
	if v := view(); v["layout"] != "single" || v["background"] != "slate" || v["backgroundColor"] != "" || v["copyright"] != "" {
		t.Fatalf("preset clears previous color, repeat migration preserves changes: %+v", v)
	}
}
