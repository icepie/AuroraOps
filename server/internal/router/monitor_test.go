package router_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"auroraops/internal/module/auth"
	"auroraops/internal/module/system"
	"auroraops/internal/pkg/response"
	"github.com/gorilla/websocket"
)

func TestObservableSessionsAndAuditedRevocation(t *testing.T) {
	handler, _, db := setupTestServerWithDB(t, "monitor_real_sessions")
	admin := login(t, handler, "admin", "super123")
	ops := login(t, handler, "opsuser", "ops123")
	ops2 := login(t, handler, "opsuser", "ops123")
	if ops == ops2 {
		t.Fatal("distinct logins issued the same token")
	}

	get := func(path, token string) response.Envelope {
		return doJSON(t, handler, http.MethodGet, path, token, nil)
	}
	path := "/admin/monitor/online"
	for _, route := range []string{path, "/admin/monitor/service"} {
		if x := get(route, ""); x.Code != response.CodeUnauthorized {
			t.Fatalf("unscoped route %s: %+v", route, x)
		}
		if x := get(route, ops); x.Code != response.CodeForbidden {
			t.Fatalf("ungranted route %s: %+v", route, x)
		}
	}
	if x := get("/admin/monitor/service", admin); x.Code != 0 {
		t.Fatalf("metrics denied: %+v", x)
	} else {
		raw, _ := json.Marshal(x.Data)
		for _, field := range []string{"scope", "sampleTime", "goRoutines", "memory", "cpu"} {
			if !strings.Contains(string(raw), `"`+field+`"`) {
				t.Fatalf("missing metric %s", field)
			}
		}
		for _, field := range []string{"hostname", "userAgent", "processList", "environment"} {
			if strings.Contains(string(raw), `"`+field+`"`) {
				t.Fatalf("unsafe metric %s", field)
			}
		}
	}
	grant := system.AdminMenu{Title: "Monitor audit test", Name: "monitorAuditTest", Type: 3,
		Permissions: "GET:/monitor/online,GET:/monitor/service,POST:/monitor/online/revoke", Status: system.StatusEnabled}
	if err := db.Create(&grant).Error; err != nil {
		t.Fatal(err)
	}
	if x := doJSON(t, handler, http.MethodPost, "/admin/role/updatePermissions", admin, map[string]any{
		"id": 2, "menuIds": []int64{grant.ID},
	}); x.Code != 0 {
		t.Fatalf("apply grant: %+v", x)
	}
	if x := get(path+"?page=1&pageSize=1", ops); x.Code != 0 || len(x.Data.(map[string]any)["list"].([]any)) != 1 {
		t.Fatalf("paginated granted list: %+v", x)
	}
	x := get(path, admin)
	if x.Code != 0 {
		t.Fatalf("list: %+v", x)
	}
	raw, _ := json.Marshal(x.Data)
	for _, forbidden := range []string{admin, ops, ops2, "userAgent", "ipAddress", "password"} {
		if strings.Contains(string(raw), forbidden) {
			t.Fatalf("list exposed %q", forbidden)
		}
	}
	list := x.Data.(map[string]any)["list"].([]any)
	if len(list) != 3 {
		t.Fatalf("list has %d entries", len(list))
	}
	var adminID, opsID string
	for _, value := range list {
		row := value.(map[string]any)
		if row["current"] == true {
			adminID = row["id"].(string)
		}
		if row["username"] == "opsuser" {
			opsID = row["id"].(string)
		}
	}
	revoke := func(token, id string) response.Envelope {
		return doJSON(t, handler, http.MethodPost, path+"/revoke", token, map[string]string{"id": id})
	}
	if y := revoke(ops, adminID); y.Code != response.CodeForbidden {
		t.Fatalf("ordinary role revoked despite separate guard: %+v", y)
	}
	if y := revoke(admin, adminID); y.Code != response.CodeBadRequest {
		t.Fatalf("self revoke accepted: %+v", y)
	}
	if y := revoke(admin, opsID); y.Code != 0 {
		t.Fatalf("revoke: %+v", y)
	}
	revoked, other := ops, ops2
	if get("/admin/member/info", revoked).Code == 0 {
		revoked, other = other, revoked
	}
	if get("/admin/member/info", revoked).Code != response.CodeUnauthorized ||
		get("/admin/member/info", other).Code != response.CodeOK {
		t.Fatal("revoked wrong session")
	}
	if y := doJSON(t, handler, http.MethodPost, "/admin/site/logout", other, nil); y.Code != 0 {
		t.Fatalf("logout: %+v", y)
	}
	if get("/admin/member/info", other).Code != response.CodeUnauthorized {
		t.Fatal("logout bearer remained valid")
	}
	if y := revoke(admin, opsID); y.Code != response.CodeNotFound {
		t.Fatalf("duplicate revoke: %+v", y)
	}
	var audit []auth.AdminSessionAudit
	if err := db.Order("id").Find(&audit).Error; err != nil {
		t.Fatal(err)
	}
	if len(audit) != 2 || audit[0].Action != "admin_revoke" || audit[0].ActorID != 1 || audit[0].SubjectID != 2 ||
		audit[0].SessionID != opsID || audit[1].Action != "logout" || audit[1].ActorID != 2 {
		t.Fatalf("unexpected audit: %+v", audit)
	}
	if y := get(path, admin); y.Code != 0 || len(y.Data.(map[string]any)["list"].([]any)) != 1 {
		t.Fatalf("revoked or signed-out sessions remained online: %+v", y)
	}
}

func TestWebsocketClosesAfterLoginRevocation(t *testing.T) {
	handler, _, db := setupTestServerWithDB(t, "monitor_ws_revocation")
	admin := login(t, handler, "admin", "super123")
	server := httptest.NewServer(handler)
	defer server.Close()
	create := doJSON(t, handler, http.MethodPost, "/admin/opsDevice/terminal/create", admin, map[string]any{"id": 1, "deviceId": 1})
	if create.Code != 0 {
		t.Fatalf("terminal session: %+v", create)
	}
	sessionID := create.Data.(map[string]any)["sessionId"].(string)
	headers := http.Header{"Authorization": []string{"Bearer " + admin}}
	ws, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http")+"/admin/opsDevice/terminal/ws?sessionId="+sessionID, headers)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	if err := ws.SetReadDeadline(time.Now().Add(9 * time.Second)); err != nil {
		t.Fatal(err)
	}
	if _, _, err := ws.ReadMessage(); err != nil {
		t.Fatalf("WS ready: %v", err)
	}
	if y := doJSON(t, handler, http.MethodPost, "/admin/site/logout", admin, nil); y.Code != 0 {
		t.Fatalf("logout: %+v", y)
	}
	if _, _, err := ws.ReadMessage(); !websocket.IsCloseError(err, websocket.ClosePolicyViolation) {
		t.Fatalf("revoked WS stayed open: %v", err)
	}
	if err := db.First(&auth.AdminSessionAudit{}).Error; err != nil {
		t.Fatal(err)
	}
}
