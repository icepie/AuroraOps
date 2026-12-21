package router_test

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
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
	"auroraops/internal/pkg/agentproto"
	"auroraops/internal/pkg/db"
	jwtpkg "auroraops/internal/pkg/jwt"
	"auroraops/internal/pkg/password"
	"auroraops/internal/pkg/rbac"
	"auroraops/internal/router"
	"github.com/gorilla/websocket"
)

func TestAgentChannelTelemetryFilesTerminalDesktopE2E(t *testing.T) {
	cfg := config.Default()
	cfg.Server.Mode = "test"
	cfg.Server.StaticAdminDir = ""
	cfg.Database.Driver = "sqlite"
	cfg.Database.DSN = "file:agent_channel_e2e?mode=memory&cache=shared"
	cfg.RBAC.ModelPath = ""

	gdb, err := db.Open(cfg.Database)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	if err := system.AutoMigrate(gdb); err != nil {
		t.Fatalf("migrate system: %v", err)
	}
	if err := auth.AutoMigrateSessions(gdb); err != nil {
		t.Fatalf("migrate auth: %v", err)
	}
	if err := appearance.AutoMigrate(gdb); err != nil {
		t.Fatalf("migrate appearance: %v", err)
	}
	if err := branding.AutoMigrate(gdb); err != nil {
		t.Fatalf("migrate branding: %v", err)
	}
	if err := ops.AutoMigrate(gdb); err != nil {
		t.Fatalf("migrate ops: %v", err)
	}
	if err := enrollment.AutoMigrate(gdb); err != nil {
		t.Fatalf("migrate enrollment: %v", err)
	}

	enforcer, err := rbac.New(gdb, "", cfg.Database.TablePrefix, cfg.RBAC.SuperRoleKey)
	if err != nil {
		t.Fatalf("rbac: %v", err)
	}
	sysSvc := system.NewService(gdb, enforcer)
	tunnelMgr := tunnel.NewManager()
	jwtMgr := jwtpkg.NewManager(cfg.JWT.Secret, cfg.JWT.Issuer, cfg.JWT.ExpireHours)
	enrollSvc := enrollment.NewService(gdb, tunnelMgr, filepath.Join(t.TempDir(), "imgs"), "AuroraOps-E2E")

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

	adminTok := login(t, engine, "admin", "super123")

	// Set reusable access password and enroll a synthetic device
	if _, err := enrollSvc.SaveAccessPassword(t.Context(), enrollment.SaveAccessPasswordInput{
		Enabled:       true,
		Password:      "TestPass123",
		ActorUserID:   1,
		ActorUsername: "admin",
	}); err != nil {
		t.Fatalf("save access password: %v", err)
	}
	devUUID := "11111111-2222-4333-8444-555555555555"
	regRes, err := enrollSvc.RegisterDevice(t.Context(), enrollment.RegisterDeviceInput{
		EnrollmentToken: "TestPass123",
		DeviceUUID:      devUUID,
		DeviceName:      "kylin-e2e-01",
		Hostname:        "kylin-e2e",
		OsName:          "Kylin V10",
		Architecture:    "arm64",
	})
	if err != nil {
		t.Fatalf("register device: %v", err)
	}

	// Connect simulated device agent WebSocket channel
	wsBase := "ws" + strings.TrimPrefix(srv.URL, "http")
	headers := http.Header{}
	headers.Set("X-Device-UUID", devUUID)
	headers.Set("Authorization", "Bearer "+regRes.DeviceCredential)
	agentWS, _, err := websocket.DefaultDialer.Dial(wsBase+"/api/v1/client/channel/ws", headers)
	if err != nil {
		t.Fatalf("dial agent ws: %v", err)
	}
	defer agentWS.Close()

	// Agent pushes profile & metrics
	profRaw, _ := json.Marshal(agentproto.HostProfile{
		Hostname:    "kylin-e2e",
		OS:          "linux",
		OSName:      "Kylin V10 SP1",
		Arch:        "arm64",
		CPUModel:    "Phytium D3000",
		CPUCores:    8,
		MemoryTotal: 16 << 30,
	})
	_ = agentWS.WriteJSON(agentproto.Frame{Type: agentproto.FrameTelemetryProfile, Payload: profRaw})

	metRaw, _ := json.Marshal(agentproto.HostMetrics{
		TS:       time.Now().UnixMilli(),
		CPU:      33.5,
		MemTotal: 16 << 30,
		MemUsed:  4 << 30,
		MemPct:   25.0,
		DiskPct:  40.0,
	})
	_ = agentWS.WriteJSON(agentproto.Frame{Type: agentproto.FrameTelemetryMetrics, Payload: metRaw})

	// Background responder for agent RPC & terminal frames
	go func() {
		for {
			var f agentproto.Frame
			if err := agentWS.ReadJSON(&f); err != nil {
				return
			}
			switch f.Type {
			case agentproto.FrameFileReq:
				payload, _ := json.Marshal(map[string]interface{}{
					"path":    "/home/md",
					"parent":  "/home",
					"entries": []map[string]interface{}{{"name": "hello.txt", "path": "/home/md/hello.txt", "isDir": false, "size": 5}},
				})
				_ = agentWS.WriteJSON(agentproto.Frame{
					Type:      agentproto.FrameFileRes,
					RequestID: f.RequestID,
					Payload:   payload,
				})
			case agentproto.FrameTermInput:
				_ = agentWS.WriteJSON(agentproto.Frame{
					Type:      agentproto.FrameTermOutput,
					SessionID: f.SessionID,
					Data:      f.Data,
				})
			}
		}
	}()

	// Wait briefly for telemetry ingestion
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		snap := tunnelMgr.Telemetry().Snapshot(regRes.DeviceID, true)
		if snap.Latest != nil && snap.Profile != nil {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}

	// 1. Verify Telemetry Snapshot + Summary HTTP APIs
	teleEnv := doJSON(t, engine, http.MethodGet, fmt.Sprintf("/admin/opsDevice/telemetry?id=%d", regRes.DeviceID), adminTok, nil)
	if teleEnv.Code != 0 {
		t.Fatalf("telemetry snapshot failed: %+v", teleEnv)
	}
	sumEnv := doJSON(t, engine, http.MethodGet, fmt.Sprintf("/admin/opsDevice/telemetry/summary?ids=%d", regRes.DeviceID), adminTok, nil)
	if sumEnv.Code != 0 {
		t.Fatalf("telemetry summary failed: %+v", sumEnv)
	}

	// 2. Verify Remote File List RPC over agent channel
	fileEnv := doJSON(t, engine, http.MethodGet, fmt.Sprintf("/admin/opsDevice/files/list?id=%d&path=/home/md", regRes.DeviceID), adminTok, nil)
	if fileEnv.Code != 0 {
		t.Fatalf("files list failed: %+v", fileEnv)
	}
	fileJSON, _ := json.Marshal(fileEnv.Data)
	if !strings.Contains(string(fileJSON), "hello.txt") {
		t.Fatalf("expected hello.txt in file list, got %s", string(fileJSON))
	}

	// 3. Verify Remote Terminal bidirectional relay over agent channel
	termCreate := doJSON(t, engine, http.MethodPost, "/admin/opsDevice/terminal/create", adminTok, map[string]interface{}{
		"deviceId": regRes.DeviceID,
		"cols":     80,
		"rows":     24,
	})
	if termCreate.Code != 0 {
		t.Fatalf("terminal create failed: %+v", termCreate)
	}
	sid := termCreate.Data.(map[string]interface{})["sessionId"].(string)
	browserWS, _, err := websocket.DefaultDialer.Dial(
		fmt.Sprintf("%s/admin/opsDevice/terminal/ws?sessionId=%s&token=%s", wsBase, sid, adminTok),
		nil,
	)
	if err != nil {
		t.Fatalf("dial terminal ws: %v", err)
	}
	defer browserWS.Close()

	// Read ready frame
	var readyMsg map[string]interface{}
	if err := browserWS.ReadJSON(&readyMsg); err != nil || readyMsg["type"] != "ready" {
		t.Fatalf("expected ready frame, got %+v err=%v", readyMsg, err)
	}
	// Send input and expect echo output from agent
	wantB64 := base64.StdEncoding.EncodeToString([]byte("uname -a\n"))
	if err := browserWS.WriteJSON(map[string]interface{}{"type": "input", "data": wantB64}); err != nil {
		t.Fatalf("write terminal input: %v", err)
	}
	_ = browserWS.SetReadDeadline(time.Now().Add(3 * time.Second))
	var outMsg map[string]interface{}
	if err := browserWS.ReadJSON(&outMsg); err != nil {
		t.Fatalf("read terminal output: %v", err)
	}
	if outMsg["type"] != "output" || outMsg["data"] != wantB64 {
		t.Fatalf("unexpected terminal output: %+v", outMsg)
	}
}
