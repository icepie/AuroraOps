//go:build linux

package ipc

import (
	"fmt"
	"syscall"
)

func readPeerCred(fd uintptr) (uid, gid, pid int, err error) {
	cred, err := syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
	if err != nil {
		return 0, 0, 0, fmt.Errorf("read SO_PEERCRED: %w", err)
	}
	return int(cred.Uid), int(cred.Gid), int(cred.Pid), nil
}
