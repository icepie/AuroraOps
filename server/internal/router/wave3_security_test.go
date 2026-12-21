package router_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"auroraops/internal/module/ops"
	"auroraops/internal/module/system"
	"auroraops/internal/pkg/password"
	"github.com/gorilla/websocket"
)

func loginHelper(t *testing.T, h http.Handler, username, pass string, remember *bool) (string, int64) {
	t.Helper()
	body := map[string]any{"username": username, "password": pass}
	if remember != nil {
		body["remember"] = *remember
	}
	res := doJSON(t, h, http.MethodPost, "/admin/site/accountLogin", "", body)
	if res.Code != 0 {
		t.Fatalf("login %s failed: %+v", username, res)
	}
	raw, _ := json.Marshal(res.Data)
	var out struct {
		Token   string `json:"token"`
		Expires int64  `json:"expires"`
	}
	_ = json.Unmarshal(raw, &out)
	return out.Token, out.Expires
}

func TestWave3FirstFrameWSAuthSessionOwnerAndRememberTTL(t *testing.T) {
	engine, _, _ := setupTestServerWithDB(t, "wave3_ws_auth")

	// Remember=false issues shorter TTL than Remember=true.
	remTrue, remFalse := true, false
	adminTok, expLong := loginHelper(t, engine, "admin", "super123", &remTrue)
	_, expShort := loginHelper(t, engine, "admin", "super123", &remFalse)
	if expShort >= expLong {
		t.Fatalf("expected remember=false TTL (%d) to be shorter than remember=true TTL (%d)", expShort, expLong)
	}
	opsTok, _ := loginHelper(t, engine, "opsuser", "ops123", nil)

	// Admin creates a terminal session.
	res := doJSON(t, engine, http.MethodPost, "/admin/opsDevice/terminal/create", adminTok, map[string]any{
		"deviceId": 1,
		"cols":     80,
		"rows":     24,
	})
	if res.Code != 0 {
		t.Fatalf("create terminal session failed: %+v", res)
	}
	raw, _ := json.Marshal(res.Data)
	var created struct {
		SessionID string `json:"sessionId"`
	}
	_ = json.Unmarshal(raw, &created)

	srv := httptest.NewServer(engine)
	defer srv.Close()
	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/admin/opsDevice/terminal/ws?sessionId=" + created.SessionID

	// 1. Connecting without URL token and authenticating via first JSON frame succeeds for owner.
	ws, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("dial tokenless terminal ws: %v", err)
	}
	if err := ws.WriteJSON(map[string]string{"type": "auth", "token": adminTok}); err != nil {
		t.Fatalf("send first-frame auth: %v", err)
	}
	_ = ws.SetReadDeadline(time.Now().Add(2 * time.Second))
	var ready map[string]any
	if err := ws.ReadJSON(&ready); err != nil {
		t.Fatalf("expected ready frame after first-frame auth: %v", err)
	}
	if ready["type"] != "ready" {
		t.Fatalf("expected ready frame, got %+v", ready)
	}
	_ = ws.Close()

	// 2. Different user attempting to hijack admin's sessionId via first-frame auth is closed.
	wsOther, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("dial hijack ws: %v", err)
	}
	defer wsOther.Close()
	_ = wsOther.WriteJSON(map[string]string{"type": "auth", "token": opsTok})
	_ = wsOther.SetReadDeadline(time.Now().Add(2 * time.Second))
	if _, _, err := wsOther.ReadMessage(); err == nil {
		t.Fatalf("expected session owner mismatch to close connection")
	}

	// 3. Cross-origin browser request is rejected at upgrade.
	badHeaders := http.Header{"Origin": []string{"https://evil.example.com"}}
	_, resp, err := websocket.DefaultDialer.Dial(wsURL, badHeaders)
	if err == nil {
		t.Fatalf("expected cross-origin WS upgrade to be rejected")
	}
	if resp != nil && resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for cross-origin WS, got %d", resp.StatusCode)
	}
}

