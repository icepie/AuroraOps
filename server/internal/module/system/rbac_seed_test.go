package system_test

import (
	"context"
	"path/filepath"
	"reflect"
	"testing"

	"auroraops/internal/config"
	"auroraops/internal/module/system"
	"auroraops/internal/pkg/db"
	"auroraops/internal/pkg/rbac"
)

func TestFreshMenuReadGrantHasNoInheritedOrWriteAccess(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	cfg := config.Default().Database
	cfg.DSN = filepath.Join(dir, "role.sqlite")
	gdb, err := db.Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if err := system.AutoMigrate(gdb); err != nil {
		t.Fatal(err)
	}
	if created, err := system.BootstrapAdmin(ctx, gdb, "super", filepath.Join(dir, "admin.json")); err != nil || !created {
		t.Fatalf("bootstrap: %v %v", created, err)
	}
	e, err := rbac.New(gdb, "../../../configs/casbin.conf", cfg.TablePrefix, "super")
	if err != nil {
		t.Fatal(err)
	}
	svc := system.NewService(gdb, e)
	var child system.AdminMenu
	if err := gdb.Where("name = ?", "opsDevice").First(&child).Error; err != nil {
		t.Fatal(err)
	}

	// Real legacy directories can hold their own permission and a redirect.
	// Navigation ancestors must not confer either to a child-only role.
	if err := gdb.Model(&system.AdminMenu{}).Where("id = ?", child.Pid).Update("permissions", "GET:/member/list").Error; err != nil {
		t.Fatal(err)
	}
	role := system.AdminRole{Name: "Device reader", Key: "device-reader", Status: system.StatusEnabled}
	if err := gdb.Create(&role).Error; err != nil {
		t.Fatal(err)
	}
	if err := svc.UpdateRolePermissions(ctx, role.ID, []int64{child.ID}); err != nil {
		t.Fatal(err)
	}

	perms, err := svc.RolePermissions(ctx, role.ID, role.Key)
	want := []string{"GET:/opsDevice/list", "GET:/opsDevice/view", "GET:/opsDeviceGroup/option"}
	if err != nil || !reflect.DeepEqual(perms, want) {
		t.Fatalf("permissions got %v (%v); want %v", perms, err, want)
	}
	routes, err := svc.DynamicRoutes(ctx, role.ID, role.Key)
	if err != nil || len(routes) != 1 {
		t.Fatalf("routes = %v (%v)", routes, err)
	}
	parent := routes[0]
	if parent.Path != "/ops" || parent.Redirect != "" || len(parent.Meta.Permissions) != 0 ||
		len(parent.Children) != 1 || parent.Children[0].Path != "device" {
		t.Fatalf("only navigation parent and assigned child should render: %+v", parent)
	}

	for _, test := range []struct {
		method, path string
		allow        bool
	}{
		{"GET", "/opsDevice/list", true}, {"GET", "/opsDevice/view", true}, {"GET", "/opsDeviceGroup/option", true},
		{"POST", "/opsDevice/list", false}, {"GET", "/opsDevice/list/extra", false},
		{"POST", "/opsDevice/edit", false}, {"GET", "/opsHardware/overview", false},
		{"GET", "/member/list", false}, {"GET", "/menu/list", false},
	} {
		if got, err := e.Enforce(role.Key, test.path, test.method); got != test.allow || err != nil {
			t.Errorf("%s %s: got %v (%v), want %v", test.method, test.path, got, err, test.allow)
		}
	}
}
