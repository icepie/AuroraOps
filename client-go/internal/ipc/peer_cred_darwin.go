//go:build darwin

package ipc

import (
	"fmt"

	"golang.org/x/sys/unix"
)

func readPeerCred(fd uintptr) (uid, gid, pid int, err error) {
	cred, err := unix.GetsockoptXucred(int(fd), unix.SOL_LOCAL, unix.LOCAL_PEERCRED)
	if err != nil {
		return 0, 0, 0, fmt.Errorf("read LOCAL_PEERCRED: %w", err)
	}
	gid = 0
	if cred.Ngroups > 0 {
		gid = int(cred.Groups[0])
	}
	peerPID, _ := unix.GetsockoptInt(int(fd), unix.SOL_LOCAL, unix.LOCAL_PEERPID)
	return int(cred.Uid), gid, peerPID, nil
}