func TestWave3DepartmentScopeEnforcedWithoutQueryParam(t *testing.T) {
	engine, sysSvc, gdb := setupTestServerWithDB(t, "wave3_dept_scope")

	deptA := system.AdminDept{Name: "Dept Alpha", Status: system.StatusEnabled, Level: 1}
	deptB := system.AdminDept{Name: "Dept Beta", Status: system.StatusEnabled, Level: 1}
	if err := gdb.Create(&deptA).Error; err != nil {
		t.Fatalf("create deptA: %v", err)
	}
	if err := gdb.Create(&deptB).Error; err != nil {
		t.Fatalf("create deptB: %v", err)
	}

	devA := ops.OpsDevice{Name: "Alpha Host", DepartmentID: deptA.ID, Status: 1}
	devB := ops.OpsDevice{Name: "Beta Host", DepartmentID: deptB.ID, Status: 1}
	if err := gdb.Create(&devA).Error; err != nil {
		t.Fatalf("create devA: %v", err)
	}
	if err := gdb.Create(&devB).Error; err != nil {
		t.Fatalf("create devB: %v", err)
	}

	var opsRole system.AdminRole
	if err := gdb.Where("key = ?", "ops").First(&opsRole).Error; err != nil {
		t.Fatalf("find ops role: %v", err)
	}
	opsMenu := system.AdminMenu{
		Title:       "Ops Device Read",
		Name:        "wave3_ops_device_read",
		Type:        3,
		Permissions: "GET:/opsDevice/list,GET:/opsDevice/view",
		Status:      system.StatusEnabled,
	}
	if err := gdb.Create(&opsMenu).Error; err != nil {
		t.Fatalf("create ops menu: %v", err)
	}
	if err := gdb.Create(&system.AdminRoleMenu{RoleID: opsRole.ID, MenuID: opsMenu.ID}).Error; err != nil {
		t.Fatalf("bind ops role menu: %v", err)
	}
	hash, _ := password.Hash("Scoped1234!")
	user := system.AdminMember{
		Username:     "alpha_ops",
		RealName:     "Alpha Ops",
		PasswordHash: hash,
		RoleID:       opsRole.ID,
		DeptID:       deptA.ID,
		Status:       system.StatusEnabled,
	}
	if err := gdb.Create(&user).Error; err != nil {
		t.Fatalf("create user: %v", err)
	}
	if err := system.EnsureDeviceAndEnrollmentMenus(context.Background(), gdb); err != nil {
		t.Fatalf("ensure menus: %v", err)
	}
	if err := sysSvc.SyncAllRolesCasbin(context.Background()); err != nil {
		t.Fatalf("sync casbin: %v", err)
	}

	tok, _ := loginHelper(t, engine, "alpha_ops", "Scoped1234!", nil)

	// Listing without ?departmentId= must only return Dept Alpha devices.
	listRes := doJSON(t, engine, http.MethodGet, "/admin/opsDevice/list?page=1&pageSize=50", tok, nil)
	if listRes.Code != 0 {
		t.Fatalf("list failed: %+v", listRes)
	}
	raw, _ := json.Marshal(listRes.Data)
	var page struct {
		List []struct {
			ID           uint64 `json:"id"`
			DepartmentID int64  `json:"departmentId"`
		} `json:"list"`
	}
	_ = json.Unmarshal(raw, &page)
	if len(page.List) != 1 || page.List[0].ID != devA.ID {
		t.Fatalf("expected only Dept Alpha device (%d), got %+v", devA.ID, page.List)
	}

	// Viewing Dept Beta device directly must be forbidden.
	viewB := doJSON(t, engine, http.MethodGet, fmt.Sprintf("/admin/opsDevice/view?id=%d", devB.ID), tok, nil)
	if viewB.Code == 0 {
		t.Fatalf("expected forbidden when viewing out-of-scope Dept Beta device, got %+v", viewB)
	}
}
