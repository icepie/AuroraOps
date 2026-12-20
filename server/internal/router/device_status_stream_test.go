package router_test

import (
	"bytes"

	"auroraops/internal/pkg/statuswire"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"auroraops/internal/module/ops"
	"auroraops/internal/module/system"
	"github.com/gorilla/websocket"
)

func TestDeviceStatusStreamWSSReadOnlyScopedAndRevocable(t *testing.T) {
	handler, _, db := setupTestServerWithDB(t, "device_live_status")
	admin := login(t, handler, "admin", "super123")
	token := login(t, handler, "opsuser", "ops123")
	org := func(name string, parent int64) int64 {
		t.Helper()
		d := system.AdminDept{Name: name, Pid: parent, Status: system.StatusEnabled}
		if err := db.Create(&d).Error; err != nil {
			t.Fatal(err)
		}
		return d.ID
	}
	parent := org("QA parent", 0)
	child := org("QA child", parent)
	other := org("QA unrelated", 0)
	if err := db.Model(&system.AdminMember{}).Where("username = ?", "opsuser").Update("dept_id", parent).Error; err != nil {
		t.Fatal(err)
	}
	create := func(dept int64, lastSeen *time.Time) uint64 {
		t.Helper()
		d := ops.OpsDevice{Name: "QA private name", DepartmentID: dept, HeartbeatAt: lastSeen, IP: "192.0.2.9", MonitorSnapshot: "synthetic raw payload"}
		if err := db.Create(&d).Error; err != nil {
			t.Fatal(err)
		}
		return d.ID
	}
	current := time.Now().UTC().Truncate(time.Second)
	stale := current.Add(-2 * time.Minute)
	live, never, old, outside, unassigned := create(parent, &current), create(child, nil), create(parent, &stale), create(other, &current), create(0, &current)
	ids := []uint64{live, never, old, outside, unassigned}

	srv := httptest.NewTLSServer(handler)
	defer srv.Close()
	tls := srv.Client().Transport.(*http.Transport).TLSClientConfig.Clone()
	dialer := websocket.Dialer{TLSClientConfig: tls, HandshakeTimeout: 2 * time.Second}
	path := "wss" + strings.TrimPrefix(srv.URL, "https") + "/admin/opsDevice/status/ws"
	dial := func(tok string, sub []uint64) *websocket.Conn {
		t.Helper()
		ws, _, err := dialer.Dial(path, http.Header{"Origin": []string{srv.URL}})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { ws.Close() })
		if err := ws.SetReadDeadline(time.Now().Add(8 * time.Second)); err != nil {
			t.Fatal(err)
		}
		if err := ws.WriteJSON(map[string]any{"type": "authenticate", "token": tok, "ids": sub}); err != nil {
			t.Fatal(err)
		}
		return ws
	}
	policyClose := func(ws *websocket.Conn) {
		t.Helper()
		if _, _, err := ws.ReadMessage(); !websocket.IsCloseError(err, websocket.ClosePolicyViolation) {
			t.Fatalf("expected policy close: %v", err)
		}
	}
	read := func(ws *websocket.Conn) map[uint64]bool {
		t.Helper()
		kind, data, err := ws.ReadMessage()
		if err != nil || kind != websocket.TextMessage {
			t.Fatalf("no status frame: %v", err)
		}
		var frame struct {
			Type string                       `json:"type"`
			Data []map[string]json.RawMessage `json:"data"`
		}
		if err := json.Unmarshal(data, &frame); err != nil || frame.Type != "snapshot" {
			t.Fatalf("bad frame: %v", err)
		}
		result := make(map[uint64]bool, len(frame.Data))
		for _, row := range frame.Data {
			if len(row) != 3 || row["id"] == nil || row["online"] == nil || row["lastSeen"] == nil {
				t.Fatalf("unexpected projection %v", row)
			}
			var id uint64
			var online bool
			if json.Unmarshal(row["id"], &id) != nil || json.Unmarshal(row["online"], &online) != nil {
				t.Fatal("invalid field type")
			}
			result[id] = online
		}
		return result
	}
	for _, spec := range []struct {
		suffix, origin string
		code           int
	}{{"", "https://example.test", 403}, {"?unexpected=1", srv.URL, 400}} {
		ws, resp, err := dialer.Dial(path+spec.suffix, http.Header{"Origin": []string{spec.origin}})
		if ws != nil {
			ws.Close()
		}
		if resp != nil && resp.Body != nil {
			resp.Body.Close()
		}
		if err == nil || resp == nil || resp.StatusCode != spec.code {
			t.Fatalf("unexpected upgrade: %v %v", resp, err)
		}
	}
	policyClose(dial("invalid", ids))
	policyClose(dial(admin, []uint64{live, live}))
	policyClose(dial(token, ids))
	menu := system.AdminMenu{Name: "qaDeviceStatusReader", Title: "QA Device Status", Type: 3, Permissions: "GET:/opsDevice/list", Status: system.StatusEnabled}
	if err := db.Create(&menu).Error; err != nil {
		t.Fatal(err)
	}
	grants := func(menuIDs []int64) {
		t.Helper()
		if r := doJSON(t, handler, http.MethodPost, "/admin/role/updatePermissions", admin, map[string]any{"id": 2, "menuIds": menuIDs}); r.Code != 0 {
			t.Fatalf("grant: %+v", r)
		}
	}
	grants([]int64{menu.ID})
	ws := dial(token, ids)
	first := read(ws)
	if len(first) != 3 || !first[live] || first[never] || first[old] {
		t.Fatalf("scope/status mismatch: %+v", first)
	}
	for _, id := range []uint64{never, old} {
		if _, ok := first[id]; !ok {
			t.Fatalf("missing in-scope offline device %d", id)
		}
	}
	if err := db.Model(&ops.OpsDevice{}).Where("id = ?", never).Update("heartbeat_at", current).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&ops.OpsDevice{}).Where("id = ?", old).Update("department_id", other).Error; err != nil {
		t.Fatal(err)
	}
	second := read(ws)
	if len(second) != 2 || !second[never] || !second[live] {
		t.Fatalf("heartbeat or device move not reflected: %+v", second)
	}
	super := dial(admin, ids)
	if s := read(super); len(s) != len(ids) || !s[outside] || !s[unassigned] {
		t.Fatalf("admin projection: %+v", s)
	}
	super.Close()
	grants([]int64{})
	policyClose(ws)
	grants([]int64{menu.ID})
	logoutWS := dial(token, ids)
	read(logoutWS)
	if r := doJSON(t, handler, http.MethodPost, "/admin/site/logout", token, nil); r.Code != 0 {
		t.Fatalf("logout: %+v", r)
	}
	policyClose(logoutWS)
	writeWS := dial(admin, ids)
	read(writeWS)
	if err := writeWS.WriteJSON(map[string]any{"type": "unexpected"}); err != nil {
		t.Fatal(err)
	}
	policyClose(writeWS)
}

