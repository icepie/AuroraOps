package agent

import (
	"errors"
	"os/exec"
	"runtime"
	"strings"
	"time"
)

func schedulePowerAction(action string) error {
	action = strings.ToLower(strings.TrimSpace(action))
	if action != "reboot" && action != "shutdown" {
		return errors.New("unsupported power action")
	}

	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		if action == "reboot" {
			cmd = exec.Command("shutdown", "/r", "/t", "3")
		} else {
			cmd = exec.Command("shutdown", "/s", "/t", "3")
		}
	case "darwin":
		if action == "reboot" {
			cmd = exec.Command("shutdown", "-r", "+0")
		} else {
			cmd = exec.Command("shutdown", "-h", "+0")
		}
	default:
		// Linux / Kylin / UOS: try systemctl first, fallback to shutdown
		if path, err := exec.LookPath("systemctl"); err == nil {
			if action == "reboot" {
				cmd = exec.Command(path, "reboot")
			} else {
				cmd = exec.Command(path, "poweroff")
			}
		} else if action == "reboot" {
			cmd = exec.Command("shutdown", "-r", "now")
		} else {
			cmd = exec.Command("shutdown", "-h", "now")
		}
	}

	// Execute slightly asynchronously so the RPC ack frame reaches the server first.
	go func() {
		time.Sleep(500 * time.Millisecond)
		_ = cmd.Run()
	}()
	return nil
}
