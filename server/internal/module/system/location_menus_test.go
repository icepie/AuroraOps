package system_test

import (
	"context"
	"path/filepath"
	"testing"

	"auroraops/internal/config"
	"auroraops/internal/module/system"
	"auroraops/internal/pkg/db"
)

func TestEnsureLocationMenusAdditiveAndIdempotent(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	cfg := config.Default().Database
	cfg.DSN = filepath.Join(dir, "location_menus.sqlite")
	gdb, err := db.Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if err := system.AutoMigrate(gdb); err != nil {
		t.Fatal(err)
	}
	if created, err := system.BootstrapAdmin(ctx, gdb, "super", filepath.Join(dir, "admin.json")); err != nil || !created {
		t.Fatalf("bootstrap: created=%v err=%v", created, err)
	}

	if err := system.EnsureLocationMenus(ctx, gdb); err != nil {
		t.Fatalf("first EnsureLocationMenus: %v", err)
	}

	var opsDir system.AdminMenu
	if err := gdb.Where("path = ? AND type = ?", "/ops", 1).First(&opsDir).Error; err != nil {
		t.Fatalf("load /ops directory: %v", err)
	}
	var locMenu system.AdminMenu
	if err := gdb.Where("name = ?", "opsLocation").First(&locMenu).Error; err != nil {
		t.Fatalf("load opsLocation menu: %v", err)
	}
	if locMenu.Pid != opsDir.ID || locMenu.Path != "location" || locMenu.Status != system.StatusEnabled {
		t.Fatalf("unexpected opsLocation menu: %+v", locMenu)
	}
	wantPerms := "GET:/opsLocation/list,GET:/opsLocation/view,GET:/opsLocation/option"
	if locMenu.Permissions != wantPerms {
		t.Fatalf("opsLocation permissions = %q, want %q", locMenu.Permissions, wantPerms)
	}

	// Simulate an operator customizing title and disabling the menu; restart must preserve both.
	if err := gdb.Model(&locMenu).Updates(map[string]any{"title": "机房位置", "status": system.StatusDisabled}).Error; err != nil {
		t.Fatal(err)
	}
	if err := system.EnsureLocationMenus(ctx, gdb); err != nil {
		t.Fatalf("second EnsureLocationMenus: %v", err)
	}

	var count int64
	if err := gdb.Model(&system.AdminMenu{}).Where("name = ?", "opsLocation").Count(&count).Error; err != nil || count != 1 {
		t.Fatalf("expected single opsLocation menu, got count=%d err=%v", count, err)
	}
	var reloaded system.AdminMenu
	if err := gdb.First(&reloaded, locMenu.ID).Error; err != nil {
		t.Fatal(err)
	}
	if reloaded.Title != "机房位置" || reloaded.Status != system.StatusDisabled {
		t.Fatalf("EnsureLocationMenus overwrote operator changes: %+v", reloaded)
	}
}
