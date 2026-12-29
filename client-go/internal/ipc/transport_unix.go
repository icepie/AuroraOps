//go:build unix

package ipc

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"slices"
)

const TransportName = "unix-domain-socket"

func DefaultAddress() string {
	if run := os.Getenv("XDG_RUNTIME_DIR"); run != "" {
		return filepath.Join(run, "auroraops", "service.sock")
	}
	if runtime.GOOS == "darwin" {
		return filepath.Join(os.TempDir(), "auroraops", "service.sock")
	}
	return "/run/auroraops/service.sock"
}

func listenLocal(addr string, _ AccessPolicy) (net.Listener, error) {
	if err := os.MkdirAll(filepath.Dir(addr), 0o750); err != nil {
		return nil, fmt.Errorf("create ipc socket dir: %w", err)
	}
	_ = os.Remove(addr)
	ln, err := net.Listen("unix", addr)
	if err != nil {
		return nil, err
	}
	if err := os.Chmod(addr, 0o660); err != nil {
		_ = ln.Close()
		return nil, err
	}
	return ln, nil
}

func cleanupLocalAddr(addr string) {
	_ = os.Remove(addr)
}

func dialLocal(ctx context.Context, addr string) (net.Conn, error) {
	var d net.Dialer
	return d.DialContext(ctx, "unix", addr)
}

func inspectPeer(conn net.Conn, policy AccessPolicy) (CallerIdentity, error) {
	uc, ok := conn.(*net.UnixConn)
	if !ok {
		return CallerIdentity{}, errors.New("expected unix domain socket connection")
	}
	rawConn, err := uc.SyscallConn()
	if err != nil {
		return CallerIdentity{}, err
	}
	var peerUID, peerGID, peerPID int
	var sockErr error
	if err := rawConn.Control(func(fd uintptr) {
		peerUID, peerGID, peerPID, sockErr = readPeerCred(fd)
	}); err != nil {
		return CallerIdentity{}, err
	}
	if sockErr != nil {
		return CallerIdentity{}, sockErr
	}
	selfUID := os.Geteuid()

	readAllowed := peerUID == 0 || peerUID == selfUID || slices.Contains(policy.AllowedReadUIDs, peerUID)
	if !readAllowed && len(policy.AllowedReadUIDs) == 0 && !policy.RequireSameUID {
		// Standard desktop read access when explicitly configured open to group.
		readAllowed = true
	}
	if !readAllowed {
		return CallerIdentity{}, fmt.Errorf("peer uid %d denied IPC access", peerUID)
	}
	writeAllowed := peerUID == 0 || peerUID == selfUID || slices.Contains(policy.AllowedWriteUIDs, peerUID)
	if !writeAllowed && policy.AllowLocalDesktopWriters && len(policy.AllowedWriteUIDs) == 0 && !policy.RequireSameUID && peerUID >= 1000 {
		writeAllowed = true
	}
	if len(policy.AllowedWriteUIDs) > 0 && !slices.Contains(policy.AllowedWriteUIDs, peerUID) {
		writeAllowed = false
	}

	return CallerIdentity{
		UID:      peerUID,
		GID:      peerGID,
		PID:      peerPID,
		IsWriter: writeAllowed,
	}, nil
}
