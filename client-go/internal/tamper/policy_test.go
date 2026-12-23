package tamper

import (
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base32"
	"encoding/binary"
	"fmt"
	"testing"
	"time"
)

func testCode(secretB32 string, at time.Time) string {
	key, _ := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(secretB32)
	var buf [8]byte
	binary.BigEndian.PutUint64(buf[:], uint64(at.Unix()/30))
	mac := hmac.New(sha1.New, key)
	mac.Write(buf[:])
	sum := mac.Sum(nil)
	off := sum[len(sum)-1] & 0x0f
	bin := (uint32(sum[off]&0x7f) << 24) | (uint32(sum[off+1]) << 16) | (uint32(sum[off+2]) << 8) | uint32(sum[off+3])
	return fmt.Sprintf("%06d", bin%1_000_000)
}

func TestTamperPolicyVerifyLeaseAndLockout(t *testing.T) {
	dir := t.TempDir()
	secret := "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"
	now := time.Unix(1700000010, 0)

	if err := SavePolicy(dir, Policy{
		Enabled:        true,
		TOTPMode:       "org",
		TOTPSecretB32:  secret,
		ImmutableFiles: false,
		WindowSteps:    1,
	}); err != nil {
		t.Fatalf("SavePolicy failed: %v", err)
	}

	// Protected without lease -> denied
	if err := CheckUninstallAllowed(dir, now); err == nil {
		t.Fatalf("expected uninstall to be denied when protected without lease")
	}

	// 5 wrong attempts -> lockout
	for i := 0; i < MaxFailedAttempts; i++ {
		if err := VerifyCodeAndIssueLease(dir, "000000", now); err == nil {
			t.Fatalf("expected wrong code to fail on attempt %d", i+1)
		}
	}
	validCode := testCode(secret, now)
	if err := VerifyCodeAndIssueLease(dir, validCode, now); err == nil {
		t.Fatalf("expected lockout to reject even valid code during cooldown")
	}

	// After lockout expires, valid code succeeds and writes lease
	afterLock := now.Add(LockoutDuration + time.Second)
	validAfter := testCode(secret, afterLock)
	if err := VerifyCodeAndIssueLease(dir, validAfter, afterLock); err != nil {
		t.Fatalf("expected valid code after lockout to succeed: %v", err)
	}
	if err := CheckUninstallAllowed(dir, afterLock.Add(time.Minute)); err != nil {
		t.Fatalf("expected valid lease to allow uninstall: %v", err)
	}
	if err := CheckUninstallAllowed(dir, afterLock.Add(DefaultLeaseTTL+time.Minute)); err == nil {
		t.Fatalf("expected expired lease to deny uninstall")
	}
}
