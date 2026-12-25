package system

import (
	"context"
	"path/filepath"
	"strings"
	"testing"

	"auroraops/internal/config"
	"auroraops/internal/pkg/db"
)

func TestEnsureDeviceControlMenusVisibleAndIdempotent(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	cfg := config.Default().Database
	cfg.DSN = filepath.Join(dir, "control_menus.sqlite")
	gdb, err := db.Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if err := AutoMigrate(gdb); err != nil {
		t.Fatal(err)
	}
	if _, err := BootstrapAdmin(ctx, gdb, "super", filepath.Join(dir, "admin.json")); err != nil {
		t.Fatal(err)
	}

	// Simulate an older installation where opsDeviceFiles was hidden.
	if err := gdb.Model(&AdminMenu{}).Where("name = ?", "opsDeviceFiles").Update("hidden", 1).Error; err != nil {
		t.Fatal(err)
	}
	if err := EnsureDeviceAndEnrollmentMenus(ctx, gdb); err != nil {
		t.Fatal(err)
	}
	// Simulate an upgraded installation with an existing customized wallpaper menu.
	const oldPermissions = "POST:/opsDevice/batchWallpaper,GET:/custom/list"
	if err := gdb.Model(&AdminMenu{}).Where("name = ?", "opsWallpaper").Update("permissions", oldPermissions).Error; err != nil {
		t.Fatal(err)
	}
	// Run twice to assert the update preserves custom permissions and is idempotent.
	if err := EnsureDeviceAndEnrollmentMenus(ctx, gdb); err != nil {
		t.Fatal(err)
	}
	if err := EnsureDeviceAndEnrollmentMenus(ctx, gdb); err != nil {
		t.Fatal(err)
	}

	menus, err := menuRows(gdb)
	if err != nil {
		t.Fatal(err)
	}
	byName := map[string]AdminMenu{}
	for _, m := range menus {
		byName[m.Name] = m
	}

	for _, name := range []string{"opsDeviceDesktop", "opsDeviceTerminal", "opsDeviceFiles", "opsSchedule", "opsWallpaper", "opsControlSettings"} {
		m, ok := byName[name]
		if !ok {
			t.Fatalf("missing device control menu %s", name)
		}
		if m.Hidden != 0 {
			t.Fatalf("expected %s to be visible (hidden=0), got %d", name, m.Hidden)
		}
		if !m.Builtin {
			t.Fatalf("expected %s to be marked builtin", name)
		}
	}
	permissions := byName["opsWallpaper"].Permissions
	if !strings.Contains(permissions, oldPermissions) || strings.Count(permissions, "GET:/opsDevice/batchWallpaper/*") != 1 {
		t.Fatalf("unexpected wallpaper permissions after upgrade: %s", permissions)
	}
	if legacy, ok := byName["opsDeviceBatch"]; ok && legacy.Hidden != 1 {
		t.Fatalf("expected legacy opsDeviceBatch to be hidden, got %d", legacy.Hidden)
	}
}
