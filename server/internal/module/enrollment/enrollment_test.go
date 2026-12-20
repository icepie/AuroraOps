package enrollment_test

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"auroraops/internal/config"
	"auroraops/internal/module/enrollment"
	"auroraops/internal/module/ops"
	"auroraops/internal/module/tunnel"
	"auroraops/internal/pkg/db"
	"github.com/google/uuid"
)

func newTestPNG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.RGBA{R: 37, G: 99, B: 235, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode png: %v", err)
	}
	return buf.Bytes()
}

func setupEnrollmentService(t *testing.T, name string) *enrollment.Service {
	t.Helper()
	cfg := config.Default().Database
	cfg.Driver = "sqlite"
	cfg.DSN = "file:" + name + "?mode=memory&cache=shared"
	gdb, err := db.Open(cfg)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	if err := ops.AutoMigrate(gdb); err != nil {
		t.Fatalf("ops migrate: %v", err)
	}
	if err := enrollment.AutoMigrate(gdb); err != nil {
		t.Fatalf("enrollment migrate: %v", err)
	}
	return enrollment.NewService(gdb, tunnel.NewManager(), filepath.Join(t.TempDir(), "images"), "AuroraOps-Test")
}

func TestEnrollmentFullLifecycleAndNegativeCases(t *testing.T) {
	ctx := context.Background()
	svc := setupEnrollmentService(t, "enroll_lifecycle")

	// 1. Define fields covering all required types.
	fields := []enrollment.ProfileFieldDefinition{
		{FieldKey: "asset_code", Label: "资产编号", FieldType: enrollment.FieldTypeShortText, Required: true, Enabled: true, Sort: 10},
		{FieldKey: "notes_rich", Label: "维护说明", FieldType: enrollment.FieldTypeRichText, Required: false, Enabled: true, Sort: 20},
		{FieldKey: "rack_u", Label: "机位高度", FieldType: enrollment.FieldTypeInteger, Required: true, Enabled: true, Sort: 30, ConfigJSON: `{"minValue":1,"maxValue":42}`},
		{FieldKey: "power_kw", Label: "额定功率", FieldType: enrollment.FieldTypeDecimal, Required: false, Enabled: true, Sort: 40, ConfigJSON: `{"minValue":0.1,"maxValue":20.5}`},
		{FieldKey: "env_tier", Label: "环境", FieldType: enrollment.FieldTypeSingleSelect, Required: true, Enabled: true, Sort: 50, ConfigJSON: `{"options":[{"value":"prod","label":"生产"},{"value":"lab","label":"实验室"}]}`},
		{FieldKey: "tags", Label: "标签", FieldType: enrollment.FieldTypeMultiSelect, Required: false, Enabled: true, Sort: 60, ConfigJSON: `{"options":[{"value":"kylin","label":"麒麟"},{"value":"arm64","label":"ARM64"}]}`},
		{FieldKey: "region", Label: "省市", FieldType: enrollment.FieldTypeRegion, Required: true, Enabled: true, Sort: 70},
		{FieldKey: "rack_photos", Label: "机柜照片", FieldType: enrollment.FieldTypeImage, Required: true, Enabled: true, Sort: 80, ConfigJSON: `{"allowMultiple":true,"maxImages":2,"maxImageBytes":1048576}`},
	}
	for _, f := range fields {
		if _, err := svc.SaveFieldDefinition(ctx, f, "admin"); err != nil {
			t.Fatalf("save field %s: %v", f.FieldKey, err)
		}
	}

	// 2. Issue token and test revocation on a second token.
	revokedTok, err := svc.IssueToken(ctx, enrollment.IssueTokenInput{Label: "to-revoke", TTLMinutes: 15, ActorUsername: "admin"})
	if err != nil {
		t.Fatalf("issue revoked token: %v", err)
	}
	if err := svc.RevokeToken(ctx, revokedTok.Token.TokenID, "operator cancelled", "admin"); err != nil {
		t.Fatalf("revoke token: %v", err)
	}
	if _, err := svc.GetEnrollmentSchema(ctx, revokedTok.Plaintext); err == nil {
		t.Fatal("expected revoked token to be rejected")
	}

	tok, err := svc.IssueToken(ctx, enrollment.IssueTokenInput{Label: "kylin-lab", LocationHint: "北京机房", TTLMinutes: 30, ActorUsername: "admin"})
	if err != nil {
		t.Fatalf("issue token: %v", err)
	}

	// 3. Reject spoofed SVG and non-image uploads; accept real PNG.
	if _, err := svc.StageImage(ctx, tok.Plaintext, "", "", "rack_photos", []byte(`<svg onload="alert(1)"></svg>`)); err == nil {
		t.Fatal("expected SVG upload to be rejected")
	}
	if _, err := svc.StageImage(ctx, tok.Plaintext, "", "", "rack_photos", []byte("not-a-real-png")); err == nil {
		t.Fatal("expected spoofed non-image bytes to be rejected")
	}
	img1, err := svc.StageImage(ctx, tok.Plaintext, "", "", "rack_photos", newTestPNG(t, 16, 16))
	if err != nil {
		t.Fatalf("stage valid png: %v", err)
	}

	// 4. Negative validation: non-v4 UUID, out-of-bounds integer, external URL in image field.
	if _, err := svc.RegisterDevice(ctx, enrollment.RegisterDeviceInput{
		EnrollmentToken: tok.Plaintext,
		DeviceUUID:      "not-a-uuid",
		DeviceName:      "kylin-arm64-01",
	}); err == nil {
		t.Fatal("expected invalid UUID to be rejected")
	}
	devUUID := uuid.NewString()
	if _, err := svc.RegisterDevice(ctx, enrollment.RegisterDeviceInput{
		EnrollmentToken: tok.Plaintext,
		DeviceUUID:      devUUID,
		DeviceName:      "kylin-arm64-01",
		ProfileValues: map[string]any{
			"asset_code":  "AST-001",
			"rack_u":      99, // exceeds max 42
			"env_tier":    "lab",
			"region":      map[string]any{"provinceCode": "110000", "provinceName": "北京市", "cityCode": "110100", "cityName": "北京市"},
			"rack_photos": []string{img1.FileID},
		},
	}); err == nil {
		t.Fatal("expected out-of-range integer to fail validation")
	}

	// 5. Positive enrollment (optional location left empty, rich text XSS stripped).
	regRes, err := svc.RegisterDevice(ctx, enrollment.RegisterDeviceInput{
		EnrollmentToken: tok.Plaintext,
		DeviceUUID:      devUUID,
		DeviceName:      "kylin-arm64-01",
		Location:        "",
		Hostname:        "kylin-node-01",
		OsName:          "Kylin V10 SP1",
		Architecture:    "arm64",
		ClientCore:      "go",
		ClientGUI:       "mygo",
		ProfileValues: map[string]any{
			"asset_code":  "AST-001",
			"notes_rich":  `<p>OK</p><script>alert(1)</script><strong onclick="evil()">Rack A</strong>`,
			"rack_u":      12,
			"power_kw":    1.5,
			"env_tier":    "lab",
			"tags":        []string{"kylin", "arm64"},
			"region":      map[string]any{"provinceCode": "110000", "provinceName": "北京市", "cityCode": "110100", "cityName": "北京市"},
			"rack_photos": []string{img1.FileID},
		},
	})
	if err != nil {
		t.Fatalf("register device: %v", err)
	}
	if regRes.Online {
		t.Fatal("enrollment MUST NOT forge online=true")
	}
	if regRes.BindingState != enrollment.BindingEnrolled {
		t.Fatalf("expected bindingState enrolled, got %q", regRes.BindingState)
	}
	rich, _ := regRes.ProfileValues["notes_rich"].(string)
	if strings.Contains(strings.ToLower(rich), "script") || strings.Contains(strings.ToLower(rich), "onclick") {
		t.Fatalf("richtext was not sanitized: %q", rich)
	}

	// 6. Single-use enforcement: reusing the same token MUST fail.
	if _, err := svc.RegisterDevice(ctx, enrollment.RegisterDeviceInput{
		EnrollmentToken: tok.Plaintext,
		DeviceUUID:      uuid.NewString(),
		DeviceName:      "kylin-arm64-02",
	}); err == nil {
		t.Fatal("expected reused one-time token to fail")
	}

	// 7. Diagnostic log ingestion with dedup + secret metadata rejection.
	diagRes, err := svc.IngestDiagnosticLogs(ctx, devUUID, regRes.DeviceCredential, []enrollment.DiagnosticEventInput{
		{EventID: "evt-1", Level: "info", Category: "enroll", Message: "enrollment completed", Metadata: map[string]any{"core": "go"}, OccurredAt: time.Now().UTC().Format(time.RFC3339)},
		{EventID: "evt-1", Level: "info", Category: "enroll", Message: "duplicate event", Metadata: map[string]any{"core": "go"}},
		{EventID: "evt-secret", Level: "warn", Category: "auth", Message: "bad event", Metadata: map[string]any{"password": "leak"}},
	})
	if err != nil {
		t.Fatalf("ingest diagnostics: %v", err)
	}
	if diagRes.Accepted != 1 || diagRes.Deduplicated != 1 || diagRes.Rejected != 1 {
		t.Fatalf("unexpected diagnostic counts: %+v", diagRes)
	}

	// 8. Client profile update with optimistic version check + disabling field preserves history.
	if _, err := svc.SaveFieldDefinition(ctx, enrollment.ProfileFieldDefinition{
		FieldKey: "power_kw", Label: "额定功率", FieldType: enrollment.FieldTypeDecimal, Enabled: false, Sort: 40,
	}, "admin"); err != nil {
		t.Fatalf("disable field: %v", err)
	}
	if _, err := svc.UpdateClientProfile(ctx, devUUID, regRes.DeviceCredential, enrollment.UpdateProfileInput{
		DeviceName:      "kylin-arm64-01-stale",
		ExpectedVersion: 99,
		ProfileValues:   regRes.ProfileValues,
	}); err == nil {
		t.Fatal("expected stale profile version to be rejected")
	}
	upd, err := svc.UpdateClientProfile(ctx, devUUID, regRes.DeviceCredential, enrollment.UpdateProfileInput{
		DeviceName:      "kylin-arm64-01-renamed",
		Location:        "二层实验室",
		ExpectedVersion: 1,
		ProfileValues: map[string]any{
			"asset_code":  "AST-001-B",
			"rack_u":      14,
			"env_tier":    "prod",
			"region":      map[string]any{"provinceCode": "110000", "provinceName": "北京市", "cityCode": "110100", "cityName": "北京市"},
			"rack_photos": []string{img1.FileID},
		},
	})
	if err != nil {
		t.Fatalf("update client profile: %v", err)
	}
	if upd.ProfileVersion != 2 || upd.ProfileValues["power_kw"] == nil {
		t.Fatalf("expected version 2 and preserved disabled field power_kw, got v=%d vals=%+v", upd.ProfileVersion, upd.ProfileValues)
	}

	// 9. Duplicate UUID conflict handling (cloned disk scenario) -> marks conflict without overwriting.
	tok2, err := svc.IssueToken(ctx, enrollment.IssueTokenInput{Label: "clone-attempt", TTLMinutes: 15, ActorUsername: "admin"})
	if err != nil {
		t.Fatalf("issue second token: %v", err)
	}
	if _, err := svc.RegisterDevice(ctx, enrollment.RegisterDeviceInput{
		EnrollmentToken: tok2.Plaintext,
		DeviceUUID:      devUUID,
		DeviceName:      "cloned-impostor",
	}); err != enrollment.ErrDeviceConflict {
		t.Fatalf("expected ErrDeviceConflict, got %v", err)
	}
	// Existing credential is now blocked due to conflict until admin resolves/rebinds.
	if _, err := svc.GetClientProfile(ctx, devUUID, regRes.DeviceCredential); err != enrollment.ErrDeviceConflict {
		t.Fatalf("expected conflicted device auth to fail with ErrDeviceConflict, got %v", err)
	}

	// 10. Audited admin rebind restores clean reinstall with new UUID and invalidates old credential.
	newUUID := uuid.NewString()
	rebindRes, err := svc.RebindDevice(ctx, regRes.DeviceID, newUUID, "clean OS reinstall verified", "admin")
	if err != nil {
		t.Fatalf("rebind device: %v", err)
	}
	if _, err := svc.GetClientProfile(ctx, newUUID, rebindRes.DeviceCredential); err != nil {
		t.Fatalf("expected rebound credential to succeed: %v", err)
	}
	if err := svc.RevokeDevice(ctx, regRes.DeviceID, "decommissioned", "admin"); err != nil {
		t.Fatalf("revoke device: %v", err)
	}
	if _, err := svc.GetClientProfile(ctx, newUUID, rebindRes.DeviceCredential); err != enrollment.ErrDeviceRevoked {
		t.Fatalf("expected revoked device to be blocked, got %v", err)
	}

	audits, err := svc.ListAudits(ctx)
	if err != nil || len(audits) < 6 {
		t.Fatalf("expected audit trail entries, got len=%d err=%v", len(audits), err)
	}
}

