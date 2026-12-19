package system

import (
	"context"
	"errors"
	"path/filepath"
	"testing"

	"auroraops/internal/config"
	"auroraops/internal/pkg/db"
	"auroraops/internal/pkg/rbac"
)

func TestOnlyEnabledSuperCountsAsBackup(t *testing.T) {
	ctx := context.Background()
	cfg := config.Default().Database
	cfg.DSN = filepath.Join(t.TempDir(), "account.sqlite")
	gdb, err := db.Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if err := AutoMigrate(gdb); err != nil {
		t.Fatal(err)
	}
	enforcer, err := rbac.New(gdb, "", cfg.TablePrefix, "super")
	if err != nil {
		t.Fatal(err)
	}
	svc := NewService(gdb, enforcer)
	super := AdminRole{Name: "Administrator", Key: "super", Status: StatusEnabled}
	ordinary := AdminRole{Name: "Operator", Key: "operator", Status: StatusEnabled}
	for _, role := range []*AdminRole{&super, &ordinary} {
		if err := gdb.Create(role).Error; err != nil {
			t.Fatal(err)
		}
	}
	first := AdminMember{Username: "first", RoleID: super.ID, Status: StatusEnabled}
	backup := AdminMember{Username: "backup", RoleID: super.ID, Status: StatusDisabled}
	for _, user := range []*AdminMember{&first, &backup} {
		if err := gdb.Create(user).Error; err != nil {
			t.Fatal(err)
		}
	}
	// Call the internal mutation function directly to exercise the invariant
	// independently of the HTTP super-only and self-edit guards.
	if err := svc.deleteMember(ctx, backup.ID, first.ID); !errors.Is(err, errLastSuper) {
		t.Fatalf("delete last active super: %v", err)
	}
	edited := first
	edited.RoleID = ordinary.ID
	if err := svc.saveMember(ctx, backup.ID, &edited, ""); !errors.Is(err, errLastSuper) {
		t.Fatalf("demote last active super: %v", err)
	}
	edited.RoleID, edited.Status = super.ID, StatusDisabled
	if err := svc.saveMember(ctx, backup.ID, &edited, ""); !errors.Is(err, errLastSuper) {
		t.Fatalf("disable last active super: %v", err)
	}
	if err := gdb.Model(&backup).Update("status", StatusEnabled).Error; err != nil {
		t.Fatal(err)
	}
	if err := svc.deleteMember(ctx, backup.ID, first.ID); err != nil {
		t.Fatalf("another active super should suffice: %v", err)
	}
}
