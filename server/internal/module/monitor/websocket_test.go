package monitor

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	jwtpkg "auroraops/internal/pkg/jwt"
	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
)

func TestMonitorStrictOrigin(t *testing.T) {
	for _, tc := range []struct {
		name, origin, host, remote, forwarded string
		tls, want                             bool
	}{
		{"localhost development", "http://localhost:5173", "localhost:5173", "127.0.0.1:5555", "", false, true},
		{"IPv6 loopback", "http://[::1]:8000", "[::1]:8000", "[::1]:5555", "", false, true},
		{"direct HTTPS", "https://OPS.example.test", "ops.example.test:443", "203.0.113.7:5555", "", true, true},
		{"private proxy HTTPS", "https://ops.example.test", "ops.example.test", "172.17.0.2:5555", "https", false, true},
		{"public spoofed proxy", "https://ops.example.test", "ops.example.test", "203.0.113.7:5555", "https", false, false},
		{"plaintext public", "http://ops.example.test", "ops.example.test", "127.0.0.1:5555", "", false, false},
		{"cross-origin", "https://other.example.test", "ops.example.test", "127.0.0.1:5555", "https", false, false},
		{"port mismatch", "https://ops.example.test:80", "ops.example.test", "127.0.0.1:5555", "https", false, false},
		{"unverified TLS", "https://ops.example.test", "ops.example.test", "127.0.0.1:5555", "", false, false},
		{"userinfo invalid", "https://name@ops.example.test", "ops.example.test", "127.0.0.1:5555", "https", false, false},
		{"path invalid", "https://ops.example.test/", "ops.example.test", "127.0.0.1:5555", "https", false, false},
		{"mixed origin scheme", "http://localhost", "localhost", "127.0.0.1:5555", "https", false, false},
		{"missing origin", "", "ops.example.test", "127.0.0.1:5555", "https", false, false},
		{"multiple forwarded schemes", "https://ops.example.test", "ops.example.test", "127.0.0.1:5555", "https,http", false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "http://"+tc.host+"/admin/monitor/service/ws", nil)
			req.RemoteAddr = tc.remote
			req.Header.Set("Origin", tc.origin)
			req.Header.Set("X-Forwarded-Proto", tc.forwarded)
			if tc.tls {
				req.TLS = &tls.ConnectionState{}
			}
			if got := sameMonitorOrigin(req); got != tc.want {
				t.Fatalf("want %t, got %t", tc.want, got)
			}
		})
	}
}

func TestMonitorWebSocketStreamsAndRechecksTheReadPermission(t *testing.T) {
	h := NewHandler(t.TempDir())
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	h.Start(ctx)
	manager := jwtpkg.NewManager("disposable_monitor_websocket_test_secret", "test", 1)
	token, _, err := manager.Sign(jwtpkg.Claims{UserID: 1, RoleKey: "ops", App: "admin"})
	if err != nil {
		t.Fatal(err)
	}
	var revoke, deny atomic.Bool
	r := gin.New()
	r.GET("/admin/monitor/service/ws", h.WebSocket(manager.Parse,
		func(_ context.Context, _ *jwtpkg.Claims) (bool, error) { return !revoke.Load(), nil },
		func(role string) (bool, error) { return role == "ops" && !deny.Load(), nil },
	))
	server := httptest.NewServer(r)
	defer server.Close()
	path := "ws" + strings.TrimPrefix(server.URL, "http") + "/admin/monitor/service/ws"
	dial := func(url, origin string) (*websocket.Conn, *http.Response, error) {
		return websocket.DefaultDialer.Dial(url, http.Header{"Origin": []string{origin}})
	}
	for _, denied := range []struct {
		path, origin string
		status       int
	}{
		{path, "http://not-your-app.example.test", 403},
		{path + "?token=never-accepted", server.URL, 400},
	} {
		conn, res, err := dial(denied.path, denied.origin)
		if conn != nil {
			conn.Close()
		}
		if res != nil {
			res.Body.Close()
		}
		if err == nil || res == nil || res.StatusCode != denied.status {
			t.Fatalf("handshake accepted bad origin/query: %v, %v", res, err)
		}
	}
	open := func(actual string) *websocket.Conn {
		t.Helper()
		conn, _, err := dial(path, server.URL)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { conn.Close() })
		if err := conn.SetReadDeadline(time.Now().Add(3 * time.Second)); err != nil {
			t.Fatal(err)
		}
		if err := conn.WriteJSON(map[string]string{"type": "authenticate", "token": actual}); err != nil {
			t.Fatal(err)
		}
		return conn
	}
	closePolicy := func(conn *websocket.Conn) {
		t.Helper()
		if _, _, err := conn.ReadMessage(); !websocket.IsCloseError(err, websocket.ClosePolicyViolation) {
			t.Fatalf("expected policy violation with no leaked snapshot, got %v", err)
		}
	}
	closePolicy(open("invalid-test-token"))
	deny.Store(true)
	closePolicy(open(token))
	deny.Store(false)

	type frame struct {
		Type string
		Data struct {
			History    []metricPoint
			SampleTime time.Time
		}
	}
	readFrame := func(conn *websocket.Conn) frame {
		t.Helper()
		messageType, data, err := conn.ReadMessage()
		if err != nil {
			t.Fatal(err)
		}
		if messageType != websocket.TextMessage || strings.Contains(string(data), token) {
			t.Fatal("unexpected frame or token disclosure")
		}
		var out frame
		if err := json.Unmarshal(data, &out); err != nil || out.Type != "snapshot" || len(out.Data.History) == 0 {
			t.Fatalf("bad metrics frame: %v", err)
		}
		return out
	}
	socket := open(token)
	first := readFrame(socket)
	h.collect()
	next := readFrame(socket)
	if !next.Data.SampleTime.After(first.Data.SampleTime) || len(next.Data.History) <= len(first.Data.History) {
		t.Fatalf("second real sample did not advance")
	}
	deny.Store(true)
	h.collect()
	closePolicy(socket)
	deny.Store(false)
	second := open(token)
	readFrame(second)
	revoke.Store(true)
	h.collect()
	closePolicy(second)
}
