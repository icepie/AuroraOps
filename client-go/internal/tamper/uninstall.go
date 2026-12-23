package tamper

import (
	"fmt"
	"os/exec"
	"runtime"
	"strings"
)

// LaunchDetachedSelfUninstall releases local protection and spawns a detached delayed uninstaller
// so the running agent can cleanly acknowledge the server RPC before being stopped and removed.
func LaunchDetachedSelfUninstall(stateDir string, purgeData bool) error {
	ReleaseAllImmutable(stateDir)

	if runtime.GOOS == "windows" {
		purgeCmd := ""
		if purgeData {
			purgeCmd = ` & rmdir /S /Q "C:\ProgramData\AuroraOps"`
		}
		script := fmt.Sprintf(
			`ping 127.0.0.1 -n 3 >nul & sc stop AuroraOpsAgent >nul 2>&1 & sc delete AuroraOpsAgent >nul 2>&1 & schtasks /Delete /TN AuroraOpsGoService /F >nul 2>&1 & schtasks /Delete /TN AuroraOpsGoGUI /F >nul 2>&1%s`,
			purgeCmd,
		)
		cmd := exec.Command("cmd", "/C", "start", "/B", "", "cmd", "/C", script)
		return cmd.Start()
	}

	// Linux: prefer systemd-run so the uninstaller runs outside auroraops-client/agent.service cgroup.
	var steps []string
	steps = append(steps, "sleep 2")
	steps = append(steps, "systemctl stop auroraops-agent.service auroraops-client.service 2>/dev/null || true")
	steps = append(steps, "systemctl disable auroraops-agent.service auroraops-client.service 2>/dev/null || true")
	if purgeData {
		steps = append(steps, "(dpkg --purge auroraops-client auroraops-client-rs 2>/dev/null || rpm -e auroraops-client auroraops-client-rs 2>/dev/null || true)")
		steps = append(steps, "rm -rf /var/lib/auroraops-system /var/lib/auroraops-system-rs /var/lib/auroraops /etc/auroraops")
	} else {
		steps = append(steps, "(dpkg -r auroraops-client auroraops-client-rs 2>/dev/null || rpm -e auroraops-client auroraops-client-rs 2>/dev/null || true)")
	}
	steps = append(steps, "rm -f /usr/local/bin/auroraops-client /usr/local/bin/auroraops-client-rs /etc/systemd/system/auroraops-agent.service /etc/xdg/autostart/auroraops-client.desktop")
	steps = append(steps, "systemctl daemon-reload 2>/dev/null || true")
	shellCmd := strings.Join(steps, "; ")

	if sr, err := exec.LookPath("systemd-run"); err == nil {
		cmd := exec.Command(sr, "--unit=auroraops-self-uninstall", "--collect", "/bin/sh", "-c", shellCmd)
		if err := cmd.Start(); err == nil {
			return nil
		}
	}
	cmd := exec.Command("/bin/sh", "-c", "nohup /bin/sh -c '"+strings.ReplaceAll(shellCmd, "'", "'\"'\"'")+"' >/dev/null 2>&1 &")
	return cmd.Start()
}
