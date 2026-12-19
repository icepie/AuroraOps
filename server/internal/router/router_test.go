package router_test

import (
	"bytes"
	"crypto/md5"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"auroraops/internal/config"
	"auroraops/internal/module/appearance"
	"auroraops/internal/module/auth"
	"auroraops/internal/module/branding"
	"auroraops/internal/module/monitor"
	"auroraops/internal/module/ops"
	"auroraops/internal/module/system"
	"auroraops/internal/module/tunnel"
	"auroraops/internal/pkg/db"
	jwtpkg "auroraops/internal/pkg/jwt"
	"auroraops/internal/pkg/password"
	"auroraops/internal/pkg/rbac"
	"auroraops/internal/pkg/response"
	"auroraops/internal/router"
	"gorm.io/gorm"
)

func setupTestServer(t *testing.T, dbName string) (http.Handler, *system.Service) {
	t.Helper()
	handler, service, _ := setupTestServerWithDB(t, dbName)
	return handler, service
}

func setupTestServerWithDB(t *testing.T, dbName string) (http.Handler, *system.Service, *gorm.DB) {
	t.Helper()
	cfg := config.Default()
	cfg.Server.Mode = "test"
	cfg.Server.StaticAdminDir = ""
	cfg.Database.Driver = "sqlite"
	cfg.Database.DSN = fmt.Sprintf("file:%s?mode=memory&cache=shared", dbName)
	cfg.RBAC.ModelPath = ""

	gdb, err := db.Open(cfg.Database)
	if err != nil {
		t.Fatalf("open sqlite db: %v", err)
	}
	if err := system.AutoMigrate(gdb); err != nil {
		t.Fatalf("system automigrate: %v", err)
	}
	if err := appearance.AutoMigrate(gdb); err != nil {
		t.Fatalf("login appearance automigrate: %v", err)
	}
	if err := branding.AutoMigrate(gdb); err != nil {
		t.Fatalf("branding automigrate: %v", err)
	}
	if err := auth.AutoMigrateSessions(gdb); err != nil {
		t.Fatalf("auth automigrate: %v", err)
	}
	if err := ops.AutoMigrate(gdb); err != nil {
		t.Fatalf("ops automigrate: %v", err)
	}

	enforcer, err := rbac.New(gdb, cfg.RBAC.ModelPath, cfg.Database.TablePrefix, cfg.RBAC.SuperRoleKey)
	if err != nil {
		t.Fatalf("init rbac: %v", err)
	}

	sysSvc := system.NewService(gdb, enforcer)
	tunnelMgr := tunnel.NewManager()
	jwtMgr := jwtpkg.NewManager(cfg.JWT.Secret, cfg.JWT.Issuer, cfg.JWT.ExpireHours)

	superRole := system.AdminRole{Name: "超级管理员", Key: "super", Status: system.StatusEnabled}
	opsRole := system.AdminRole{Name: "运维工程师", Key: "ops", Status: system.StatusEnabled}
	if err := gdb.Create(&superRole).Error; err != nil {
		t.Fatalf("seed super role: %v", err)
	}
	if err := gdb.Create(&opsRole).Error; err != nil {
		t.Fatalf("seed ops role: %v", err)
	}

	memberMenu := system.AdminMenu{
		Title:       "用户管理",
		Name:        "Member",
		Path:        "/org/user",
		Type:        2,
		Permissions: "GET:/member/list,GET:/dept/option",
		Status:      system.StatusEnabled,
	}
	roleMenu := system.AdminMenu{
		Title:       "角色管理",
		Name:        "Role",
		Path:        "/permission/role",
		Type:        2,
		Permissions: "/role/list,/role/edit",
		Status:      system.StatusEnabled,
	}
	if err := gdb.Create(&memberMenu).Error; err != nil {
		t.Fatalf("seed member menu: %v", err)
	}
	if err := gdb.Create(&roleMenu).Error; err != nil {
		t.Fatalf("seed role menu: %v", err)
	}

	superHash, _ := password.Hash("super123")
	if err := gdb.Create(&system.AdminMember{
		Username:     "admin",
		RealName:     "Super Admin",
		RoleID:       superRole.ID,
		PasswordHash: superHash,
		Status:       system.StatusEnabled,
	}).Error; err != nil {
		t.Fatalf("seed admin user: %v", err)
	}

	salt := "ab12cd"
	sum := md5.Sum([]byte("ops123" + salt))
	if err := gdb.Create(&system.AdminMember{
		Username:     "opsuser",
		RealName:     "Ops Engineer",
		RoleID:       opsRole.ID,
		PasswordHash: hex.EncodeToString(sum[:]),
		Salt:         salt,
		Status:       system.StatusEnabled,
	}).Error; err != nil {
		t.Fatalf("seed ops user: %v", err)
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
		Tunnel:      tunnelMgr,
	})

	return engine, sysSvc, gdb
}

