//go:build !windows

package gui

// Adapted from icepie/rdev@02b1eda (internal/clientui/console_other.go).

func detachConsoleIfStandalone() {}
