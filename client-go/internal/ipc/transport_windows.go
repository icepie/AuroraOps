//go:build windows

package ipc

import (
	"context"
	"errors"
	"fmt"
	"net"
	"strings"

	"github.com/Microsoft/go-winio"
	"golang.org/x/sys/windows"
)

const TransportName = "windows-named-pipe"
const WindowsMachineAddress = `\\.\pipe\AuroraOpsMachineServiceV1`

const (
	pipeClientRights       = windows.FILE_GENERIC_READ | windows.FILE_WRITE_DATA
	fileCreatePipeInstance = 0x0004 // FILE_APPEND_DATA on a file handle
)

func DefaultAddress() string {
	return `\\.\pipe\AuroraOpsServiceV1`
}

func namedPipeDescriptor(addr string, policy AccessPolicy) (string, error) {
	if !strings.HasPrefix(strings.ToLower(addr), `\\.\pipe\`) {
		return "", errors.New("IPC requires a local named pipe")
	}
	if !strings.EqualFold(addr, WindowsMachineAddress) {
		if policy.WindowsOperatorSID != "" {
			return "", errors.New("SCM operator policy applies only to the machine service pipe")
		}
		return "D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GA;;;OW)", nil
	}

	if policy.WindowsOperatorSID == "" {
		return "", errors.New("machine service requires an explicitly approved Windows operator")
	}
	operator, err := windows.StringToSid(policy.WindowsOperatorSID)
	if err != nil {
		return "", errors.New("invalid machine service operator SID")
	}
	// The Win32 transport also rejects remote clients. The explicit local user
	// can exchange messages, but may not create pipe instances or change ACL.
	return fmt.Sprintf("O:SYD:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;0x%x;;;%s)", pipeClientRights, operator.String()), nil
}

func listenLocal(addr string, policy AccessPolicy) (net.Listener, error) {
	descriptor, err := namedPipeDescriptor(addr, policy)
	if err != nil {
		return nil, err
	}
	return winio.ListenPipe(addr, &winio.PipeConfig{
		SecurityDescriptor: descriptor,
		MessageMode:        false,
		InputBufferSize:    65536,
		OutputBufferSize:   65536,
	})
}

func cleanupLocalAddr(_ string) {}

func dialLocal(ctx context.Context, addr string) (net.Conn, error) {
	if !strings.HasPrefix(strings.ToLower(addr), `\\.\pipe\`) {
		return nil, errors.New("IPC requires a local named pipe")
	}
	if !strings.EqualFold(addr, WindowsMachineAddress) {
		return winio.DialPipeContext(ctx, addr)
	}

	// Do not transmit a registration code, password or file name to a local
	// process that pre-created our well-known address. Check the owner on the
	// connected handle itself before the request is written.
	conn, err := winio.DialPipeAccess(ctx, addr, pipeClientRights)
	if err != nil {
		return nil, err
	}
	handle, ok := conn.(interface{ Fd() uintptr })
	if !ok {
		_ = conn.Close()
		return nil, errors.New("cannot identify the machine service pipe")
	}
	sd, err := windows.GetSecurityInfo(windows.Handle(handle.Fd()), windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION)
	if err != nil {
		_ = conn.Close()
		return nil, errors.New("cannot verify machine service identity")
	}
	owner, _, err := sd.Owner()
	if err != nil || owner == nil || !owner.IsWellKnown(windows.WinLocalSystemSid) {
		_ = conn.Close()
		return nil, errors.New("named pipe is not owned by the Windows machine service")
	}
	return conn, nil
}

func inspectPeer(_ net.Conn, _ AccessPolicy) (CallerIdentity, error) {
	// Each permitted SID was granted precisely the message-level IPC operations.
	// No identity is conferred by any fields chosen by the desktop caller.
	return CallerIdentity{IsWriter: true}, nil
}
