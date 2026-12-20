//go:build windows

package ipc

import (
	"context"
	"net"

	"github.com/Microsoft/go-winio"
)

const TransportName = "windows-named-pipe"

func DefaultAddress() string {
	return `\\.\pipe\AuroraOpsServiceV1`
}

func listenLocal(addr string) (net.Listener, error) {
	// Restrict pipe DACL to SYSTEM, Builtin Administrators, and Interactive Owner (local only).
	cfg := &winio.PipeConfig{
		SecurityDescriptor: "D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GA;;;OW)",
		MessageMode:        false,
		InputBufferSize:    65536,
		OutputBufferSize:   65536,
	}
	return winio.ListenPipe(addr, cfg)
}

func cleanupLocalAddr(_ string) {}

func dialLocal(ctx context.Context, addr string) (net.Conn, error) {
	return winio.DialPipeContext(ctx, addr)
}

func inspectPeer(_ net.Conn, _ AccessPolicy) (CallerIdentity, error) {
	// Pipe DACL enforces local SYSTEM/Administrators/Owner access on Windows.
	return CallerIdentity{
		UID:      0,
		GID:      0,
		PID:      0,
		IsWriter: true,
	}, nil
}
