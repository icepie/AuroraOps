package router_test

import (
	"bytes"
	"encoding/binary"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"auroraops/internal/config"
	"auroraops/internal/module/appearance"
	"auroraops/internal/module/auth"
	"auroraops/internal/module/branding"
	"auroraops/internal/module/enrollment"
	"auroraops/internal/module/monitor"
	"auroraops/internal/module/ops"
	"auroraops/internal/module/system"
	"auroraops/internal/module/tunnel"
	"auroraops/internal/pkg/db"
	jwtpkg "auroraops/internal/pkg/jwt"
	"auroraops/internal/pkg/password"
	"auroraops/internal/pkg/rbac"
	"auroraops/internal/router"
	"github.com/gorilla/websocket"
)

func TestWeylusGPUDesktopTunnelEndToEnd(t *testing.T) {
	cfg := config.Default()
	cfg.Server.Mode = "test"
	cfg.Server.StaticAdminDir = ""
	cfg.Database.Driver = "sqlite"
	cfg.Database.DSN = "file:weylus_gpu_e2e?mode=memory&cache=shared"
	cfg.RBAC.ModelPath = ""

	gdb, err := db.Open(cfg.Database)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	for _, fn := range []func() error{
		func() error { return system.AutoMigrate(gdb) },
		func() error { return auth.AutoMigrateSessions(gdb) },
		func() error { return appearance.AutoMigrate(gdb) },
		func() error { return branding.AutoMigrate(gdb) },
		func() error { return ops.AutoMigrate(gdb) },
		func() error { return enrollment.AutoMigrate(gdb) },
	} {
		if err := fn(); err != nil {
			t.Fatalf("migrate: %v", err)
		}
	}

	enforcer, err := rbac.New(gdb, "", cfg.Database.TablePrefix, cfg.RBAC.SuperRoleKey)
	if err != nil {
		t.Fatalf("rbac: %v", err)
	}
	sysSvc := system.NewService(gdb, enforcer)
	tunnelMgr := tunnel.NewManager()
	jwtMgr := jwtpkg.NewManager(cfg.JWT.Secret, cfg.JWT.Issuer, cfg.JWT.ExpireHours)
	enrollSvc := enrollment.NewService(gdb, tunnelMgr, filepath.Join(t.TempDir(), "imgs"), "AuroraOps-Weylus")

	superRole := system.AdminRole{Name: "超级管理员", Key: "super", Status: system.StatusEnabled}
	if err := gdb.Create(&superRole).Error; err != nil {
		t.Fatalf("seed role: %v", err)
	}
	hash, _ := password.Hash("super123")
	if err := gdb.Create(&system.AdminMember{
		Username:     "admin",
		RealName:     "Admin",
		RoleID:       superRole.ID,
		PasswordHash: hash,
		Status:       system.StatusEnabled,
	}).Error; err != nil {
		t.Fatalf("seed admin: %v", err)
	}

	engine := router.New(router.Dependencies{
		Config:      cfg,
		JWT:         jwtMgr,
		Enforcer:    enforcer,
		AuthH:       auth.NewHandler(sysSvc, jwtMgr, auth.NewSessionStore(gdb)),
		MonitorH:    monitor.NewHandler(),
		BrandingH:   branding.NewHandler(gdb),
		AppearanceH: appearance.NewHandler(gdb),
		SysH:        system.NewHandler(sysSvc),
		OpsH:        ops.NewHandler(gdb, tunnelMgr),
		EnrollH:     enrollment.NewHandler(enrollSvc),
		Tunnel:      tunnelMgr,
	})

	srv := httptest.NewServer(engine)
	defer srv.Close()
	wsBase := "ws" + strings.TrimPrefix(srv.URL, "http")

	adminToken := login(t, engine, "admin", "super123")

	if _, err := enrollSvc.SaveAccessPassword(t.Context(), enrollment.SaveAccessPasswordInput{
		Enabled:       true,
		Password:      "WeylusPass123",
		ActorUserID:   1,
		ActorUsername: "admin",
	}); err != nil {
		t.Fatalf("save access password: %v", err)
	}
	devUUID := "22222222-3333-4444-8555-666666666666"
	regRes, err := enrollSvc.RegisterDevice(t.Context(), enrollment.RegisterDeviceInput{
		EnrollmentToken: "WeylusPass123",
		DeviceUUID:      devUUID,
		DeviceName:      "weylus-host-01",
		Hostname:        "weylus-host",
		OsName:          "Windows 11",
		Architecture:    "amd64",
	})
	if err != nil {
		t.Fatalf("register device: %v", err)
	}

	// Before GPU tunnel connects, desktop/create reports mjpeg fallback.
	beforeCreate := doJSON(t, engine, http.MethodPost, "/admin/opsDevice/desktop/create", adminToken, map[string]any{
		"deviceId": regRes.DeviceID,
	})
	beforeMap, _ := beforeCreate.Data.(map[string]any)
	if beforeMap["desktopProtocol"] != "mjpeg" {
		t.Fatalf("expected mjpeg before GPU tunnel connects, got %+v", beforeMap)
	}

	// Reject unauthorized GPU desktop tunnel connection.
	badHeaders := http.Header{
		"X-Device-UUID": []string{devUUID},
		"Authorization": []string{"Bearer invalid-cred"},
	}
	if _, resp, err := websocket.DefaultDialer.Dial(wsBase+"/api/v1/client/gpu-desktop-tunnel", badHeaders); err == nil || (resp != nil && resp.StatusCode != http.StatusUnauthorized) {
		t.Fatalf("expected 401 for bad credentials, err=%v resp=%v", err, resp)
	}

	// Connect authenticated device GPU desktop tunnel.
	devHeaders := http.Header{
		"X-Device-UUID": []string{devUUID},
		"Authorization": []string{"Bearer " + regRes.DeviceCredential},
	}
	devWS, _, err := websocket.DefaultDialer.Dial(wsBase+"/api/v1/client/gpu-desktop-tunnel", devHeaders)
	if err != nil {
		t.Fatalf("dial gpu-desktop-tunnel: %v", err)
	}
	defer devWS.Close()

	deadline := time.Now().Add(2 * time.Second)
	var sessionID, proto, gpuWsPath string
	for time.Now().Before(deadline) {
		cResp := doJSON(t, engine, http.MethodPost, "/admin/opsDevice/desktop/create", adminToken, map[string]any{
			"deviceId": regRes.DeviceID,
		})
		cm, _ := cResp.Data.(map[string]any)
		if cm["desktopProtocol"] == "weylus" {
			sessionID, _ = cm["sessionId"].(string)
			proto, _ = cm["desktopProtocol"].(string)
			gpuWsPath, _ = cm["gpuWsPath"].(string)
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if proto != "weylus" || sessionID == "" || gpuWsPath == "" {
		t.Fatalf("expected weylus desktopProtocol after tunnel connect, got proto=%q path=%q", proto, gpuWsPath)
	}

	// Simulate embedded Weylus service over the multiplexed binary tunnel.
	devDone := make(chan error, 1)
	go func() {
		_, openPkt, err := devWS.ReadMessage()
		if err != nil || len(openPkt) < 9 || openPkt[0] != 1 {
			devDone <- err
			return
		}
		sid := binary.BigEndian.Uint64(openPkt[1:9])

		_, txtPkt, err := devWS.ReadMessage()
		if err != nil || len(txtPkt) < 9 || txtPkt[0] != 2 {
			devDone <- err
			return
		}
		if string(txtPkt[9:]) != `"GetCapturableList"` {
			devDone <- nil
			return
		}

		reply := []byte(`{"CapturableList":["Screen 1 (1920x1080)"]}`)
		pktText := make([]byte, 9+len(reply))
		pktText[0] = 2
		binary.BigEndian.PutUint64(pktText[1:9], sid)
		copy(pktText[9:], reply)
		if err := devWS.WriteMessage(websocket.BinaryMessage, pktText); err != nil {
			devDone <- err
			return
		}

		fmp4 := []byte{0x00, 0x00, 0x00, 0x18, 'f', 't', 'y', 'p', 'i', 's', 'o', '5'}
		pktBin := make([]byte, 9+len(fmp4))
		pktBin[0] = 3
		binary.BigEndian.PutUint64(pktBin[1:9], sid)
		copy(pktBin[9:], fmp4)
		devDone <- devWS.WriteMessage(websocket.BinaryMessage, pktBin)
	}()

	// Browser connects to /admin/opsDevice/desktop/gpu-ws with first-frame auth.
	browserWS, _, err := websocket.DefaultDialer.Dial(wsBase+gpuWsPath, nil)
	if err != nil {
		t.Fatalf("dial browser gpu-ws: %v", err)
	}
	defer browserWS.Close()

	if err := browserWS.WriteJSON(map[string]string{"type": "auth", "token": adminToken}); err != nil {
		t.Fatalf("write auth frame: %v", err)
	}
	if err := browserWS.WriteMessage(websocket.TextMessage, []byte(`"GetCapturableList"`)); err != nil {
		t.Fatalf("write GetCapturableList: %v", err)
	}

	_ = browserWS.SetReadDeadline(time.Now().Add(3 * time.Second))
	mt1, msg1, err := browserWS.ReadMessage()
	if err != nil || mt1 != websocket.TextMessage || !strings.Contains(string(msg1), "Screen 1") {
		t.Fatalf("unexpected text reply: mt=%d msg=%q err=%v", mt1, string(msg1), err)
	}

	mt2, msg2, err := browserWS.ReadMessage()
	if err != nil || mt2 != websocket.BinaryMessage || !bytes.Contains(msg2, []byte("ftyp")) {
		t.Fatalf("unexpected binary fMP4 reply: mt=%d len=%d err=%v", mt2, len(msg2), err)
	}

	if err := <-devDone; err != nil {
		t.Fatalf("device tunnel goroutine error: %v", err)
	}
}
