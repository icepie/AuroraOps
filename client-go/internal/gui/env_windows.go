//go:build windows

package gui

// Adapted from icepie/rdev@02b1eda (internal/clientui/env_windows.go).

import (
	"os"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"
)

func HasGUIEnvironment() (bool, string) {
	if isSvc, err := svc.IsWindowsService(); err == nil && isSvc {
		return false, "running as Windows service (Session 0)"
	}
	var sessionID uint32
	if err := windows.ProcessIdToSessionId(windows.GetCurrentProcessId(), &sessionID); err == nil && sessionID == 0 {
		return false, "non-interactive Windows Session 0"
	}
	if strings.EqualFold(strings.TrimSpace(os.Getenv("CI")), "true") {
		return false, "CI environment"
	}
	return true, ""
}

// HasTrayHost reports whether the current Windows session is interactive and
// can host a notification-area tray icon.
func HasTrayHost() bool {
	ok, _ := HasGUIEnvironment()
	return ok
}

func detachConsoleIfStandalone() {
	kernel32 := windows.NewLazySystemDLL("kernel32.dll")
	getList := kernel32.NewProc("GetConsoleProcessList")
	freeConsole := kernel32.NewProc("FreeConsole")
	var pids [4]uint32
	r1, _, _ := getList.Call(uintptr(unsafe.Pointer(&pids[0])), uintptr(len(pids)))
	if r1 == 1 {
		_, _, _ = freeConsole.Call()
	}
}
