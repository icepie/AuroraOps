//go:build unix

package ipc

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"slices"
	"syscall"
)

const TransportName = "unix-domain-socket"

func DefaultAddress() string {
	if run := os.Getenv("XDG_RUNTIME_DIR"); run != "" {
		return filepath.Join(run, "auroraops", "service.sock")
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
	var cred *syscall.Ucred
	var sockErr error
	if err := rawConn.Control(func(fd uintptr) {
		cred, sockErr = syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
	}); err != nil {
		return CallerIdentity{}, err
	}
	if sockErr != nil {
		return CallerIdentity{}, fmt.Errorf("read SO_PEERCRED: %w", sockErr)
	}
	peerUID := int(cred.Uid)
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
	if len(policy.AllowedWriteUIDs) > 0 && !slices.Contains(policy.AllowedWriteUIDs, peerUID) {
		writeAllowed = false
	}

	return CallerIdentity{
		UID:      peerUID,
		GID:      int(cred.Gid),
		PID:      int(cred.Pid),
		IsWriter: writeAllowed,
	}, nil
}
