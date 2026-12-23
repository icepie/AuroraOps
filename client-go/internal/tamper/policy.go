package tamper

import (
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base32"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"golang.org/x/crypto/bcrypt"
)

const (
	MaxFailedAttempts = 5
	LockoutDuration   = 5 * time.Minute
	DefaultLeaseTTL   = 10 * time.Minute
)

// Policy is persisted in the root/SYSTEM-only state directory as tamper.json (0600).
type Policy struct {
	Enabled           bool   `json:"enabled"`
	TOTPMode          string `json:"totpMode"`
	TOTPSecretB32     string `json:"totpSecretB32"`
	EmergencyCodeHash string `json:"emergencyCodeHash,omitempty"`
	ImmutableFiles    bool   `json:"immutableFiles"`
	WindowSteps       int    `json:"windowSteps"`
	UpdatedAt         int64  `json:"updatedAt"`
	FailedAttempts    int    `json:"failedAttempts,omitempty"`
	LockedUntil       int64  `json:"lockedUntil,omitempty"`
}

// Lease authorizes temporary unlock or uninstall until ExpiresAt (Unix seconds).
type Lease struct {
	Action    string `json:"action"` // "unlock" | "uninstall"
	Nonce     string `json:"nonce"`
	ExpiresAt int64  `json:"expiresAt"`
	Reason    string `json:"reason,omitempty"`
}

// DefaultStateDir returns the OS-specific root/SYSTEM state directory for tamper state.
func DefaultStateDir() string {
	if env := strings.TrimSpace(os.Getenv("AURORAOPS_TAMPER_DIR")); env != "" {
		return env
	}
	if runtime.GOOS == "windows" {
		return `C:\ProgramData\AuroraOps\service-state`
	}
	for _, candidate := range []string{"/var/lib/auroraops-system", "/var/lib/auroraops-system-rs", "/var/lib/auroraops"} {
		if info, err := os.Stat(candidate); err == nil && info.IsDir() {
			return candidate
		}
	}
	return "/var/lib/auroraops-system"
}

func policyPath(stateDir string) string { return filepath.Join(stateDir, "tamper.json") }
func leasePath(stateDir string) string  { return filepath.Join(stateDir, "uninstall.lease") }

// LoadPolicy loads tamper.json; returns disabled default if missing.
func LoadPolicy(stateDir string) (Policy, error) {
	if stateDir == "" {
		stateDir = DefaultStateDir()
	}
	raw, err := os.ReadFile(policyPath(stateDir))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return Policy{Enabled: false, ImmutableFiles: true, WindowSteps: 1}, nil
		}
		return Policy{}, err
	}
	var p Policy
	if err := json.Unmarshal(raw, &p); err != nil {
		return Policy{}, err
	}
	if p.WindowSteps <= 0 {
		p.WindowSteps = 1
	}
	return p, nil
}

// SavePolicy writes tamper.json (temporarily releasing immutable bit if needed).
func SavePolicy(stateDir string, p Policy) error {
	if stateDir == "" {
		stateDir = DefaultStateDir()
	}
	if err := os.MkdirAll(stateDir, 0700); err != nil {
		return err
	}
	path := policyPath(stateDir)
	_ = SetFileImmutable(path, false)
	raw, err := json.MarshalIndent(p, "", "  ")
	if err != nil {
		return err
	}
	if err := os.WriteFile(path, raw, 0600); err != nil {
		return err
	}
	if p.Enabled && p.ImmutableFiles {
		_ = SetFileImmutable(path, true)
	}
	return nil
}

