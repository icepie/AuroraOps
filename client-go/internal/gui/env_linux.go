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

// HasTrayHost reports whether the Linux desktop session has both a graphical
// display and a session D-Bus bus reachable for StatusNotifierItem/AppIndicator
// or X11 tray embedding.
func HasTrayHost() bool {
	if ok, _ := HasGUIEnvironment(); !ok {
		return false
	}
	if strings.TrimSpace(os.Getenv("DBUS_SESSION_BUS_ADDRESS")) != "" {
		return true
	}
	if runtimeDir := strings.TrimSpace(os.Getenv("XDG_RUNTIME_DIR")); runtimeDir != "" {
		if _, err := os.Stat(runtimeDir + "/bus"); err == nil {
			return true
		}
	}
	return strings.TrimSpace(os.Getenv("DISPLAY")) != ""
}
