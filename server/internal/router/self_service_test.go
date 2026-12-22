package router_test

import (
	"context"
	"net/http"
	"testing"

	"auroraops/internal/pkg/response"
)

func TestPreferencesAreSelfOnlyAndPasswordRevokesOnlyOwnSessions(t *testing.T) {
	h, svc := setupTestServer(t, "self_service")
	super := login(t, h, "admin", "super123")
	first := login(t, h, "opsuser", "ops123")
	second := login(t, h, "opsuser", "ops123")
	do := func(method, path, token string, value map[string]any, want int) response.Envelope {
		t.Helper()
		got := doJSON(t, h, method, "/admin"+path, token, value)
		if got.Code != want {
			t.Fatalf("%s %s: got %d %q, want %d", method, path, got.Code, got.Message, want)
		}
		return got
	}
	do(http.MethodPost, "/member/profile", "", map[string]any{"realName": "forbidden"}, response.CodeUnauthorized)
	do(http.MethodPost, "/member/password", "", map[string]any{"oldPassword": "old", "newPassword": "example!"}, response.CodeUnauthorized)
	for _, field := range []string{"id", "roleId", "username", "status", "deptId", "password", "avatar"} {
		do(http.MethodPost, "/member/profile", first, map[string]any{"realName": "Forbidden", field: "rejected"}, response.CodeBadRequest)
	}
	do(http.MethodPost, "/member/profile", first, map[string]any{}, response.CodeBadRequest)
	do(http.MethodPost, "/member/profile", first, map[string]any{"email": "Example <email@domain.com>"}, response.CodeBadRequest)
	do(http.MethodPost, "/member/profile", first, map[string]any{"mobile": "not a phone"}, response.CodeBadRequest)
	values := do(http.MethodPost, "/member/profile", first, map[string]any{"realName": "  运维同学  ", "email": "ops@example.org", "mobile": "+86 12345678"}, response.CodeOK).Data.(map[string]any)
	if values["realName"] != "运维同学" || values["email"] != "ops@example.org" || values["mobile"] != "+86 12345678" {
		t.Fatalf("incorrect profile payload: %v", values)
	}
	values = do(http.MethodPost, "/member/profile", first, map[string]any{"mobile": ""}, response.CodeOK).Data.(map[string]any)
	if values["realName"] != "运维同学" || values["email"] != "ops@example.org" || values["mobile"] != "" {
		t.Fatalf("partial profile cleared omitted fields: %v", values)
	}
	info := do(http.MethodGet, "/member/info", first, nil, response.CodeOK).Data.(map[string]any)
	if info["username"] != "opsuser" || info["roleId"] != float64(2) || info["isSuper"] != false || info["realName"] != "运维同学" {
		t.Fatalf("wrong principal after update: %v", info)
	}
	admin, err := svc.FindMemberByID(context.Background(), 1)
	if err != nil || admin.RealName != "Super Admin" {
		t.Fatalf("super changed from ordinary profile request: %v", err)
	}
	do(http.MethodPost, "/member/password", first, map[string]any{"oldPassword": "ops123", "newPassword": "weak"}, response.CodeBadRequest)
	do(http.MethodPost, "/member/password", first, map[string]any{"oldPassword": "bad-password", "newPassword": "NewDevPass!763"}, response.CodeBadRequest)
	do(http.MethodGet, "/member/info", second, nil, response.CodeOK)
	changed := do(http.MethodPost, "/member/password", first, map[string]any{"oldPassword": "ops123", "newPassword": "NewDevPass!763"}, response.CodeOK)
	if changed.Data.(map[string]any)["reauthenticate"] != true {
		t.Fatalf("missing relogin requirement: %+v", changed)
	}
	for _, token := range []string{first, second} {
		do(http.MethodGet, "/member/info", token, nil, response.CodeUnauthorized)
		do(http.MethodPost, "/member/profile", token, map[string]any{"realName": "revoked"}, response.CodeUnauthorized)
	}
	do(http.MethodGet, "/member/info", super, nil, response.CodeOK)
	do(http.MethodPost, "/site/accountLogin", "", map[string]any{"username": "opsuser", "password": "ops123"}, response.CodeBadRequest)
	newToken := login(t, h, "opsuser", "NewDevPass!763")
	do(http.MethodGet, "/member/info", newToken, nil, response.CodeOK)
}

