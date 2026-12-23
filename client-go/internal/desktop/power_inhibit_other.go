//go:build !linux && !windows

package desktop

type PowerInhibitLease struct{}

func AcquirePowerInhibit(_ string) *PowerInhibitLease { return &PowerInhibitLease{} }
func (l *PowerInhibitLease) Active() bool             { return false }
func (l *PowerInhibitLease) Release()                 {}
func LockWorkstation() error                          { return nil }
