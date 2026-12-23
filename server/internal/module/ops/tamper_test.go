package ops

import (
	"testing"
	"time"
)

func TestRFC6238TOTPRoundTripAndWindow(t *testing.T) {
	secret := GenerateTOTPSecretBase32()
	if len(secret) < 16 {
		t.Fatalf("expected non-empty base32 secret, got %q", secret)
	}
	now := time.Unix(1700000010, 0)
	code, rem, err := ComputeTOTP(secret, now)
	if err != nil {
		t.Fatalf("ComputeTOTP failed: %v", err)
	}
	if len(code) != 6 {
		t.Fatalf("expected 6-digit code, got %q", code)
	}
	if rem <= 0 || rem > 30 {
		t.Fatalf("expected remainingSec in (0,30], got %d", rem)
	}
	if !VerifyTOTP(secret, code, now, 1) {
		t.Fatalf("expected current code to verify")
	}
	// Adjacent ±30s window must pass with windowSteps=1
	if !VerifyTOTP(secret, code, now.Add(30*time.Second), 1) {
		t.Fatalf("expected +30s code to verify with window=1")
	}
	if !VerifyTOTP(secret, code, now.Add(-30*time.Second), 1) {
		t.Fatalf("expected -30s code to verify with window=1")
	}
	// +90s must fail with windowSteps=1
	if VerifyTOTP(secret, code, now.Add(90*time.Second), 1) {
		t.Fatalf("expected +90s code to fail with window=1")
	}
}

func TestDeriveDeviceTOTPSecretIsolation(t *testing.T) {
	org := GenerateTOTPSecretBase32()
	s1 := DeriveDeviceTOTPSecret(org, "uuid-device-1")
	s2 := DeriveDeviceTOTPSecret(org, "uuid-device-2")
	if s1 == s2 || s1 == org {
		t.Fatalf("expected unique derived secrets per device")
	}
	if s1 != DeriveDeviceTOTPSecret(org, "uuid-device-1") {
		t.Fatalf("expected deterministic derivation")
	}
	uri := BuildOTPAuthURI("kylin-pc", s1)
	if uri == "" || uri[:15] != "otpauth://totp/" {
		t.Fatalf("unexpected otpauth URI: %q", uri)
	}
}
