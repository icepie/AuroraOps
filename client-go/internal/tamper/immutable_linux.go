//go:build linux

package tamper

import (
	"os"
	"syscall"
	"unsafe"
)

const (
	fsIOCGetFlags  = 0x80086601
	fsIOCSetFlags  = 0x40086602
	fsImmutableBit = 0x00000010 // FS_IMMUTABLE_FL (chattr +i)
)

// ProtectedPaths lists the core Linux files guarded by FS_IMMUTABLE_FL when tamper protection is active.
func ProtectedPaths(stateDir string) []string {
	paths := []string{
		"/usr/local/bin/auroraops-client",
		"/usr/libexec/auroraops/client",
		"/usr/libexec/auroraops/service",
		"/etc/systemd/system/auroraops-agent.service",
		"/usr/lib/systemd/system/auroraops-client.service",
	}
	if stateDir != "" {
		paths = append(paths, policyPath(stateDir))
	}
	return paths
}

// SetFileImmutable toggles FS_IMMUTABLE_FL via native Linux ioctl (no external chattr binary required).
// Gracefully ignores filesystems that do not support immutable flags (ENOTTY/EOPNOTSUPP) or missing files.
func SetFileImmutable(path string, enable bool) error {
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()

	var flags int
	_, _, errno := syscall.Syscall(syscall.SYS_IOCTL, f.Fd(), uintptr(fsIOCGetFlags), uintptr(unsafe.Pointer(&flags)))
	if errno != 0 {
		if errno == syscall.ENOTTY || errno == syscall.EOPNOTSUPP || errno == syscall.EINVAL {
			return nil
		}
		return errno
	}
	if enable {
		flags |= fsImmutableBit
	} else {
		flags &^= fsImmutableBit
	}
	_, _, errno = syscall.Syscall(syscall.SYS_IOCTL, f.Fd(), uintptr(fsIOCSetFlags), uintptr(unsafe.Pointer(&flags)))
	if errno != 0 {
		if errno == syscall.ENOTTY || errno == syscall.EOPNOTSUPP || errno == syscall.EINVAL {
			return nil
		}
		return errno
	}
	return nil
}

// ApplyAllImmutable sets FS_IMMUTABLE_FL on all existing protected files.
func ApplyAllImmutable(stateDir string) {
	for _, p := range ProtectedPaths(stateDir) {
		_ = SetFileImmutable(p, true)
	}
}

// ReleaseAllImmutable clears FS_IMMUTABLE_FL on all existing protected files.
func ReleaseAllImmutable(stateDir string) {
	for _, p := range ProtectedPaths(stateDir) {
		_ = SetFileImmutable(p, false)
	}
}
