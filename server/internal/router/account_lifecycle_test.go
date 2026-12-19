package router_test

import (
	"context"
	"net/http"
	"testing"

	"auroraops/internal/pkg/response"
	"gorm.io/gorm"
)

func TestUserAndRoleLifecycleInvariants(t *testing.T) {
	handler, svc := setupTestServer(t, "account_lifecycle")
	super := login(t, handler, "admin", "super123")
	ops := login(t, handler, "opsuser", "ops123")
	post := func(token, path string, payload map[string]any, want int) response.Envelope {
		t.Helper()
		env := doJSON(t, handler, http.MethodPost, "/admin/"+path, token, payload)
		if env.Code != want {
			t.Fatalf("%s: got %d %q, want %d", path, env.Code, env.Message, want)
		}
		return env
	}
	post(ops, "member/delete", map[string]any{"id": 1}, response.CodeForbidden)
	post(ops, "role/delete", map[string]any{"id": 1}, response.CodeForbidden)
	post(super, "member/delete", map[string]any{"id": 1}, response.CodeBadRequest)
	post(super, "member/edit", map[string]any{"id": 1, "username": "admin", "roleId": 1, "status": 2}, response.CodeBadRequest)
	post(super, "member/edit", map[string]any{"id": 1, "username": "admin", "roleId": 2}, response.CodeBadRequest)
	post(super, "member/edit", map[string]any{"id": 1, "username": "admin", "roleId": 1, "realName": "Management"}, response.CodeOK)
	post(super, "role/delete", map[string]any{"id": 1}, response.CodeBadRequest)
	post(super, "role/delete", map[string]any{"id": 2}, response.CodeBadRequest)
	post(super, "role/edit", map[string]any{"id": 1, "name": "Built-in administrator", "key": "other-super"}, response.CodeBadRequest)
	post(super, "role/edit", map[string]any{"id": 1, "name": "Built-in administrator", "key": "super", "status": 2}, response.CodeBadRequest)
	post(super, "role/edit", map[string]any{"id": 1, "name": "Built-in administrator", "key": "super"}, response.CodeOK)
	post(super, "role/edit", map[string]any{"id": 2, "name": "Operations", "key": "super"}, response.CodeBadRequest)
	post(super, "member/edit", map[string]any{"id": 2, "username": "opsuser", "roleId": 99}, response.CodeBadRequest)
	post(super, "member/edit", map[string]any{"id": 99, "username": "missing", "roleId": 2}, response.CodeNotFound)

	post(super, "role/updatePermissions", map[string]any{"id": 2, "menuIds": []int{1}}, response.CodeOK)
	post(super, "role/updatePermissions", map[string]any{"id": 2, "menuIds": []int{99}}, response.CodeBadRequest)
	if env := doJSON(t, handler, http.MethodGet, "/admin/member/list", ops, nil); env.Code != response.CodeOK {
		t.Fatalf("invalid menu update changed existing permissions: %+v", env)
	}

	post(super, "role/edit", map[string]any{"id": 2, "name": "Renamed operations", "key": "ops-renamed"}, response.CodeOK)
	if env := doJSON(t, handler, http.MethodGet, "/admin/member/info", ops, nil); env.Code != response.CodeUnauthorized {
		t.Fatalf("old role key session remained valid: %+v", env)
	}
	ops = login(t, handler, "opsuser", "ops123")
	if env := doJSON(t, handler, http.MethodGet, "/admin/member/list", ops, nil); env.Code != response.CodeOK {
		t.Fatalf("role rename lost assigned permissions: %+v", env)
	}

	post(super, "member/edit", map[string]any{"id": 2, "username": "opsuser", "roleId": 2, "status": 2}, response.CodeOK)
	post(super, "role/delete", map[string]any{"id": 2}, response.CodeBadRequest) // disabled user still references role
	post(super, "member/delete", map[string]any{"id": 2}, response.CodeOK)
	if _, err := svc.FindMemberByID(context.Background(), 2); err != gorm.ErrRecordNotFound {
		t.Fatalf("deleted account still readable: %v", err)
	}
	if env := doJSON(t, handler, http.MethodGet, "/admin/member/info", ops, nil); env.Code != response.CodeUnauthorized {
		t.Fatalf("deleted user session remained valid: %+v", env)
	}
	post(super, "role/delete", map[string]any{"id": 2}, response.CodeOK)
	post(super, "role/delete", map[string]any{"id": 2}, response.CodeNotFound)
	newRole := post(super, "role/edit", map[string]any{"name": "Recreated", "key": "ops-renamed"}, response.CodeOK).Data.(map[string]any)["id"]
	post(super, "member/edit", map[string]any{"username": "new-reader", "password": "ordinary123", "roleId": newRole}, response.CodeOK)
	reader := login(t, handler, "new-reader", "ordinary123")
	if env := doJSON(t, handler, http.MethodGet, "/admin/member/list", reader, nil); env.Code != response.CodeForbidden {
		t.Fatalf("recycled role key recovered deleted grants: %+v", env)
	}
	if env := doJSON(t, handler, http.MethodGet, "/admin/role/getPermissions?id=2", super, nil); env.Data.(map[string]any)["menuIds"] != nil {
		ids, _ := env.Data.(map[string]any)["menuIds"].([]any)
		if len(ids) != 0 {
			t.Fatalf("deleted role left permission links: %v", ids)
		}
	}
}
