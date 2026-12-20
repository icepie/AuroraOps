package system

import (
	"context"
	"encoding/json"
	"path/filepath"
	"testing"

	"auroraops/internal/config"
	"auroraops/internal/pkg/db"
	"auroraops/internal/pkg/rbac"
)

func TestManagedBuiltinsKeepIdentityAndManagementEntry(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	cfg := config.Default().Database
	cfg.DSN = filepath.Join(dir, "managed.sqlite")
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
	e, err := rbac.New(gdb, "", cfg.TablePrefix, "super")
	if err != nil {
		t.Fatal(err)
	}
	svc := NewService(gdb, e)
	menus, err := menuRows(gdb)
	if err != nil {
		t.Fatal(err)
	}
	byName := map[string]AdminMenu{}
	for _, m := range menus {
		byName[m.Name] = m
	}
	dev, management, folder := byName["opsDevice"], byName["permission_menu"], byName["Permission"]
	if !dev.Builtin || dev.Protected || !management.Builtin || !management.Protected || !folder.Protected {
		t.Fatalf("unexpected built-in/protected flags")
	}
	update := func(m AdminMenu, fields map[string]any, wantErr bool) {
		t.Helper()
		fields["id"] = m.ID
		body, _ := json.Marshal(fields)
		var raw map[string]json.RawMessage
		_ = json.Unmarshal(body, &raw)
		got, err := svc.saveMenu(ctx, raw)
		if (err != nil) != wantErr {
			t.Fatalf("edit %s: %+v, %v; wantErr=%v", m.Name, got, err, wantErr)
		}
	}
	update(dev, map[string]any{"title": "设备资产", "sort": 90, "status": 2}, true)
	update(dev, map[string]any{"name": "swapped"}, true)
	update(dev, map[string]any{"path": "other"}, true)
	for _, m := range []AdminMenu{management, folder} {
		update(m, map[string]any{"status": 2}, true)
		update(m, map[string]any{"hidden": 1}, true)
		if err := svc.deleteMenu(ctx, m.ID); err == nil {
			t.Fatalf("deleted protected %s", m.Name)
		}
	}
	if err := svc.deleteMenu(ctx, dev.ID); err == nil {
		t.Fatalf("deleted built-in %s", dev.Name)
	}
	var loaded AdminMenu
	if err := gdb.First(&loaded, dev.ID).Error; err != nil {
		t.Fatal(err)
	}
	if loaded.Status != dev.Status || loaded.Name != dev.Name || loaded.Path != dev.Path || loaded.Permissions != dev.Permissions || loaded.Title != dev.Title {
		t.Fatalf("built-in settings damaged: %+v", loaded)
	}
}
