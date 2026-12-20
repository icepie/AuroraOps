//go:build linux && !android

package gui

// Adapted from icepie/rdev@02b1eda (internal/clientui/env_linux.go).

import (
	"os"
	"strings"
)

func HasGUIEnvironment() (bool, string) {
	if strings.TrimSpace(os.Getenv("WAYLAND_DISPLAY")) != "" {
		return true, ""
	}
	if strings.TrimSpace(os.Getenv("DISPLAY")) != "" {
		return true, ""
	}
	return false, "no DISPLAY or WAYLAND_DISPLAY environment variable"
}
