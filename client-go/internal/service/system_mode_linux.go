//go:build linux

package service

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"auroraops-client/internal/ipc"
	"golang.org/x/sys/unix"
)

const systemRoot = "/var/lib/auroraops-system"
const systemRuntime = "/run/auroraops-system"
const systemConfigPath = "/etc/auroraops-system"

type systemSettings struct {
	ApprovedOrigin string `json:"approvedOrigin"`
	OperatorUID    int    `json:"operatorUid"`
}

// NewSystemDaemon supplies all privileged paths and fails closed when policy is
// absent, invalid, or modifiable by a non-root local user.
func NewSystemDaemon(version string) (*Daemon, error) {
	if os.Geteuid() != 0 {
		return nil, errors.New("system-service must be started by Linux systemd as root")
	}
	if err := trustedDirectory(systemRoot, 0700); err != nil {
		return nil, err
	}
	if err := trustedDirectory(systemRuntime, 0750); err != nil {
		return nil, err
	}
	settings, err := loadSystemSettings(systemConfigPath)
	if err != nil {
		return nil, err
	}
	cfg := Config{
		StateDir: systemRoot,
		IPCAddr:  filepath.Join(systemRuntime, "service.sock"),
		Version:  version, CoreName: "go", GUIName: "mygo",
		AccessPolicy:    ipc.AccessPolicy{RequireSameUID: true},
		linuxSystemMode: true, ApprovedMachineOrigin: settings.ApprovedOrigin,
	}
	if settings.OperatorUID > 0 {
		cfg.AccessPolicy.AllowedReadUIDs = []int{settings.OperatorUID}
		// Keep root eligible for local maintenance alongside the named operator.
		cfg.AccessPolicy.AllowedWriteUIDs = []int{0, settings.OperatorUID}
	}
	return New(cfg)
}

func trustedDirectory(dir string, mode os.FileMode) error {
	var st unix.Stat_t
	if err := unix.Lstat(dir, &st); err != nil {
		return err
	}
	if st.Mode&unix.S_IFMT != unix.S_IFDIR || st.Uid != 0 || st.Mode&07777 != uint32(mode) {
		return fmt.Errorf("unsafe root-owned daemon directory: %s", dir)
	}
	return nil
}
func openRootConfig(path string, mode uint32) (*os.File, error) {
	fd, err := unix.Open(path, unix.O_RDONLY|unix.O_CLOEXEC|unix.O_NOFOLLOW|unix.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	f := os.NewFile(uintptr(fd), path)
	var st unix.Stat_t
	if err := unix.Fstat(fd, &st); err != nil {
		f.Close()
		return nil, err
	}
	if st.Mode&unix.S_IFMT != unix.S_IFREG || st.Uid != 0 || st.Mode&07777 != mode || st.Size > 256*1024 {
		f.Close()
		return nil, errors.New("system daemon configuration must be root-owned and private")
	}
	return f, nil
}
func loadSystemSettings(dir string) (systemSettings, error) {
	var s systemSettings
	if err := trustedDirectory(dir, 0700); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return s, nil
		}
		return s, err
	}
	f, err := openRootConfig(filepath.Join(dir, "settings.json"), 0600)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return s, nil
		}
		return s, err
	}
	defer f.Close()
	dec := json.NewDecoder(io.LimitReader(f, 256*1024+1))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&s); err != nil {
		return s, errors.New("invalid system daemon configuration")
	}
	if err := dec.Decode(new(any)); err != io.EOF {
		return s, errors.New("unexpected trailing system daemon configuration")
	}
	if s.OperatorUID < 0 || uint64(s.OperatorUID) >= uint64(^uint32(0)) {
		return s, errors.New("invalid operator UID")
	}
	if s.ApprovedOrigin != "" {
		s.ApprovedOrigin, err = machineHTTPSOrigin(s.ApprovedOrigin)
		if err != nil {
			return s, err
		}
	}
	return s, nil
}
