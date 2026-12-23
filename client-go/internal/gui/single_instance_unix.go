//go:build !windows

package gui

import (
	"bufio"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// SingleInstanceGuard ensures only one desktop GUI process runs per user
// session. If a second instance starts, it notifies the primary instance to
// activate/raise its window and reports alreadyRunning=true.
type SingleInstanceGuard struct {
	sockPath string
	listener net.Listener
}

func DefaultSingleInstanceSocketPath() string {
	if runtimeDir := strings.TrimSpace(os.Getenv("XDG_RUNTIME_DIR")); runtimeDir != "" {
		return filepath.Join(runtimeDir, "auroraops-gui-instance.sock")
	}
	return filepath.Join(os.TempDir(), fmt.Sprintf("auroraops-gui-%d.sock", os.Getuid()))
}

// AcquireSingleInstance tries to claim the per-user GUI instance socket.
// When another instance is already running, it sends an "ACTIVATE\n" signal
// and returns (nil, true, nil).
func AcquireSingleInstance(sockPath string, onActivate func()) (*SingleInstanceGuard, bool, error) {
	if sockPath == "" {
		sockPath = DefaultSingleInstanceSocketPath()
	}
	if conn, err := net.DialTimeout("unix", sockPath, 300*time.Millisecond); err == nil {
		_, _ = conn.Write([]byte("ACTIVATE\n"))
		_ = conn.Close()
		return nil, true, nil
	}
	// Remove stale socket file if previous GUI exited abruptly.
	_ = os.Remove(sockPath)
	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		return nil, false, err
	}
	_ = os.Chmod(sockPath, 0600)

	guard := &SingleInstanceGuard{sockPath: sockPath, listener: ln}
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				_ = c.SetReadDeadline(time.Now().Add(500 * time.Millisecond))
				line, _ := bufio.NewReader(c).ReadString('\n')
				if strings.TrimSpace(line) == "ACTIVATE" && onActivate != nil {
					onActivate()
				}
			}(conn)
		}
	}()
	return guard, false, nil
}

func (g *SingleInstanceGuard) Close() {
	if g == nil {
		return
	}
	if g.listener != nil {
		_ = g.listener.Close()
	}
	if g.sockPath != "" {
		_ = os.Remove(g.sockPath)
	}
}
