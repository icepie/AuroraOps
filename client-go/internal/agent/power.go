package agent

import (
	"errors"
	"fmt"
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
		path, err := exec.LookPath("shutdown.exe")
		if err != nil {
			path = "shutdown"
		}
		if action == "reboot" {
			cmd = exec.Command(path, "/r", "/f", "/t", "3")
		} else {
			cmd = exec.Command(path, "/s", "/f", "/t", "3")
		}
	case "darwin":
		path, err := exec.LookPath("shutdown")
		if err != nil {
			return fmt.Errorf("shutdown binary unavailable: %w", err)
		}
		if action == "reboot" {
			cmd = exec.Command(path, "-r", "+0")
		} else {
			cmd = exec.Command(path, "-h", "+0")
		}
	default:
		// Linux / Kylin / UOS: try systemctl first, fallback to shutdown
		if path, err := exec.LookPath("systemctl"); err == nil {
			if action == "reboot" {
				cmd = exec.Command(path, "reboot")
			} else {
				cmd = exec.Command(path, "poweroff")
			}
		} else if path, err := exec.LookPath("shutdown"); err == nil {
			if action == "reboot" {
				cmd = exec.Command(path, "-r", "now")
			} else {
				cmd = exec.Command(path, "-h", "now")
			}
		} else {
			return errors.New("neither systemctl nor shutdown is available on this host")
		}
	}

	// Execute slightly asynchronously so the RPC ack frame reaches the server first.
	go func() {
		time.Sleep(500 * time.Millisecond)
		_ = cmd.Run()
	}()
	return nil
}
