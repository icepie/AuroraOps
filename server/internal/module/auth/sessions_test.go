package auth

import (
	"context"
	"errors"
	"testing"
	"time"

	"auroraops/internal/config"
	"auroraops/internal/module/system"
	"auroraops/internal/pkg/db"
	jwtpkg "auroraops/internal/pkg/jwt"
)

func TestSessionStoreTracksActivityAndCurrentIdentity(t *testing.T) {
	ctx := context.Background()
	cfg := config.Default().Database
	cfg.Driver = "sqlite"
	cfg.DSN = "file:auth_activity?mode=memory&cache=shared"
	gdb, err := db.Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if err := system.AutoMigrate(gdb); err != nil {
		t.Fatal(err)
	}
	if err := AutoMigrateSessions(gdb); err != nil {
		t.Fatal(err)
	}
	role := system.AdminRole{Name: "Operator", Key: "ops", Status: system.StatusEnabled}
	if err := gdb.Create(&role).Error; err != nil {
		t.Fatal(err)
	}
	user := system.AdminMember{Username: "tester", RoleID: role.ID, PasswordHash: "not-a-login", Status: system.StatusEnabled}
	if err := gdb.Create(&user).Error; err != nil {
		t.Fatal(err)
	}
	store := NewSessionStore(gdb)
	id, err := newSessionID()
	if err != nil {
		t.Fatal(err)
	}
	claims := jwtpkg.Claims{UserID: user.ID, RoleID: role.ID, RoleKey: role.Key, App: "admin"}
	claims.ID = id
	if err := store.create(ctx, claims, time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	// A recreated process uses the same persisted session state.
	store = NewSessionStore(gdb)
	list, total, err := store.online(ctx, id, 1, 20)
	if err != nil || total != 1 || len(list) != 1 || !list[0].Current || list[0].Username != user.Username {
		t.Fatalf("online list: %+v %d %v", list, total, err)
	}
	if err := gdb.Model(&AdminSession{}).Where("id = ?", id).Update("last_seen_at", time.Now().UTC().Add(-2*onlineWindow)).Error; err != nil {
		t.Fatal(err)
	}
	assertCount := func(want int64) {
		t.Helper()
		_, n, err := store.online(ctx, id, 1, 20)
		if err != nil || n != want {
			t.Fatalf("online count = %d want %d err %v", n, want, err)
		}
	}
	assertCount(0)
	if valid, err := store.validate(ctx, &claims, false); !valid || err != nil {
		t.Fatalf("background recheck: %t %v", valid, err)
	}
	assertCount(0)
	if valid, err := store.validate(ctx, &claims, true); !valid || err != nil {
		t.Fatalf("real activity: %t %v", valid, err)
	}
	assertCount(1)
	if err := gdb.Model(&user).Update("status", system.StatusDisabled).Error; err != nil {
		t.Fatal(err)
	}
	assertCount(0)
	if err := gdb.Model(&user).Update("status", system.StatusEnabled).Error; err != nil {
		t.Fatal(err)
	}
	assertCount(1)
	if err := store.revoke(ctx, id, user.ID+1, true); !errors.Is(err, errSessionMissing) {
		t.Fatalf("different user logged out session: %v", err)
	}
	if err := store.revoke(ctx, id, user.ID, true); err != nil {
		t.Fatal(err)
	}
	if valid, err := store.validate(ctx, &claims, true); valid || err != nil {
		t.Fatalf("revocation: %t %v", valid, err)
	}
	assertCount(0)
	claims.ID = ""
	if valid, err := store.validate(ctx, &claims, false); valid || err != nil {
		t.Fatalf("legacy bearer: %t %v", valid, err)
	}
}
