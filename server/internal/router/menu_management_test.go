package router_test

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/png"
	"net/http"
	"testing"

	"auroraops/internal/pkg/response"
)

func TestMenuManagementRoutesAndRoleSeparation(t *testing.T) {
	h, _ := setupTestServer(t, "menu_management")
	admin := login(t, h, "admin", "super123")
	ops := login(t, h, "opsuser", "ops123")
	edit := func(token string, p map[string]any, code int) response.Envelope {
		t.Helper()
		env := doJSON(t, h, http.MethodPost, "/admin/menu/edit", token, p)
		if env.Code != code {
			t.Fatalf("edit %v: got %d %q, want %d", p["name"], env.Code, env.Message, code)
		}
		return env
	}
	del := func(id any, code int) {
		t.Helper()
		env := doJSON(t, h, http.MethodPost, "/admin/menu/delete", admin, map[string]any{"id": id})
		if env.Code != code {
			t.Fatalf("delete %v: got %d %q, want %d", id, env.Code, env.Message, code)
		}
	}
	extractID := func(e response.Envelope) any { return e.Data.(map[string]any)["id"] }
	route := func(token string, name string) map[string]any {
		t.Helper()
		env := doJSON(t, h, http.MethodGet, "/admin/role/dynamic", token, nil)
		if env.Code != response.CodeOK {
			t.Fatalf("routes: %+v", env)
		}
		var find func([]any) map[string]any
		find = func(rows []any) map[string]any {
			for _, item := range rows {
				v := item.(map[string]any)
				if v["name"] == name {
					return v
				}
				if children, _ := v["children"].([]any); len(children) > 0 {
					if found := find(children); found != nil {
						return found
					}
				}
			}
			return nil
		}
		rows, _ := env.Data.(map[string]any)["list"].([]any)
		return find(rows)
	}

	category := extractID(edit(admin, map[string]any{"name": "customFolder", "title": "文档", "type": 1, "path": "/docs", "icon": "FolderOutlined"}, response.CodeOK))
	edit(ops, map[string]any{"id": category, "title": "denied"}, response.CodeForbidden)
	edit(admin, map[string]any{"id": category, "pid": category}, response.CodeBadRequest)
	edit(admin, map[string]any{"title": "dup", "name": "duplicate", "type": 1, "path": "docs"}, response.CodeBadRequest)
	edit(admin, map[string]any{"title": "invalid", "name": "invalid", "type": 1, "path": "../docs"}, response.CodeBadRequest)
	edit(admin, map[string]any{"title": "invalid", "name": "invalid", "type": 2, "path": "target", "frameSrc": "http://example.org"}, response.CodeBadRequest)
	edit(admin, map[string]any{"title": "invalid", "name": "invalid", "type": 2, "path": "target", "frameSrc": "https://name:secret@example.org"}, response.CodeBadRequest)
	edit(admin, map[string]any{"title": "invalid", "name": "invalid", "type": 2, "path": "target", "frameSrc": "https://example.org", "permissions": "GET:/menu/list"}, response.CodeBadRequest)
	edit(admin, map[string]any{"title": "invalid", "name": "invalid", "type": 2, "path": "target", "frameSrc": "https://example.org", "iconData": "data:image/svg+xml;base64,PHN2Zy8+"}, response.CodeBadRequest)
	edit(admin, map[string]any{"title": "invalid", "name": "invalid", "type": 2, "path": "target", "frameSrc": "https://example.org", "icon": "<svg>"}, response.CodeBadRequest)
	var raster bytes.Buffer
	if err := png.Encode(&raster, image.NewRGBA(image.Rect(0, 0, 2, 2))); err != nil {
		t.Fatal(err)
	}
	raster.WriteString("discard extraneous source bytes")
	asset := "data:image/png;base64," + base64.StdEncoding.EncodeToString(raster.Bytes())
	link := extractID(edit(admin, map[string]any{"title": "指南", "name": "externalDocs", "pid": category, "type": 2,
		"path": "guide", "frameSrc": "https://example.org/guide", "isFrame": 1, "iconData": asset}, response.CodeOK))
	meta := route(admin, "externalDocs")["meta"].(map[string]any)
	if meta["isFrame"] != true || meta["frameSrc"] != "https://example.org/guide" || meta["iconData"] == asset || meta["iconData"] == nil {
		t.Fatalf("embed icon/URL not normalized: %v", meta)
	}
	edit(admin, map[string]any{"id": link, "title": "新标题", "isFrame": 0}, response.CodeOK)
	meta = route(admin, "externalDocs")["meta"].(map[string]any)
	if meta["isFrame"] != nil || meta["frameSrc"] != "https://example.org/guide" || meta["title"] != "新标题" {
		t.Fatalf("partial update/new tab: %v", meta)
	}
	edit(admin, map[string]any{"id": link, "pid": 989898}, response.CodeBadRequest)

	del(category, response.CodeBadRequest)
	if got := route(ops, "externalDocs"); got != nil {
		t.Fatalf("unassigned menu visible: %v", got)
	}
	grant := func(ids ...any) {
		t.Helper()
		env := doJSON(t, h, http.MethodPost, "/admin/role/updatePermissions", admin, map[string]any{"id": 2, "menuIds": ids})
		if env.Code != response.CodeOK {
			t.Fatalf("grant: %+v", env)
		}
	}
	grant(link)
	if got := route(ops, "externalDocs"); got == nil {
		t.Fatal("assigned custom link didn't appear")
	}
	if env := doJSON(t, h, http.MethodGet, "/admin/menu/list", ops, nil); env.Code != response.CodeForbidden {
		t.Fatalf("link granted a management API: %+v", env)
	}
	stale := doJSON(t, h, http.MethodPost, "/admin/role/updatePermissions", admin, map[string]any{
		"id": 2, "menuIds": []any{}, "expectedMenuIds": []any{},
	})
	if stale.Code != http.StatusConflict || route(ops, "externalDocs") == nil {
		t.Fatalf("stale grant update wiped other administrator's changes: %+v", stale)
	}
	del(link, response.CodeBadRequest)
	edit(admin, map[string]any{"id": link, "status": 2}, response.CodeOK)
	if got := route(ops, "externalDocs"); got != nil {
		t.Fatalf("disabled custom link visible: %v", got)
	}
	edit(admin, map[string]any{"id": link, "status": 1}, response.CodeOK)
	if got := route(ops, "externalDocs"); got == nil {
		t.Fatal("disable erased persistent grants")
	}
	current := doJSON(t, h, http.MethodPost, "/admin/role/updatePermissions", admin, map[string]any{
		"id": 2, "menuIds": []any{}, "expectedMenuIds": []any{link},
	})
	if current.Code != response.CodeOK {
		t.Fatalf("current grant update did not apply: %+v", current)
	}
	del(link, response.CodeOK)
	del(category, response.CodeOK)
}