func TestDeviceStatusBinaryWSNegotiationAndJSONCompatibility(t *testing.T) {
	handler, _, db := setupTestServerWithDB(t, "device_status_binary")
	admin := login(t, handler, "admin", "super123")
	ordinary := login(t, handler, "opsuser", "ops123")
	seen := time.Now().UTC().Truncate(time.Millisecond)
	rows := []ops.OpsDevice{{Name: "QA connected", HeartbeatAt: &seen}, {Name: "QA idle"}}
	if err := db.Create(&rows).Error; err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewTLSServer(handler)
	defer srv.Close()
	path := "wss" + strings.TrimPrefix(srv.URL, "https") + "/admin/opsDevice/status/ws"
	tls := srv.Client().Transport.(*http.Transport).TLSClientConfig.Clone()
	dial := func(protocol, tok string) *websocket.Conn {
		t.Helper()
		d := websocket.Dialer{TLSClientConfig: tls, HandshakeTimeout: 2 * time.Second}
		if protocol != "" {
			d.Subprotocols = []string{protocol}
		}
		ws, _, err := d.Dial(path, http.Header{"Origin": []string{srv.URL}})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { ws.Close() })
		if err := ws.SetReadDeadline(time.Now().Add(6 * time.Second)); err != nil {
			t.Fatal(err)
		}
		if ws.Subprotocol() != protocol {
			t.Fatalf("unexpected negotiated version %q", ws.Subprotocol())
		}
		if err := ws.WriteJSON(map[string]any{"type": "authenticate", "token": tok, "ids": []uint64{rows[0].ID, rows[1].ID}}); err != nil {
			t.Fatal(err)
		}
		return ws
	}
	d := websocket.Dialer{TLSClientConfig: tls, HandshakeTimeout: 2 * time.Second, Subprotocols: []string{"unsupported-version"}}
	ws, res, err := d.Dial(path, http.Header{"Origin": []string{srv.URL}})
	if ws != nil {
		ws.Close()
	}
	if res != nil && res.Body != nil {
		res.Body.Close()
	}
	if err == nil || res == nil || res.StatusCode != 400 {
		t.Fatalf("unrecognized subprotocol not rejected: %v %v", res, err)
	}
	ws = dial(statuswire.BinaryProtocol, ordinary)
	if _, _, err := ws.ReadMessage(); !websocket.IsCloseError(err, websocket.ClosePolicyViolation) {
		t.Fatalf("ordinary role without list grant received data: %v", err)
	}
	ws = dial(statuswire.BinaryProtocol, admin)
	k, b, err := ws.ReadMessage()
	if err != nil || k != websocket.BinaryMessage {
		t.Fatalf("binary snapshot: %v", err)
	}
	expected, err := statuswire.EncodeBinaryV1([]statuswire.Row{
		{ID: rows[0].ID, Online: true, LastSeen: &seen}, {ID: rows[1].ID},
	})
	if err != nil || !bytes.Equal(b, expected) {
		t.Fatalf("unexpected binary projection %x", b)
	}
	legacy := dial("", admin)
	k, j, err := legacy.ReadMessage()
	if err != nil || k != websocket.TextMessage {
		t.Fatalf("legacy JSON: %v", err)
	}
	var old struct {
		Type string           `json:"type"`
		Data []statuswire.Row `json:"data"`
	}
	if err := json.Unmarshal(j, &old); err != nil || old.Type != "snapshot" || len(old.Data) != 2 || old.Data[0].LastSeen == nil || !old.Data[0].LastSeen.Equal(seen) {
		t.Fatalf("legacy payload wrong: %v %s", err, j)
	}
	t.Logf("canonical two-row WebSocket application payload: binary=%d bytes, JSON=%d bytes (uncompressed, not including frame/TLS overhead)", len(b), len(j))
	if y := doJSON(t, handler, http.MethodPost, "/admin/site/logout", admin, nil); y.Code != 0 {
		t.Fatalf("logout: %+v", y)
	}
	if _, _, err := ws.ReadMessage(); !websocket.IsCloseError(err, websocket.ClosePolicyViolation) {
		t.Fatalf("binary mode stayed open on logout: %v", err)
	}
}
