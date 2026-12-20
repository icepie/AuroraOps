package enrollment_test

import (
	"context"
	"errors"
	"path/filepath"
	"testing"

	"auroraops/internal/config"
	"auroraops/internal/module/enrollment"
	"auroraops/internal/module/ops"
	"auroraops/internal/module/tunnel"
	"auroraops/internal/pkg/db"
	"github.com/google/uuid"
)

func TestEnrollmentLocationScopeAndCompatibility(t *testing.T) {
	cfg := config.Default().Database
	cfg.Driver = "sqlite"
	cfg.DSN = filepath.Join(t.TempDir(), "scoped-enrollment.sqlite")
	gdb, err := db.Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if err := ops.AutoMigrate(gdb); err != nil {
		t.Fatal(err)
	}
	if err := enrollment.AutoMigrate(gdb); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	svc := enrollment.NewService(gdb, tunnel.NewManager(), filepath.Join(t.TempDir(), "images"), "QA")
	add := func(name string, parent uint64) uint64 {
		t.Helper()
		node := ops.OpsLocation{Name: name, Pid: parent, Status: ops.StatusEnabled}
		if err := gdb.Create(&node).Error; err != nil {
			t.Fatal(err)
		}
		return node.ID
	}
	site := add("QA Site", 0)
	allowed := add("Room A", site)
	outside := add("Room B", site)
	stale := add("Deleted Room", site)

	issue := func(ids ...uint64) string {
		t.Helper()
		token, err := svc.IssueToken(ctx, enrollment.IssueTokenInput{AllowedLocationIDs: ids, LocationHint: "legacy hint"})
		if err != nil {
			t.Fatal(err)
		}
		return token.Plaintext
	}
	input := func(token string, locationID uint64) enrollment.RegisterDeviceInput {
		return enrollment.RegisterDeviceInput{
			EnrollmentToken: token, DeviceUUID: uuid.NewString(), DeviceName: "Test endpoint",
			LocationID: locationID, Location: "旧版位置备注", ProfileValues: map[string]any{},
		}
	}
	verifyChoice := func(token string, want ...uint64) {
		t.Helper()
		schema, err := svc.GetEnrollmentSchema(ctx, token)
		if err != nil {
			t.Fatal(err)
		}
		if len(schema.Locations) != len(want) || schema.LocationHint != "legacy hint" {
			t.Fatalf("unexpected schema locations: %+v", schema.Locations)
		}
		for i, v := range want {
			if schema.Locations[i].ID != v || schema.Locations[i].Label == "" {
				t.Fatalf("unexpected location choice: %+v", schema.Locations[i])
			}
		}
	}
	reject := func(in enrollment.RegisterDeviceInput) {
		t.Helper()
		_, err := svc.RegisterDevice(ctx, in)
		if !errors.Is(err, enrollment.ErrValidation) || err.Error() != "validation failed: selected enrollment location is unavailable" {
			t.Fatalf("unexpected rejection: %v", err)
		}
	}

	for _, ids := range [][]uint64{{0}, {allowed, allowed}, {99999}, {1 << 53}, make([]uint64, 17)} {
		_, err := svc.IssueToken(ctx, enrollment.IssueTokenInput{AllowedLocationIDs: ids})
		if !errors.Is(err, enrollment.ErrValidation) {
			t.Fatalf("invalid location grant accepted: %v, %v", ids, err)
		}
	}
	legacy := issue()
	verifyChoice(legacy)
	reject(input(legacy, allowed))
	legacyDev, err := svc.RegisterDevice(ctx, input(legacy, 0))
	if err != nil || legacyDev.LocationID != 0 || legacyDev.Location != "旧版位置备注" {
		t.Fatalf("unscoped legacy enrollment changed: %+v, %v", legacyDev, err)
	}
	token := issue(allowed, stale)
	verifyChoice(token, allowed, stale)
	reject(input(token, outside))
	reject(input(token, 99999))
	if err := gdb.Delete(&ops.OpsLocation{}, stale).Error; err != nil {
		t.Fatal(err)
	}
	verifyChoice(token, allowed)
	reject(input(token, stale))
	if err := gdb.Model(&ops.OpsLocation{}).Where("id = ?", site).Update("status", ops.StatusDisabled).Error; err != nil {
		t.Fatal(err)
	}
	verifyChoice(token)
	reject(input(token, allowed))
	if _, err := svc.IssueToken(ctx, enrollment.IssueTokenInput{AllowedLocationIDs: []uint64{allowed}}); !errors.Is(err, enrollment.ErrValidation) {
		t.Fatalf("disabled ancestor allowed on issue: %v", err)
	}
	if err := gdb.Model(&ops.OpsLocation{}).Where("id = ?", site).Update("status", ops.StatusEnabled).Error; err != nil {
		t.Fatal(err)
	}
	verifyChoice(token, allowed)
	chosen := input(token, allowed)
	dev, err := svc.RegisterDevice(ctx, chosen)
	if err != nil || dev.LocationID != allowed || dev.Location != "Room A" || dev.Online {
		t.Fatalf("scoped enrollment should bind the canonical location without setting online: %+v, %v", dev, err)
	}
	profile, err := svc.UpdateClientProfile(ctx, dev.DeviceUUID, dev.DeviceCredential, enrollment.UpdateProfileInput{
		DeviceName: "Test endpoint", Location: "Free note", ExpectedVersion: dev.ProfileVersion,
	})
	if err != nil || profile.LocationID != allowed || profile.Location != "Free note" {
		t.Fatalf("legacy edit removed the binding: %+v, %v", profile, err)
	}
	unselected, err := svc.RegisterDevice(ctx, input(issue(allowed), 0))
	if err != nil || unselected.LocationID != 0 || unselected.Location != "旧版位置备注" {
		t.Fatalf("scoped token made optional location mandatory: %+v, %v", unselected, err)
	}
}