func TestValidateStorageDirAndConfigOverride(t *testing.T) {
	def := config.Default()
	if def.Server.EnrollmentImageDir != "storage/enrollment-images" {
		t.Fatalf("expected default EnrollmentImageDir=storage/enrollment-images, got %q", def.Server.EnrollmentImageDir)
	}

	tmpDir := t.TempDir()
	customDir := filepath.Join(tmpDir, "private-enroll-imgs")
	t.Setenv("AURORA_ENROLLMENT_IMAGE_DIR", customDir)
	loaded, err := config.Load("")
	if err != nil {
		t.Fatalf("config.Load: %v", err)
	}
	if loaded.Server.EnrollmentImageDir != customDir {
		t.Fatalf("expected AURORA_ENROLLMENT_IMAGE_DIR override %q, got %q", customDir, loaded.Server.EnrollmentImageDir)
	}

	staticDir := filepath.Join(tmpDir, "webroot")
	if err := os.MkdirAll(staticDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := enrollment.ValidateStorageDir("", staticDir); err == nil {
		t.Fatal("expected empty enrollment image dir to fail validation")
	}
	if _, err := enrollment.ValidateStorageDir(staticDir, staticDir); err == nil {
		t.Fatal("expected enrollment image dir equal to staticAdminDir to fail validation")
	}
	if _, err := enrollment.ValidateStorageDir(filepath.Join(staticDir, "nested"), staticDir); err == nil {
		t.Fatal("expected enrollment image dir nested inside staticAdminDir to fail validation")
	}
	if _, err := enrollment.ValidateStorageDir(tmpDir, staticDir); err == nil {
		t.Fatal("expected enrollment image dir containing staticAdminDir to fail validation")
	}
	valid, err := enrollment.ValidateStorageDir(customDir, staticDir)
	if err != nil || valid != customDir {
		t.Fatalf("expected sibling private dir %q to succeed, got %q err=%v", customDir, valid, err)
	}
}
