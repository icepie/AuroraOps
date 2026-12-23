//go:build windows

package desktop

import (
	"sync"
	"syscall"
)

const (
	esContinuous      = 0x80000000
	esSystemRequired  = 0x00000001
	esDisplayRequired = 0x00000002
)

var (
	kernel32Power               = syscall.NewLazyDLL("kernel32.dll")
	procSetThreadExecutionState = kernel32Power.NewProc("SetThreadExecutionState")
	procLockWorkStation         = user32.NewProc("LockWorkStation")
)

type PowerInhibitLease struct {
	mu     sync.Mutex
	active bool
}

func AcquirePowerInhibit(_ string) *PowerInhibitLease {
	r1, _, _ := procSetThreadExecutionState.Call(uintptr(esContinuous | esSystemRequired | esDisplayRequired))
	return &PowerInhibitLease{active: r1 != 0}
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
	l.mu.Unlock()
	_, _, _ = procSetThreadExecutionState.Call(uintptr(esContinuous))
}

func LockWorkstation() error {
	_, _, _ = procLockWorkStation.Call()
	return nil
}
