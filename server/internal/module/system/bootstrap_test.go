package system_test

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"auroraops/internal/config"
	"auroraops/internal/module/system"
	"auroraops/internal/pkg/db"
	"auroraops/internal/pkg/password"
	"auroraops/internal/pkg/rbac"
)

func TestBootstrapAdmin(t *testing.T) {
	dir := t.TempDir()
	cfg := config.Default().Database
	cfg.DSN = filepath.Join(dir, "fresh.sqlite")
	gdb, err := db.Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if err := system.AutoMigrate(gdb); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "private", "first-admin.json")
	ctx := context.Background()
	setup := func() (bool, error) { return system.BootstrapAdmin(ctx, gdb, "test-super", file) }
	if created, err := setup(); err != nil || !created {
		t.Fatalf("first boot: created=%v err=%v", created, err)
	}
	raw, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	var c struct{ Username, Password string }
	if err = json.Unmarshal(raw, &c); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(file)
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatalf("credential file must be private: %v, %v", info, err)
	}
	if c.Username != "admin" {
		t.Fatalf("initial username = %q, want admin", c.Username)
	}
	var member system.AdminMember
	if err = gdb.Where("username = ?", c.Username).First(&member).Error; err != nil {
		t.Fatal(err)
	}
	var role system.AdminRole
	if err = gdb.First(&role, member.RoleID).Error; err != nil {
		t.Fatal(err)
	}
	if role.Key != "test-super" || member.Status != system.StatusEnabled || password.Verify(c.Password, member.Salt, member.PasswordHash) != nil {
		t.Fatal("credentials should authenticate as the configured enabled administrator")
	}
	enforcer, err := rbac.New(gdb, "../../../configs/casbin.conf", cfg.TablePrefix, role.Key)
	if err != nil {
		t.Fatal(err)
	}
	svc := system.NewService(gdb, enforcer)
	routes, err := svc.DynamicRoutes(ctx, role.ID, role.Key)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]struct {
		Redirect string
		Pages    map[string]string
	}{
		"/dashboard":  {"/dashboard/console", map[string]string{"console": "/dashboard/console/console"}},
		"/org":        {"/org/user", map[string]string{"user": "/org/user/user", "dept": "/org/dept/dept", "post": "/org/post/post"}},
		"/ops":        {"/ops/device", map[string]string{"device": "/ops/device/index", "hardware": "/ops/hardware/index"}},
		"/permission": {"/permission/menu", map[string]string{"menu": "/permission/menu/menu", "role": "/permission/role/role"}},
	}
	if len(routes) != len(want) {
		t.Fatalf("initial directory count = %d; want %d", len(routes), len(want))
	}
	for _, dir := range routes {
		group, found := want[dir.Path]
		if !found || dir.Meta.Type != 1 || dir.Component != "LAYOUT" || dir.Redirect != group.Redirect || len(dir.Children) != len(group.Pages) {
			t.Fatalf("invalid initial directory: %+v", dir)
		}
		for _, page := range dir.Children {
			if component, found := group.Pages[page.Path]; !found || component != page.Component || page.Meta.Type != 2 {
				t.Fatalf("invalid initial page: %+v", page)
			}
		}
	}
	others, err := svc.DynamicRoutes(ctx, 99, "not-the-super-role")
	list, jsonErr := json.Marshal(others)
	if err != nil || jsonErr != nil || string(list) != "[]" {
		t.Fatalf("non-super role should receive an empty array (not null): %s, %v, %v", list, err, jsonErr)
	}
	var grants int64
	if err := gdb.Model(&system.AdminRoleMenu{}).Count(&grants).Error; err != nil || grants != 0 {
		t.Fatalf("bootstrap must not add role-menu grants: %d, %v", grants, err)
	}
	if created, err := setup(); err != nil || created {
		t.Fatalf("restart: created=%v err=%v", created, err)
	}
	again, err := os.ReadFile(file)
	if err != nil || string(again) != string(raw) {
		t.Fatal("credential file was changed by restart")
	}
	var restarted system.AdminMember
	if err = gdb.First(&restarted, member.ID).Error; err != nil || restarted.PasswordHash != member.PasswordHash {
		t.Fatal("password changed on restart")
	}
	other := filepath.Join(dir, "should-not-exist.json")
	if created, err := system.BootstrapAdmin(ctx, gdb, "test-super", other); err != nil || created {
		t.Fatalf("nonempty DB: created=%v err=%v", created, err)
	}
	if _, err = os.Stat(other); !os.IsNotExist(err) {
		t.Fatal("unexpected credential file for nonempty database")
	}
}

func TestBootstrapKeepsExistingMenus(t *testing.T) {
	dir := t.TempDir()
	cfg := config.Default().Database
	cfg.DSN = filepath.Join(dir, "existing.sqlite")
	gdb, err := db.Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if err := system.AutoMigrate(gdb); err != nil {
		t.Fatal(err)
	}
	original := system.AdminMenu{Title: "自定义目录", Name: "custom", Path: "/custom", Component: "LAYOUT", Type: 1}
	if err := gdb.Create(&original).Error; err != nil {
		t.Fatal(err)
	}
	created, err := system.BootstrapAdmin(context.Background(), gdb, "super", filepath.Join(dir, "first-admin.json"))
	if err != nil || !created {
		t.Fatalf("first bootstrap with existing menu: created=%v err=%v", created, err)
	}
	var menus []system.AdminMenu
	if err := gdb.Find(&menus).Error; err != nil || len(menus) != 1 || menus[0].ID != original.ID || menus[0].Title != original.Title {
		t.Fatalf("bootstrap changed existing menu catalog: %v, %v", menus, err)
	}
}
