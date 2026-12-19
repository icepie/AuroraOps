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
	"gorm.io/gorm"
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
	if err := store.create(ctx, claims, time.Now().Add(time.Hour), user.PasswordHash, user.Salt); err != nil {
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

func TestPasswordChangeRevokesOwnSessionsAtomically(t *testing.T) {
	ctx := context.Background()
	cfg := config.Default().Database
	cfg.Driver = "sqlite"
	cfg.DSN = "file:auth_password_change?mode=memory&cache=shared"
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
	makeAccount := func(name string) system.AdminMember {
		user := system.AdminMember{Username: name, RoleID: role.ID, PasswordHash: "fixture-old-proof", Salt: "old-fixture-salt", Status: system.StatusEnabled}
		if err := gdb.Create(&user).Error; err != nil {
			t.Fatal(err)
		}
		return user
	}
	store := NewSessionStore(gdb)
	makeClaims := func(user system.AdminMember) jwtpkg.Claims {
		claim := jwtpkg.Claims{UserID: user.ID, RoleID: role.ID, RoleKey: role.Key, App: "admin"}
		claim.ID, err = newSessionID()
		if err != nil {
			t.Fatal(err)
		}
		return claim
	}
	open := func(user system.AdminMember) jwtpkg.Claims {
		claim := makeClaims(user)
		if err := store.create(ctx, claim, time.Now().Add(time.Hour), user.PasswordHash, user.Salt); err != nil {
			t.Fatal(err)
		}
		return claim
	}

	mine, other := makeAccount("mine"), makeAccount("other")
	current, second, unrelated := open(mine), open(mine), open(other)
	rollback := errors.New("fixture rolled back")
	changePassword := func(fail bool) error {
		return gdb.Transaction(func(tx *gorm.DB) error {
			if err := tx.Model(&system.AdminMember{}).Where("id = ?", mine.ID).Updates(map[string]any{"password_hash": "fixture-new-proof", "salt": ""}).Error; err != nil {
				return err
			}
			if err := store.RevokeAllForPasswordChange(ctx, tx, mine.ID); err != nil {
				return err
			}
			if fail {
				return rollback
			}
			return nil
		})
	}
	assertValid := func(claim jwtpkg.Claims, want bool) {
		t.Helper()
		got, err := store.validate(ctx, &claim, false)
		if got != want || err != nil {
			t.Fatalf("expected valid=%t, got %t err %v", want, got, err)
		}
	}
	if err := changePassword(true); !errors.Is(err, rollback) {
		t.Fatal(err)
	}
	assertValid(current, true)
	assertValid(second, true)
	var count int64
	if err := gdb.Model(&AdminSessionAudit{}).Count(&count).Error; err != nil || count != 0 {
		t.Fatalf("rolled back audit: %d %v", count, err)
	}

	if err := changePassword(false); err != nil {
		t.Fatal(err)
	}
	assertValid(current, false)
	assertValid(second, false)
	assertValid(unrelated, true)
	var audit []AdminSessionAudit
	if err := gdb.Find(&audit).Error; err != nil {
		t.Fatal(err)
	}
	if len(audit) != 2 {
		t.Fatalf("audit count: %d", len(audit))
	}
	for _, evt := range audit {
		if evt.Action != "password_change" || evt.ActorID != mine.ID || evt.SubjectID != mine.ID ||
			(evt.SessionID != current.ID && evt.SessionID != second.ID) {
			t.Fatal("incorrect audit")
		}
	}
	// Simulates an in-flight login that already verified the now-outdated proof.
	racing := makeClaims(mine)
	if err := store.create(ctx, racing, time.Now().Add(time.Hour), mine.PasswordHash, mine.Salt); !errors.Is(err, errPasswordProofStale) {
		t.Fatalf("stale login was not rejected: %v", err)
	}
	if err := store.create(ctx, racing, time.Now().Add(time.Hour), "fixture-new-proof", mine.Salt); !errors.Is(err, errPasswordProofStale) {
		t.Fatalf("updated hash but stale salt accepted: %v", err)
	}
	if err := store.create(ctx, racing, time.Now().Add(time.Hour), "fixture-new-proof", ""); err != nil {
		t.Fatalf("fresh login rejected: %v", err)
	}
	assertValid(racing, true)
}
