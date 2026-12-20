package state_test

import (
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"auroraops-client/internal/state"
	"github.com/google/uuid"
)

func TestUUIDv4AtomicCreationConcurrentAndRestartPersistence(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "state")

	const workers = 10
	ids := make([]string, workers)
	errs := make([]error, workers)
	var wg sync.WaitGroup
	wg.Add(workers)
	for i := 0; i < workers; i++ {
		go func(idx int) {
			defer wg.Done()
			st, err := state.Open(dir)
			if err != nil {
				errs[idx] = err
				return
			}
			ids[idx] = st.Snapshot().DeviceUUID
		}(i)
	}
	wg.Wait()

	for i, err := range errs {
		if err != nil {
			t.Fatalf("worker %d failed: %v", i, err)
		}
	}
	first := ids[0]
	parsed, err := uuid.Parse(first)
	if err != nil || parsed.Version() != 4 || parsed.Variant() != uuid.RFC4122 {
		t.Fatalf("expected RFC 9562 UUIDv4, got %q (err=%v)", first, err)
	}
	for i := 1; i < workers; i++ {
		if ids[i] != first {
			t.Fatalf("concurrent open produced mismatched UUIDs: %q vs %q", first, ids[i])
		}
	}

	// Reopen must preserve the exact same UUIDv4.
	reopened, err := state.Open(dir)
	if err != nil {
		t.Fatalf("reopen failed: %v", err)
	}
	if reopened.Snapshot().DeviceUUID != first {
		t.Fatalf("UUID changed across restart: %q -> %q", first, reopened.Snapshot().DeviceUUID)
	}
}

func TestCorruptStateFailsLoudlyWithoutSilentRegeneration(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "corrupt")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "machine-state.json"), []byte("{not-json"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := state.Open(dir); !errors.Is(err, state.ErrCorruptState) {
		t.Fatalf("expected ErrCorruptState on invalid JSON, got %v", err)
	}

	// Non-v4 UUID (v1) must also fail loudly.
	if err := os.WriteFile(filepath.Join(dir, "machine-state.json"), []byte(`{"schemaVersion":1,"deviceUuid":"6ba7b810-9dad-11d1-80b4-00c04fd430c8"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := state.Open(dir); !errors.Is(err, state.ErrCorruptState) {
		t.Fatalf("expected ErrCorruptState on non-v4 UUID, got %v", err)
	}
}

func TestDevicePasswordRateLimitAndDiagnosticsQueue(t *testing.T) {
	st, err := state.Open(filepath.Join(t.TempDir(), "pwd"))
	if err != nil {
		t.Fatal(err)
	}
	if err := st.SetDevicePassword("StrongPass123!"); err != nil {
		t.Fatalf("set password: %v", err)
	}
	if err := st.VerifyDevicePassword("StrongPass123!"); err != nil {
		t.Fatalf("verify valid password: %v", err)
	}
	for i := 0; i < state.MaxPasswordFailures; i++ {
		if err := st.VerifyDevicePassword("wrong-pass"); !errors.Is(err, state.ErrDevicePasswordWrong) {
			t.Fatalf("attempt %d: expected ErrDevicePasswordWrong, got %v", i+1, err)
		}
	}
	// Next attempt (even with right password) must be rate-limited.
	if err := st.VerifyDevicePassword("StrongPass123!"); !errors.Is(err, state.ErrPasswordRateLimited) {
		t.Fatalf("expected ErrPasswordRateLimited, got %v", err)
	}

	// Offline diagnostics queue and selective ack.
	e1, err := st.EnqueueDiagnostic("info", "test", "msg-1", nil)
	if err != nil {
		t.Fatal(err)
	}
	e2, err := st.EnqueueDiagnostic("warn", "test", "msg-2", nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(st.Snapshot().PendingDiagnostics) != 2 {
		t.Fatalf("expected 2 pending events")
	}
	if err := st.AckDiagnostics([]string{e1.EventID}); err != nil {
		t.Fatal(err)
	}
	rem := st.Snapshot().PendingDiagnostics
	if len(rem) != 1 || rem[0].EventID != e2.EventID {
		t.Fatalf("expected only e2 remaining, got %+v", rem)
	}
}

func TestChangeDevicePasswordAtomicAndPreservesBinding(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "chg-pwd")
	st, err := state.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	origUUID := st.Snapshot().DeviceUUID
	if err := st.SaveEnrollment("https://127.0.0.1:8443", "", 77, "node-a", "lab", "enrolled", 1, map[string]any{"k": "v"}, "cred-keep-me", "OldPass#123"); err != nil {
		t.Fatalf("save enrollment: %v", err)
	}

	// Mismatched confirmation and wrong old password must fail.
	if err := st.ChangeDevicePassword("OldPass#123", "NewPass#456", "Mismatch#456"); err == nil {
		t.Fatal("expected confirmation mismatch to fail")
	}
	if err := st.ChangeDevicePassword("WrongOld", "NewPass#456", "NewPass#456"); !errors.Is(err, state.ErrDevicePasswordWrong) {
		t.Fatalf("expected ErrDevicePasswordWrong, got %v", err)
	}

	// Valid change must invalidate old password immediately and keep binding/credential intact.
	if err := st.ChangeDevicePassword("OldPass#123", "NewPass#456", "NewPass#456"); err != nil {
		t.Fatalf("change password failed: %v", err)
	}
	if err := st.VerifyDevicePassword("OldPass#123"); !errors.Is(err, state.ErrDevicePasswordWrong) {
		t.Fatalf("expected old password to be immediately invalidated, got %v", err)
	}
	if err := st.VerifyDevicePassword("NewPass#456"); err != nil {
		t.Fatalf("expected new password to succeed: %v", err)
	}

	reopened, err := state.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	snap := reopened.Snapshot()
	if snap.DeviceUUID != origUUID || snap.DeviceID != 77 || !snap.Enrolled || snap.DeviceCredential != "cred-keep-me" {
		t.Fatalf("password change mutated enrollment/credential state: %+v", snap)
	}
	if err := reopened.VerifyDevicePassword("NewPass#456"); err != nil {
		t.Fatalf("new password did not persist across reopen: %v", err)
	}
}
