package router_test

import (
	"net/http"
	"testing"

	"auroraops/internal/pkg/response"
)

func TestProtectedRoleGrantsAndCurrentPrincipal(t *testing.T) {
	handler, _ := setupTestServer(t, "rbac_principal")
	super := login(t, handler, "admin", "super123")
	ops := login(t, handler, "opsuser", "ops123")
	req := func(method, path, token string, body interface{}, want int) response.Envelope {
		t.Helper()
		env := doJSON(t, handler, method, "/admin"+path, token, body)
		if env.Code != want {
			t.Fatalf("%s %s: %d %s, want %d", method, path, env.Code, env.Message, want)
		}
		return env
	}
	for _, exempt := range []string{"/member/info", "/role/dynamic"} {
		req(http.MethodGet, exempt, "", nil, response.CodeUnauthorized)
	}
	if data := req(http.MethodGet, "/member/info", super, nil, response.CodeOK).Data.(map[string]interface{}); data["isSuper"] != true {
		t.Fatalf("super did not have authoritative super flag: %v", data["isSuper"])
	}
	const manual = "*,GET:/*,POST:/**,POST:/member/edit,POST:/member/delete,POST:/role/edit,POST:/role/delete,POST:/role/updatePermissions,POST:/menu/edit,POST:/menu/delete"
	menu := req(http.MethodPost, "/menu/edit", super, map[string]interface{}{
		"title": "Custom permission set", "name": "Custom", "path": "/custom", "type": 2, "permissions": manual,
	}, response.CodeOK).Data.(map[string]interface{})["id"]
	req(http.MethodPost, "/role/updatePermissions", super, map[string]interface{}{"id": 2, "menuIds": []interface{}{menu}}, response.CodeOK)
	data := req(http.MethodGet, "/member/info", ops, nil, response.CodeOK).Data.(map[string]interface{})
	if data["isSuper"] != false || len(data["permissions"].([]interface{})) != 7 {
		t.Fatalf("ordinary user got invalid authority: %v", data)
	}
	req(http.MethodGet, "/opsHardware/overview", ops, nil, response.CodeForbidden)
	for _, protected := range []string{"/member/edit", "/member/delete", "/role/edit", "/role/delete", "/role/updatePermissions", "/menu/edit", "/menu/delete"} {
		req(http.MethodPost, protected, ops, map[string]interface{}{}, response.CodeForbidden)
	}

	req(http.MethodPost, "/role/edit", super, map[string]interface{}{"id": 2, "name": "Ops", "key": "ops", "status": 2}, response.CodeOK)
	req(http.MethodGet, "/role/dynamic", ops, nil, response.CodeUnauthorized)
	req(http.MethodGet, "/member/info", ops, nil, response.CodeUnauthorized)
	req(http.MethodPost, "/role/edit", super, map[string]interface{}{"id": 2, "name": "Ops", "key": "ops", "status": 1}, response.CodeOK)
	req(http.MethodPost, "/member/edit", super, map[string]interface{}{"id": 2, "username": "opsuser", "roleId": 1}, response.CodeOK)
	req(http.MethodGet, "/member/info", ops, nil, response.CodeUnauthorized)
	req(http.MethodPost, "/member/edit", super, map[string]interface{}{"id": 2, "username": "opsuser", "roleId": 2, "status": 2}, response.CodeOK)
	req(http.MethodGet, "/role/dynamic", ops, nil, response.CodeUnauthorized)
}
