package enrollment_test

import (
	"context"
	"errors"
	"testing"

	"auroraops/internal/module/enrollment"
	"github.com/google/uuid"
)

func TestAccessPasswordValidationAndMultiDeviceEnrollment(t *testing.T) {
	svc := setupEnrollmentService(t, "access_password_test")
	ctx := context.Background()

	// Unconfigured initial state
	st, err := svc.GetAccessPasswordStatus(ctx)
	if err != nil {
		t.Fatalf("get initial status: %v", err)
	}
	if st.Configured || st.Enabled {
		t.Fatalf("expected unconfigured initial state, got %+v", st)
	}

	// Reject < 6, > 20, whitespace-padded, or enabling without password
	for _, bad := range []string{"12345", "123456789012345678901", " 123456", "123456 "} {
		if _, err := svc.SaveAccessPassword(ctx, enrollment.SaveAccessPasswordInput{
			Enabled:       true,
			Password:      bad,
			ActorUsername: "admin",
		}); !errors.Is(err, enrollment.ErrValidation) {
			t.Fatalf("expected validation error for password %q, got %v", bad, err)
		}
	}
	if _, err := svc.SaveAccessPassword(ctx, enrollment.SaveAccessPasswordInput{
		Enabled:       true,
		ActorUsername: "admin",
	}); !errors.Is(err, enrollment.ErrValidation) {
		t.Fatalf("expected validation error when enabling without password, got %v", err)
	}

	// Configure a 6–20 char access password
	saved, err := svc.SaveAccessPassword(ctx, enrollment.SaveAccessPasswordInput{
		Enabled:       true,
		Password:      "OpsPass2026",
		LocationHint:  "华东机房",
		ActorUserID:   1,
		ActorUsername: "admin",
	})
	if err != nil {
		t.Fatalf("save access password: %v", err)
	}
	if !saved.Configured || !saved.Enabled || saved.LocationHint != "华东机房" {
		t.Fatalf("unexpected saved status: %+v", saved)
	}

	// Empty or wrong password fails when access password is enabled
	if _, err := svc.GetEnrollmentSchema(ctx, ""); !errors.Is(err, enrollment.ErrTokenInvalid) {
		t.Fatalf("expected ErrTokenInvalid for empty password when enabled, got %v", err)
	}
	if _, err := svc.GetEnrollmentSchema(ctx, "WrongPass123"); !errors.Is(err, enrollment.ErrTokenInvalid) {
		t.Fatalf("expected ErrTokenInvalid for wrong password, got %v", err)
	}

	// Schema fetch succeeds with access password
	schema, err := svc.GetEnrollmentSchema(ctx, "OpsPass2026")
	if err != nil {
		t.Fatalf("fetch schema with access password: %v", err)
	}
	if schema.LocationHint != "华东机房" {
		t.Fatalf("expected location hint from access config, got %q", schema.LocationHint)
	}

	// Multiple devices can enroll with the same reusable 6–20 char access password
	for _, name := range []string{"Kylin-Node-01", "Kylin-Node-02"} {
		res, err := svc.RegisterDevice(ctx, enrollment.RegisterDeviceInput{
			EnrollmentToken: "OpsPass2026",
			DeviceUUID:      uuid.NewString(),
			DeviceName:      name,
			ClientCore:      "go",
			ClientGUI:       "mygo",
		})
		if err != nil {
			t.Fatalf("register %s with access password: %v", name, err)
		}
		if res.DeviceID == 0 || res.DeviceCredential == "" {
			t.Fatalf("invalid registration result for %s: %+v", name, res)
		}
	}

	// Rotating password invalidates old password immediately
	if _, err := svc.SaveAccessPassword(ctx, enrollment.SaveAccessPasswordInput{
		Enabled:       true,
		Password:      "NewPass999",
		ActorUserID:   1,
		ActorUsername: "admin",
	}); err != nil {
		t.Fatalf("rotate access password: %v", err)
	}
	if _, err := svc.GetEnrollmentSchema(ctx, "OpsPass2026"); !errors.Is(err, enrollment.ErrTokenInvalid) {
		t.Fatalf("expected old password rejected after rotation, got %v", err)
	}
	if _, err := svc.GetEnrollmentSchema(ctx, "NewPass999"); err != nil {
		t.Fatalf("expected rotated password accepted, got %v", err)
	}

	// Disabling switches to passwordless open enrollment without clearing configured flag
	disabled, err := svc.SaveAccessPassword(ctx, enrollment.SaveAccessPasswordInput{
		Enabled:       false,
		LocationHint:  "免密机房",
		ActorUserID:   1,
		ActorUsername: "admin",
	})
	if err != nil {
		t.Fatalf("disable access password: %v", err)
	}
	if !disabled.Configured || disabled.Enabled {
		t.Fatalf("expected configured=true enabled=false, got %+v", disabled)
	}
	openSchema, err := svc.GetEnrollmentSchema(ctx, "")
	if err != nil {
		t.Fatalf("expected passwordless schema fetch to succeed when disabled, got %v", err)
	}
	if openSchema.LocationHint != "免密机房" {
		t.Fatalf("expected location hint preserved in passwordless mode, got %q", openSchema.LocationHint)
	}
	openReg, err := svc.RegisterDevice(ctx, enrollment.RegisterDeviceInput{
		EnrollmentToken: "",
		DeviceUUID:      uuid.NewString(),
		DeviceName:      "Kylin-Passwordless-01",
		ClientCore:      "go",
		ClientGUI:       "mygo",
	})
	if err != nil {
		t.Fatalf("expected passwordless registration to succeed when disabled, got %v", err)
	}
	if openReg.DeviceID == 0 || openReg.DeviceCredential == "" {
		t.Fatalf("invalid passwordless registration result: %+v", openReg)
	}
	// Unknown non-empty secrets are still rejected
	if _, err := svc.GetEnrollmentSchema(ctx, "NewPass999"); !errors.Is(err, enrollment.ErrTokenInvalid) {
		t.Fatalf("expected disabled access password string still rejected, got %v", err)
	}
}
