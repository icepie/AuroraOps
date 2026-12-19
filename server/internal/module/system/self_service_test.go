package system

import (
	"context"
	"errors"
	"path/filepath"
	"testing"

	"auroraops/internal/config"
	"auroraops/internal/pkg/db"
	"auroraops/internal/pkg/password"
	"gorm.io/gorm"
)

func TestPasswordUpdateAndRevocationAreAtomic(t *testing.T) {
	cfg := config.Default().Database
	cfg.DSN = filepath.Join(t.TempDir(), "password.sqlite")
	gdb, err := db.Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if err := AutoMigrate(gdb); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	old := "Original!Password1"
	next := "Good!Example2Pwd"
	hash, err := password.Hash(old)
	if err != nil {
		t.Fatal(err)
	}
	user := AdminMember{Username: "user", Status: StatusEnabled, PasswordHash: hash}
	if err := gdb.Create(&user).Error; err != nil {
		t.Fatal(err)
	}
	svc := NewService(gdb, nil)
	boom := errors.New("revocation failed")
	called := false
	err = svc.ChangeMyPassword(ctx, user.ID, old, next, func(_ context.Context, tx *gorm.DB, id int64) error {
		called = true
		var current AdminMember
		if e := tx.First(&current, id).Error; e != nil {
			return e
		}
		if password.Verify(next, current.Salt, current.PasswordHash) != nil {
			t.Error("revocation cannot observe pending password update")
		}
		return boom
	})
	if !called || !errors.Is(err, boom) {
		t.Fatalf("revocation not propagated: %v", err)
	}
	current, err := svc.FindMemberByID(ctx, user.ID)
	if err != nil || password.Verify(old, current.Salt, current.PasswordHash) != nil {
		t.Fatal("failed revocation did not roll back password")
	}
}
