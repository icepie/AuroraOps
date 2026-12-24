//go:build linux && !android

package gui

// Adapted from icepie/rdev@02b1eda (internal/clientui/env_linux.go).

import (
	"context"
	"os"
	"strings"
	"time"

	"github.com/godbus/dbus/v5"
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

// HasTrayHost checks that a desktop panel can actually display this tray icon.
func HasTrayHost() bool {
	if ok, _ := HasGUIEnvironment(); !ok {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	conn, err := dbus.ConnectSessionBus(dbus.WithContext(ctx))
	if err != nil {
		return false
	}
	defer conn.Close()
	var available bool
	err = conn.BusObject().CallWithContext(
		ctx, "org.freedesktop.DBus.NameHasOwner", 0, "org.kde.StatusNotifierWatcher",
	).Store(&available)
	return err == nil && available
}
