package router_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"auroraops/internal/config"
	"auroraops/internal/module/auth"
	"auroraops/internal/module/enrollment"
	"auroraops/internal/module/ops"
	"auroraops/internal/module/system"
	"auroraops/internal/pkg/db"
	jwtpkg "auroraops/internal/pkg/jwt"
	"auroraops/internal/pkg/password"
	"auroraops/internal/pkg/rbac"
	"auroraops/internal/router"
	"gorm.io/gorm"
)

func TestDiagnosticsReadRequiresIndependentGrantAndCurrentDeviceScope(t *testing.T) {
	ctx := context.Background()
	cfg := config.Default()
	cfg.Server.Mode = "test"
	cfg.Server.StaticAdminDir = ""
	cfg.Database.Driver = "sqlite"
	cfg.Database.DSN = "file:diagnostics_read_scope?mode=memory&cache=shared"
	cfg.RBAC.ModelPath = ""
	g, err := db.Open(cfg.Database)
	if err != nil {
		t.Fatal(err)
	}
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	for _, m := range []func(*gorm.DB) error{system.AutoMigrate, auth.AutoMigrateSessions, ops.AutoMigrate, enrollment.AutoMigrate} {
		check(m(g))
	}
	check(system.EnsureDeviceAndEnrollmentMenus(ctx, g))
	var parent, button, deviceMenu system.AdminMenu
	for name, out := range map[string]*system.AdminMenu{"settings_enrollment": &parent, "settings_enrollment_diagnostics": &button} {
		check(g.Where("name = ?", name).First(out).Error)
	}
	if button.Type != 3 || button.Pid != parent.ID || button.Permissions != "GET:/enrollment/diagnostics" {
		t.Fatal("missing dedicated diagnostics grant")
	}
	deviceMenu = system.AdminMenu{Name: "qa_device_permission", Title: "Q/A device read", Type: 3, Permissions: "GET:/opsDevice/list", Status: system.StatusEnabled}
	check(g.Create(&deviceMenu).Error)
	// Simulate an existing install with the old general enrollment permission and
	// an ordinary role already granted that menu. Seeding must not copy the grant.
	check(g.Model(&parent).Update("permissions", parent.Permissions+",GET:/enrollment/diagnostics").Error)
	super := system.AdminRole{Name: "root QA", Key: "super", Status: system.StatusEnabled}
	reader := system.AdminRole{Name: "reader QA", Key: "diag_reader", Status: system.StatusEnabled}
	check(g.Create(&super).Error)
	check(g.Create(&reader).Error)
	check(g.Create(&system.AdminRoleMenu{RoleID: reader.ID, MenuID: parent.ID}).Error)
	check(g.Create(&system.AdminRoleMenu{RoleID: reader.ID, MenuID: deviceMenu.ID}).Error)
	check(system.EnsureDeviceAndEnrollmentMenus(ctx, g))
	check(system.EnsureDeviceAndEnrollmentMenus(ctx, g))
	var n int64
	check(g.Model(&system.AdminRoleMenu{}).Where("role_id = ? AND menu_id = ?", reader.ID, button.ID).Count(&n).Error)
	if n != 0 {
		t.Fatal("diagnostics menu was automatically granted")
	}

	dept := func(name string, parent int64, status int) int64 {
		d := system.AdminDept{Name: name, Pid: parent, Status: status}
		check(g.Create(&d).Error)
		return d.ID
	}
	own := dept("QA own", 0, system.StatusEnabled)
	child := dept("QA child", own, system.StatusEnabled)
	other := dept("QA unrelated", 0, system.StatusEnabled)
	disabled := dept("QA disabled", own, system.StatusDisabled)
	addMember := func(name string, roleID, department int64) {
		hash, err := password.Hash("QADiagnosticFixture-v1")
		check(err)
		check(g.Create(&system.AdminMember{Username: name, RealName: name, RoleID: roleID, DeptID: department, Status: system.StatusEnabled, PasswordHash: hash}).Error)
	}
	addMember("qa_diag_admin", super.ID, 0)
	addMember("qa_diag_reader", reader.ID, own)
	now := time.Now().UTC()
	logDevice := func(dept int64, category, level string) uint64 {
		row := ops.OpsDevice{DepartmentID: dept, Name: "Q/A only", Status: 1}
		check(g.Create(&row).Error)
		check(g.Create(&enrollment.DiagnosticLogRecord{
			DeviceID: row.ID, DeviceUUID: "synthetic-private-device-uuid", EventID: "synthetic-private-event-id",
			Category: category, Level: level, Message: "synthetic-private-free-text", MetadataJSON: `{"nested":"synthetic-private-metadata"}`,
			OccurredAt: now, ReceivedAt: now,
		}).Error)
		return row.ID
	}
	local := logDevice(own, "connect", "info")
	descendant := logDevice(child, "synthetic-private-category", "warn")
	outside := logDevice(other, "inventory", "error")
	unassigned := logDevice(0, "auth", "info")
	inactive := logDevice(disabled, "profile", "info")
	deleted := logDevice(own, "profile", "info")
	check(g.Delete(&ops.OpsDevice{}, deleted).Error)

	enf, err := rbac.New(g, "", cfg.Database.TablePrefix, cfg.RBAC.SuperRoleKey)
	check(err)
	svc := system.NewService(g, enf)
	check(svc.SyncAllRolesCasbin(ctx))
	jwt := jwtpkg.NewManager(cfg.JWT.Secret, cfg.JWT.Issuer, cfg.JWT.ExpireHours)
	h := router.New(router.Dependencies{Config: cfg, JWT: jwt, Enforcer: enf,
		AuthH: auth.NewHandler(svc, jwt, auth.NewSessionStore(g)), SysH: system.NewHandler(svc),
		EnrollH: enrollment.NewHandler(enrollment.NewService(g, nil, t.TempDir(), "QA")),
	})
	admin := login(t, h, "qa_diag_admin", "QADiagnosticFixture-v1")
	token := login(t, h, "qa_diag_reader", "QADiagnosticFixture-v1")
	const path = "/admin/enrollment/diagnostics"
	get := func(tok, filter string, want int) map[uint64]string {
		t.Helper()
		e := doJSON(t, h, http.MethodGet, path+filter, tok, nil)
		if e.Code != want {
			t.Fatalf("%s got %d %q, want %d", filter, e.Code, e.Message, want)
		}
		if want != 0 {
			return nil
		}
		raw, err := json.Marshal(e.Data)
		check(err)
		for _, field := range []string{"synthetic-private", "message", "metadataJson", "deviceUuid", "eventId"} {
			if strings.Contains(string(raw), field) {
				t.Fatalf("private material present: %s", field)
			}
		}
		got := map[uint64]string{}
		for _, r := range e.Data.(map[string]any)["list"].([]any) {
			d := r.(map[string]any)
			if len(d) != 6 || d["occurredAt"] == nil || d["receivedAt"] == nil {
				t.Fatalf("unexpected projection %v", d)
			}
			got[uint64(d["deviceId"].(float64))] = d["category"].(string)
		}
		return got
	}
	grant := func(ids ...int64) {
		t.Helper()
		e := doJSON(t, h, http.MethodPost, "/admin/role/updatePermissions", admin, map[string]any{"id": reader.ID, "menuIds": ids})
		if e.Code != 0 {
			t.Fatalf("grant: %+v", e)
		}
	}

	get("", "", 401)
	get(token, "", 403) // old bundled enrollment grant did not migrate to the reader
	if e := doJSON(t, h, http.MethodGet, "/admin/enrollment/fields", token, nil); e.Code != 0 {
		t.Fatal("unrelated enrollment read changed")
	}
	check(enf.ReplaceRolePolicies(reader.Key, []string{"GET:/enrollment/diagnostics", "GET:/opsDevice/list"}))
	get(token, "", 403) // stale cached/bundled route permissions are not an explicit live read grant
	grant(button.ID)
	get(token, "", 403) // explicit diagnostics read is not a device list permission
	grant(button.ID, deviceMenu.ID)
	if e := doJSON(t, h, http.MethodGet, "/admin/enrollment/fields", token, nil); e.Code != 403 {
		t.Fatal("read-only diagnostic grant unexpectedly grants enrollment")
	}
	if got := get(token, "", 0); len(got) != 2 || got[local] != "connect" || got[descendant] != "other" {
		t.Fatalf("wrong unfiltered department scope: %v", got)
	}
	for _, id := range []uint64{outside, unassigned, inactive, deleted, unknownDiagnosticID} {
		if got := get(token, fmt.Sprintf("?deviceId=%d", id), 0); len(got) != 0 {
			t.Fatal("cross-department or non-visible explicit ID returned rows")
		}
	}
	if got := get(token, fmt.Sprintf("?deviceId=%d&level=INFO", local), 0); len(got) != 1 || got[local] != "connect" {
		t.Fatalf("in-scope filter failed: %v", got)
	}
	if got := get(token, "?level=warn", 0); len(got) != 1 || got[descendant] != "other" {
		t.Fatalf("level-only leaked: %v", got)
	}
	for _, filter := range []string{"?deviceId=", "?deviceId=0", "?deviceId=bad", "?deviceId=1&deviceId=2", "?deviceId=%FF", "?level=raw"} {
		get(token, filter, 400)
	}
	if got := get(admin, "", 0); len(got) != 6 {
		t.Fatalf("super role projection: %v", got)
	}

	// Refresh the department on each request, rather than trusting its old JWT.
	check(g.Model(&system.AdminMember{}).Where("username = ?", "qa_diag_reader").Update("dept_id", other).Error)
	if got := get(token, "", 0); len(got) != 1 || got[outside] != "inventory" {
		t.Fatalf("stale department in token still authorized: %v", got)
	}
	check(g.Model(&system.AdminMember{}).Where("username = ?", "qa_diag_reader").Update("dept_id", 0).Error)
	if got := get(token, "", 0); len(got) != 0 {
		t.Fatal("unassigned reader wildcarded")
	}
	grant(deviceMenu.ID)
	get(token, "", 403)
	grant(deviceMenu.ID, button.ID)
	check(g.Model(&reader).Update("status", system.StatusDisabled).Error)
	get(token, "", 401)

	bulk := make([]enrollment.DiagnosticLogRecord, 205)
	for i := range bulk {
		bulk[i] = enrollment.DiagnosticLogRecord{
			DeviceID: local, DeviceUUID: "synthetic-private-device-uuid", EventID: fmt.Sprintf("qa-bulk-%d", i),
			Category: "profile", Level: "warn", Message: "synthetic-private-free-text", MetadataJSON: "{}",
			OccurredAt: now, ReceivedAt: now,
		}
	}
	check(g.CreateInBatches(bulk, 50).Error)
	bounded := doJSON(t, h, http.MethodGet, path+"?level=warn", admin, nil)
	if bounded.Code != 0 || len(bounded.Data.(map[string]any)["list"].([]any)) != 200 {
		t.Fatal("diagnostics result did not retain the 200-row bound")
	}
}

const unknownDiagnosticID = 990099
