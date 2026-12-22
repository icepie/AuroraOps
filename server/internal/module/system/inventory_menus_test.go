package system_test

import (
	"context"
	"path/filepath"
	"testing"

	"auroraops/internal/config"
	"auroraops/internal/module/system"
	"auroraops/internal/pkg/db"
	"auroraops/internal/pkg/rbac"
	"gorm.io/gorm"
)

func TestEnsureInventoryMenusLeastPrivilegeAndIdempotent(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	cfg := config.Default().Database
	cfg.DSN = filepath.Join(dir, "inv_menus.sqlite")
	gdb, err := db.Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if err := system.AutoMigrate(gdb); err != nil {
		t.Fatal(err)
	}
	if _, err := system.BootstrapAdmin(ctx, gdb, "super", filepath.Join(dir, "admin.json")); err != nil {
		t.Fatal(err)
	}
	// Run all additive menu initializers together (matches main.go startup order).
	for _, fn := range []func(context.Context, *gorm.DB) error{
		system.EnsureMonitorMenus,
		system.EnsureLocationMenus,
		system.EnsureDeviceAndEnrollmentMenus,
		system.EnsureInventoryMenus,
		system.EnsureInventoryMenus, // idempotency check
	} {
		if err := fn(ctx, gdb); err != nil {
			t.Fatalf("ensure menus: %v", err)
		}
	}

	e, err := rbac.New(gdb, "../../../configs/casbin.conf", cfg.TablePrefix, "super")
	if err != nil {
		t.Fatal(err)
	}
	svc := system.NewService(gdb, e)

	var hwMenu, snapBtn, changesBtn system.AdminMenu
	if err := gdb.Where("name = ?", "opsHardware").First(&hwMenu).Error; err != nil {
		t.Fatalf("load opsHardware: %v", err)
	}
	if hwMenu.Hidden != 1 {
		t.Fatalf("expected legacy opsHardware hidden=1 after migrating to assetManage, got hidden=%d", hwMenu.Hidden)
	}
	for _, wantName := range []string{"assetManage", "assetOverview", "assetLedger", "assetPeripherals", "assetChanges", "assetEnroll", "assetCollect", "assetChangesAck"} {
		var m system.AdminMenu
		if err := gdb.Where("name = ?", wantName).First(&m).Error; err != nil {
			t.Fatalf("expected seeded asset menu %s: %v", wantName, err)
		}
		if m.Hidden != 0 {
			t.Fatalf("expected asset menu %s visible, got hidden=%d", wantName, m.Hidden)
		}
	}
	if err := gdb.Where("name = ?", "opsInventorySnapshot").First(&snapBtn).Error; err != nil {
		t.Fatalf("load opsInventorySnapshot: %v", err)
	}
	if err := gdb.Where("name = ?", "opsInventoryChanges").First(&changesBtn).Error; err != nil {
		t.Fatalf("load opsInventoryChanges: %v", err)
	}
	if snapBtn.Pid != hwMenu.ID || snapBtn.Type != 3 || snapBtn.Permissions != "GET:/opsAsset/deviceInventory" {
		t.Fatalf("unexpected opsInventorySnapshot: %+v", snapBtn)
	}
	if changesBtn.Pid != hwMenu.ID || changesBtn.Type != 3 || changesBtn.Permissions != "GET:/opsAsset/changes" {
		t.Fatalf("unexpected opsInventoryChanges: %+v", changesBtn)
	}

	// Verify no duplicate rows were created by second call.
	var snapCount, changesCount int64
	gdb.Model(&system.AdminMenu{}).Where("name = ?", "opsInventorySnapshot").Count(&snapCount)
	gdb.Model(&system.AdminMenu{}).Where("name = ?", "opsInventoryChanges").Count(&changesCount)
	if snapCount != 1 || changesCount != 1 {
		t.Fatalf("expected single entries, got snap=%d changes=%d", snapCount, changesCount)
	}

	// Verify least-privilege Casbin enforcement across split roles.
	hwOnly := system.AdminRole{Name: "HWOnly", Key: "hw_only", Status: system.StatusEnabled}
	snapOnly := system.AdminRole{Name: "SnapOnly", Key: "snap_only", Status: system.StatusEnabled}
	changesOnly := system.AdminRole{Name: "ChangesOnly", Key: "changes_only", Status: system.StatusEnabled}
	gdb.Create(&hwOnly)
	gdb.Create(&snapOnly)
	gdb.Create(&changesOnly)

	if err := svc.UpdateRolePermissions(ctx, hwOnly.ID, []int64{hwMenu.ID}); err != nil {
		t.Fatal(err)
	}
	if err := svc.UpdateRolePermissions(ctx, snapOnly.ID, []int64{hwMenu.ID, snapBtn.ID}); err != nil {
		t.Fatal(err)
	}
	if err := svc.UpdateRolePermissions(ctx, changesOnly.ID, []int64{hwMenu.ID, changesBtn.ID}); err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		role, method, path string
		want               bool
	}{
		{"hw_only", "GET", "/opsHardware/overview", true},
		{"hw_only", "GET", "/opsAsset/deviceInventory", false},
		{"hw_only", "GET", "/opsAsset/changes", false},
		{"hw_only", "POST", "/opsAsset/edit", false},

		{"snap_only", "GET", "/opsHardware/overview", true},
		{"snap_only", "GET", "/opsAsset/deviceInventory", true},
		{"snap_only", "POST", "/opsAsset/deviceInventory", false},
		{"snap_only", "GET", "/opsAsset/changes", false},
		{"snap_only", "POST", "/opsAsset/edit", false},

		{"changes_only", "GET", "/opsHardware/overview", true},
		{"changes_only", "GET", "/opsAsset/changes", true},
		{"changes_only", "POST", "/opsAsset/changes", false},
		{"changes_only", "GET", "/opsAsset/deviceInventory", false},
		{"changes_only", "POST", "/opsAsset/edit", false},
	}
	for _, tc := range cases {
		got, err := e.Enforce(tc.role, tc.path, tc.method)
		if err != nil || got != tc.want {
			t.Errorf("role=%s %s %s: got %v (%v), want %v", tc.role, tc.method, tc.path, got, err, tc.want)
		}
	}
}
