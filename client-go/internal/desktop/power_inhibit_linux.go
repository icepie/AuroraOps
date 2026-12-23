//go:build linux

package desktop

import (
	"context"
	"os/exec"
	"sync"
	"time"
)

// PowerInhibitLease holds an active display/sleep inhibition lock until Release.
type PowerInhibitLease struct {
	mu      sync.Mutex
	cancel  context.CancelFunc
	cmd     *exec.Cmd
	active  bool
}

// AcquirePowerInhibit prevents screen blanking and idle suspend while a remote
// desktop assistance session is active. Returns a lease whose Release() is safe
// to call multiple times.
func AcquirePowerInhibit(reason string) *PowerInhibitLease {
	if reason == "" {
		reason = "AuroraOps remote desktop session"
	}
	path, err := exec.LookPath("systemd-inhibit")
	if err != nil {
		return &PowerInhibitLease{}
	}
	ctx, cancel := context.WithCancel(context.Background())
	cmd := exec.CommandContext(
		ctx,
		path,
		"--what=idle:sleep",
		"--who=AuroraOps",
		"--why="+reason,
		"--mode=block",
		"sleep",
		"infinity",
	)
	if err := cmd.Start(); err != nil {
		cancel()
		return &PowerInhibitLease{}
	}
	return &PowerInhibitLease{
		cancel: cancel,
		cmd:    cmd,
		active: true,
	}
}

func (l *PowerInhibitLease) Active() bool {
	if l == nil {
		return false
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.active
}

func (l *PowerInhibitLease) Release() {
	if l == nil {
		return
	}
	l.mu.Lock()
	if !l.active {
		l.mu.Unlock()
		return
	}
	l.active = false
	cancel := l.cancel
	cmd := l.cmd
	l.cancel = nil
	l.cmd = nil
	l.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	if cmd != nil {
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
		_ = cmd.Wait()
	}
}

// LockWorkstation locks the active Linux desktop session (best effort).
func LockWorkstation() error {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if path, err := exec.LookPath("loginctl"); err == nil {
		if err := exec.CommandContext(ctx, path, "lock-session").Run(); err == nil {
			return nil
		}
	}
	if path, err := exec.LookPath("xdg-screensaver"); err == nil {
		return exec.CommandContext(ctx, path, "lock").Run()
	}
	return nil
}