func TestUserAdminFilteringAndNarrowStateUpdates(t *testing.T) {
	h, _ := setupTestServer(t, "member_state")
	super := login(t, h, "admin", "super123")
	ops := login(t, h, "opsuser", "ops123")
	env := doJSON(t, h, http.MethodPost, "/admin/member/profile", ops, map[string]any{"email": "ops@example.org", "mobile": "+99-12345678"})
	if env.Code != response.CodeOK {
		t.Fatalf("setup user profile %+v", env)
	}
	status := func(token string, id, value, expected int) {
		t.Helper()
		env := doJSON(t, h, http.MethodPost, "/admin/member/status", token, map[string]any{"id": id, "status": value})
		if env.Code != expected {
			t.Fatalf("status, want %d: %+v", expected, env)
		}
	}
	list := func(q string, expected int) []any {
		t.Helper()
		e := doJSON(t, h, http.MethodGet, "/admin/member/list?"+q, super, nil)
		if e.Code != expected {
			t.Fatalf("filter, want %d: %+v", expected, e)
		}
		if e.Data == nil {
			return nil
		}
		rows, _ := e.Data.(map[string]any)["list"].([]any)
		return rows
	}
	status(ops, 2, 2, response.CodeForbidden)
	status(super, 1, 2, response.CodeBadRequest)
	status(super, 2, 99, response.CodeBadRequest)
	status(super, 200, 2, response.CodeNotFound)
	status(super, 2, 2, response.CodeOK)
	if got := doJSON(t, h, http.MethodGet, "/admin/member/info", ops, nil); got.Code != response.CodeUnauthorized {
		t.Fatalf("disabled session active: %+v", got)
	}
	if rows := list("status=2&email=example.org&mobile=1234", response.CodeOK); len(rows) != 1 || rows[0].(map[string]any)["realName"] != "Ops Engineer" {
		t.Fatalf("status wrote unrelated profile data, or filters ignored: %v", rows)
	}
	if rows := list("status=1&email=example.org", response.CodeOK); len(rows) != 0 {
		t.Fatalf("disabled user matched enabled filter: %v", rows)
	}
	list("status=9", response.CodeBadRequest)
	status(super, 2, 1, response.CodeOK)
}

func TestVerifyOwnPasswordForLockscreen(t *testing.T) {
	h, _ := setupTestServer(t, "verify_password")
	ops := login(t, h, "opsuser", "ops123")

	if env := doJSON(t, h, http.MethodPost, "/admin/member/verifyPassword", "", map[string]any{"password": "ops123"}); env.Code != response.CodeUnauthorized {
		t.Fatalf("expected 401 unauthenticated, got %+v", env)
	}
	if env := doJSON(t, h, http.MethodPost, "/admin/member/verifyPassword", ops, map[string]any{"password": ""}); env.Code != response.CodeBadRequest {
		t.Fatalf("expected 400 empty password, got %+v", env)
	}
	if env := doJSON(t, h, http.MethodPost, "/admin/member/verifyPassword", ops, map[string]any{"password": "wrong-pass"}); env.Code != response.CodeBadRequest {
		t.Fatalf("expected 400 wrong password, got %+v", env)
	}
	ok := doJSON(t, h, http.MethodPost, "/admin/member/verifyPassword", ops, map[string]any{"password": "ops123"})
	if ok.Code != response.CodeOK || ok.Data.(map[string]any)["verified"] != true {
		t.Fatalf("expected 200 verified=true, got %+v", ok)
	}
	// Session must remain intact after verification
	if info := doJSON(t, h, http.MethodGet, "/admin/member/info", ops, nil); info.Code != response.CodeOK {
		t.Fatalf("expected session intact, got %+v", info)
	}
}
