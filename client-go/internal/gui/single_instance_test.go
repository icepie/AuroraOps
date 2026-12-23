//go:build !windows

package gui

import (
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func TestSingleInstanceGuardActivatesPrimary(t *testing.T) {
	sock := filepath.Join(t.TempDir(), "gui.sock")
	var activated atomic.Bool
	primary, alreadyRunning, err := AcquireSingleInstance(sock, func() {
		activated.Store(true)
	})
	if err != nil || alreadyRunning || primary == nil {
		t.Fatalf("expected primary instance to acquire lock, got already=%v err=%v", alreadyRunning, err)
	}
	defer primary.Close()

	secondary, alreadyRunning, err := AcquireSingleInstance(sock, nil)
	if err != nil || !alreadyRunning || secondary != nil {
		t.Fatalf("expected secondary instance to detect primary, got already=%v err=%v", alreadyRunning, err)
	}

	deadline := time.Now().Add(time.Second)
	for !activated.Load() && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if !activated.Load() {
		t.Fatalf("expected primary onActivate callback to fire")
	}
}