// WriteLease persists an uninstall/unlock lease.
func WriteLease(stateDir string, lease Lease) error {
	if stateDir == "" {
		stateDir = DefaultStateDir()
	}
	if err := os.MkdirAll(stateDir, 0700); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(lease, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(leasePath(stateDir), raw, 0600)
}

// HasValidLease returns true when a non-expired unlock/uninstall lease exists.
func HasValidLease(stateDir string, now time.Time) bool {
	if stateDir == "" {
		stateDir = DefaultStateDir()
	}
	raw, err := os.ReadFile(leasePath(stateDir))
	if err != nil {
		return false
	}
	var l Lease
	if err := json.Unmarshal(raw, &l); err != nil {
		return false
	}
	return l.ExpiresAt > now.Unix()
}

// VerifyTOTP validates a 6-digit RFC 6238 SHA1 TOTP code within ±windowSteps 30s steps.
func VerifyTOTP(secretB32, code string, now time.Time, windowSteps int) bool {
	code = strings.TrimSpace(code)
	if len(code) != 6 {
		return false
	}
	cleaned := strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(secretB32), " ", ""))
	key, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(cleaned)
	if err != nil || len(key) == 0 {
		return false
	}
	if windowSteps < 0 {
		windowSteps = 0
	}
	if windowSteps > 3 {
		windowSteps = 3
	}
	baseCounter := now.Unix() / 30
	for delta := -windowSteps; delta <= windowSteps; delta++ {
		c := baseCounter + int64(delta)
		if c < 0 {
			continue
		}
		var buf [8]byte
		binary.BigEndian.PutUint64(buf[:], uint64(c))
		mac := hmac.New(sha1.New, key)
		mac.Write(buf[:])
		sum := mac.Sum(nil)
		offset := sum[len(sum)-1] & 0x0f
		bin := (uint32(sum[offset]&0x7f) << 24) |
			(uint32(sum[offset+1]) << 16) |
			(uint32(sum[offset+2]) << 8) |
			uint32(sum[offset+3])
		expected := fmt.Sprintf("%06d", bin%1_000_000)
		if hmac.Equal([]byte(expected), []byte(code)) {
			return true
		}
	}
	return false
}

// VerifyCodeAndIssueLease checks a 2FA TOTP code (or emergency bcrypt code), enforces 5-try lockout,
// and on success writes a 10-minute uninstall.lease and releases OS immutable protection.
func VerifyCodeAndIssueLease(stateDir, code string, now time.Time) error {
	pol, err := LoadPolicy(stateDir)
	if err != nil {
		return err
	}
	if !pol.Enabled {
		return nil
	}
	if pol.LockedUntil > now.Unix() {
		rem := time.Unix(pol.LockedUntil, 0).Sub(now).Round(time.Second)
		return fmt.Errorf("卸载码输错次数过多，已锁定 %v", rem)
	}
	trimmed := strings.TrimSpace(code)
	ok := VerifyTOTP(pol.TOTPSecretB32, trimmed, now, pol.WindowSteps)
	if !ok && strings.TrimSpace(pol.EmergencyCodeHash) != "" {
		ok = bcrypt.CompareHashAndPassword([]byte(pol.EmergencyCodeHash), []byte(trimmed)) == nil
	}
	if !ok {
		pol.FailedAttempts++
		if pol.FailedAttempts >= MaxFailedAttempts {
			pol.LockedUntil = now.Add(LockoutDuration).Unix()
			pol.FailedAttempts = 0
		}
		_ = SavePolicy(stateDir, pol)
		return errors.New("2FA 动态码或应急恢复码校验失败")
	}
	pol.FailedAttempts = 0
	pol.LockedUntil = 0
	_ = SavePolicy(stateDir, pol)

	lease := Lease{
		Action:    "unlock",
		Nonce:     fmt.Sprintf("local-%d", now.UnixNano()),
		ExpiresAt: now.Add(DefaultLeaseTTL).Unix(),
		Reason:    "local-2fa-verified",
	}
	if err := WriteLease(stateDir, lease); err != nil {
		return err
	}
	ReleaseAllImmutable(stateDir)
	return nil
}

// CheckUninstallAllowed returns nil when uninstall is allowed (protection disabled, valid lease,
// or AURORAOPS_UNINSTALL_CODE env passes verification).
func CheckUninstallAllowed(stateDir string, now time.Time) error {
	pol, err := LoadPolicy(stateDir)
	if err != nil || !pol.Enabled {
		return nil
	}
	if HasValidLease(stateDir, now) {
		ReleaseAllImmutable(stateDir)
		return nil
	}
	if envCode := strings.TrimSpace(os.Getenv("AURORAOPS_UNINSTALL_CODE")); envCode != "" {
		if err := VerifyCodeAndIssueLease(stateDir, envCode, now); err == nil {
			return nil
		} else {
			return err
		}
	}
	return errors.New("AuroraOps 防卸载保护已开启：请通过控制台解除保护，或提供 6 位 2FA 动态码（AURORAOPS_UNINSTALL_CODE）")
}
