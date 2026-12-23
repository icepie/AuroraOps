//go:build !linux

package tamper

// SetFileImmutable is a no-op on non-Linux platforms (Windows uses SCM DACL / NTFS ACL).
func SetFileImmutable(_ string, _ bool) error { return nil }

// ApplyAllImmutable is a no-op on non-Linux platforms.
func ApplyAllImmutable(_ string) {}

// ReleaseAllImmutable is a no-op on non-Linux platforms.
func ReleaseAllImmutable(_ string) {}