func doJSON(t *testing.T, handler http.Handler, method, path, token string, body interface{}) response.Envelope {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatalf("encode body: %v", err)
		}
	}
	req := httptest.NewRequest(method, path, &buf)
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	var env response.Envelope
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
		t.Fatalf("decode response (%s %s): %v, raw=%s", method, path, err, rec.Body.String())
	}
	return env
}

func login(t *testing.T, handler http.Handler, username, pwd string) string {
	t.Helper()
	env := doJSON(t, handler, http.MethodPost, "/admin/site/accountLogin", "", map[string]string{
		"username": username,
		"password": pwd,
	})
	if env.Code != response.CodeOK {
		t.Fatalf("login %s failed: code=%d msg=%s", username, env.Code, env.Message)
	}
	data := env.Data.(map[string]interface{})
	return data["token"].(string)
}

func TestAuthAndCasbinRBACFlow(t *testing.T) {
	handler, _ := setupTestServer(t, "rbac_flow")

	unauth := doJSON(t, handler, http.MethodGet, "/admin/member/list", "", nil)
	if unauth.Code != response.CodeUnauthorized {
		t.Fatalf("expected 401 for unauthenticated request, got %d", unauth.Code)
	}

	superToken := login(t, handler, "admin", "super123")
	superMemberList := doJSON(t, handler, http.MethodGet, "/admin/member/list", superToken, nil)
	if superMemberList.Code != response.CodeOK {
		t.Fatalf("expected super admin to access /member/list, got %d (%s)", superMemberList.Code, superMemberList.Message)
	}

	opsToken := login(t, handler, "opsuser", "ops123")

	if env := doJSON(t, handler, http.MethodGet, "/admin/member/info", opsToken, nil); env.Code != response.CodeOK {
		t.Fatalf("expected ops user to access /member/info, got %d", env.Code)
	}
	if env := doJSON(t, handler, http.MethodGet, "/admin/role/dynamic", opsToken, nil); env.Code != response.CodeOK {
		t.Fatalf("expected ops user to access /role/dynamic, got %d", env.Code)
	}
	if env := doJSON(t, handler, http.MethodGet, "/admin/member/list", opsToken, nil); env.Code != response.CodeForbidden {
		t.Fatalf("expected 403 before grant, got %d (%s)", env.Code, env.Message)
	}

	grant := doJSON(t, handler, http.MethodPost, "/admin/role/updatePermissions", superToken, map[string]interface{}{
		"id":      2,
		"menuIds": []int64{1},
	})
	if grant.Code != response.CodeOK {
		t.Fatalf("expected role permission grant to succeed, got %d (%s)", grant.Code, grant.Message)
	}

	if env := doJSON(t, handler, http.MethodGet, "/admin/member/list", opsToken, nil); env.Code != response.CodeOK {
		t.Fatalf("expected 0 after grant for GET /member/list, got %d (%s)", env.Code, env.Message)
	}
	if env := doJSON(t, handler, http.MethodPost, "/admin/member/edit", opsToken, map[string]interface{}{
		"username": "x",
		"roleId":   2,
	}); env.Code != response.CodeForbidden {
		t.Fatalf("expected 403 for ungranted POST /member/edit, got %d", env.Code)
	}
}

