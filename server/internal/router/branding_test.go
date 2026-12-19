package router_test

import (
	"bytes"
	"encoding/json"
	"image"
	"image/jpeg"
	"image/png"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"auroraops/internal/pkg/response"
)

func editBrand(t *testing.T, handler http.Handler, token string, values map[string]string, uploads map[string][]byte) response.Envelope {
	t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	for k, v := range values {
		if err := writer.WriteField(k, v); err != nil {
			t.Fatal(err)
		}
	}
	for k, v := range uploads {
		file, err := writer.CreateFormFile(k, "input")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := file.Write(v); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/admin/settings/branding", &body)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	var env response.Envelope
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
		t.Fatal(err)
	}
	return env
}

func TestSiteBranding(t *testing.T) {
	handler, _ := setupTestServer(t, "site_branding")
	get := func() map[string]any {
		t.Helper()
		env := doJSON(t, handler, http.MethodGet, "/admin/site/branding", "", nil)
		if env.Code != response.CodeOK {
			t.Fatalf("GET: %+v", env)
		}
		return env.Data.(map[string]any)
	}
	if info := get(); info["name"] != "AuroraOps" || info["logoUrl"] != "/assets/auroraops-mark.svg" ||
		info["iconUrl"] != "/favicon.ico" || len(info) != 4 {
		t.Fatalf("wrong defaults: %+v", info)
	}

	super := login(t, handler, "admin", "super123")
	ops := login(t, handler, "opsuser", "ops123")
	values := map[string]string{"name": "北极科技"}
	menu := doJSON(t, handler, http.MethodPost, "/admin/menu/edit", super, map[string]any{
		"title": "custom", "name": "Custom", "path": "/custom", "type": 2, "permissions": "POST:/settings/branding",
	})
	if menu.Code != response.CodeOK {
		t.Fatalf("create menu: %+v", menu)
	}
	grant := doJSON(t, handler, http.MethodPost, "/admin/role/updatePermissions", super, map[string]any{
		"id": 2, "menuIds": []any{menu.Data.(map[string]any)["id"]},
	})
	if grant.Code != response.CodeOK {
		t.Fatalf("grant: %+v", grant)
	}
	if env := editBrand(t, handler, "", values, nil); env.Code != response.CodeUnauthorized {
		t.Fatalf("unauthenticated update: %+v", env)
	}
	if env := editBrand(t, handler, ops, values, nil); env.Code != response.CodeForbidden {
		t.Fatalf("update by granted ordinary role: %+v", env)
	}

	var jpegBytes, tooWide bytes.Buffer
	if err := jpeg.Encode(&jpegBytes, image.NewRGBA(image.Rect(0, 0, 3, 2)), nil); err != nil {
		t.Fatal(err)
	}
	if err := png.Encode(&tooWide, image.NewRGBA(image.Rect(0, 0, 513, 2))); err != nil {
		t.Fatal(err)
	}
	for _, upload := range []map[string][]byte{
		{"logo": []byte("<svg></svg>")},
		{"icon": tooWide.Bytes()},
		{"logo": bytes.Repeat([]byte{'a'}, 2<<20+1)},
		{"icon": jpegBytes.Bytes()[:len(jpegBytes.Bytes())/2]},
	} {
		if env := editBrand(t, handler, super, values, upload); env.Code != response.CodeBadRequest {
			t.Fatalf("accepted malformed or oversized upload: %+v", env)
		}
	}
	if info := get(); info["name"] != "AuroraOps" {
		t.Fatalf("failed validation mutated site: %+v", info)
	}

	env := editBrand(t, handler, super, values, map[string][]byte{"logo": jpegBytes.Bytes(), "icon": jpegBytes.Bytes()})
	if env.Code != response.CodeOK {
		t.Fatalf("valid update failed: %+v", env)
	}
	info := get()
	if info["name"] != "北极科技" || info["version"] == "default" {
		t.Fatalf("wrong updated brand: %+v", info)
	}
	for _, field := range []string{"logoUrl", "iconUrl"} {
		url := info[field].(string)
		if !strings.HasPrefix(url, "/admin/site/branding/") {
			t.Fatalf("wrong image URL: %s", url)
		}
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, url, nil))
		if rec.Code != http.StatusOK || rec.Header().Get("Content-Type") != "image/png" ||
			rec.Header().Get("X-Content-Type-Options") != "nosniff" {
			t.Fatalf("wrong asset response: %d %v", rec.Code, rec.Header())
		}
		if img, err := png.Decode(rec.Body); err != nil || img.Bounds().Dx() != 3 {
			t.Fatalf("asset not sanitized PNG: %v", err)
		}
	}
	version := info["version"]
	if env := editBrand(t, handler, super, map[string]string{"name": "新的名字", "resetIcon": "true"}, nil); env.Code != response.CodeOK {
		t.Fatalf("reset: %+v", env)
	}
	info = get()
	if info["name"] != "新的名字" || info["iconUrl"] != "/favicon.ico" || info["version"] == version ||
		!strings.HasPrefix(info["logoUrl"].(string), "/admin/site/branding/logo?v=") {
		t.Fatalf("reset discarded other fields: %+v", info)
	}

	if backup := doJSON(t, handler, http.MethodPost, "/admin/member/edit", super, map[string]any{
		"username": "backup", "password": "backup123", "roleId": 1,
	}); backup.Code != response.CodeOK {
		t.Fatalf("create backup administrator: %+v", backup)
	}
	backup := login(t, handler, "backup", "backup123")
	demote := doJSON(t, handler, http.MethodPost, "/admin/member/edit", backup, map[string]any{
		"id": 1, "username": "admin", "roleId": 2,
	})
	if demote.Code != response.CodeOK {
		t.Fatalf("demotion: %+v", demote)
	}
	if env := editBrand(t, handler, super, values, nil); env.Code != response.CodeUnauthorized {
		t.Fatalf("stale super token still allowed update: %+v", env)
	}
}