func TestOpsCRUDHardwareAndSessions(t *testing.T) {
	handler, _ := setupTestServer(t, "ops_crud")
	token := login(t, handler, "admin", "super123")

	// 1. Create device group
	grp := doJSON(t, handler, http.MethodPost, "/admin/opsDeviceGroup/edit", token, map[string]interface{}{
		"name": "生产机房",
		"sort": 10,
	})
	if grp.Code != response.CodeOK {
		t.Fatalf("create group failed: %d %s", grp.Code, grp.Message)
	}
	groupID := uint64(grp.Data.(map[string]interface{})["id"].(float64))

	// 2. Create device
	dev := doJSON(t, handler, http.MethodPost, "/admin/opsDevice/edit", token, map[string]interface{}{
		"groupId":      groupID,
		"name":         "node-01",
		"hostname":     "node-01.prod",
		"ip":           "10.0.0.10",
		"macAddress":   "AA:BB:CC:DD:EE:FF",
		"osName":       "Ubuntu 24.04",
		"architecture": "amd64",
	})
	if dev.Code != response.CodeOK {
		t.Fatalf("create device failed: %d %s", dev.Code, dev.Message)
	}
	deviceID := uint64(dev.Data.(map[string]interface{})["id"].(float64))

	// 3. Create CPU + Disk assets
	for _, a := range []map[string]interface{}{
		{"deviceId": deviceID, "assetType": "cpu", "assetName": "CPU 0", "model": "AMD EPYC 9654"},
		{"deviceId": deviceID, "assetType": "disk", "assetName": "NVMe 0", "model": "Samsung 990 Pro 2TB"},
	} {
		res := doJSON(t, handler, http.MethodPost, "/admin/opsAsset/edit", token, a)
		if res.Code != response.CodeOK {
			t.Fatalf("create asset failed: %d %s", res.Code, res.Message)
		}
	}

	// 4. Hardware overview aggregates CPU & Disk
	hw := doJSON(t, handler, http.MethodGet, "/admin/opsHardware/overview", token, nil)
	if hw.Code != response.CodeOK {
		t.Fatalf("hardware overview failed: %d %s", hw.Code, hw.Message)
	}
	list := hw.Data.(map[string]interface{})["list"].([]interface{})
	if len(list) != 1 {
		t.Fatalf("expected 1 hardware overview row, got %d", len(list))
	}
	row := list[0].(map[string]interface{})
	if row["cpu"] != "AMD EPYC 9654" || row["disk"] != "Samsung 990 Pro 2TB" {
		t.Fatalf("unexpected hardware summary: cpu=%v disk=%v", row["cpu"], row["disk"])
	}

	// 5. Create terminal & desktop sessions
	term := doJSON(t, handler, http.MethodPost, "/admin/opsDevice/terminal/create", token, map[string]interface{}{
		"deviceId": deviceID,
	})
	if term.Code != response.CodeOK || term.Data.(map[string]interface{})["sessionId"] == "" {
		t.Fatalf("terminal create failed: %+v", term)
	}
	desk := doJSON(t, handler, http.MethodPost, "/admin/opsDevice/desktop/create", token, map[string]interface{}{
		"deviceId": deviceID,
	})
	if desk.Code != response.CodeOK || desk.Data.(map[string]interface{})["sessionId"] == "" {
		t.Fatalf("desktop create failed: %+v", desk)
	}
}

func TestWakeOnLANPacket(t *testing.T) {
	mac, err := ops.ParseWakeMAC("aa-bb-cc-dd-ee-ff")
	if err != nil {
		t.Fatalf("ParseWakeMAC failed: %v", err)
	}
	pkt, err := ops.BuildMagicPacket(mac)
	if err != nil {
		t.Fatalf("BuildMagicPacket failed: %v", err)
	}
	if len(pkt) != 102 {
		t.Fatalf("expected 102-byte magic packet, got %d", len(pkt))
	}
	for i := 0; i < 6; i++ {
		if pkt[i] != 0xFF {
			t.Fatalf("expected 0xFF header at byte %d, got 0x%x", i, pkt[i])
		}
	}
}
