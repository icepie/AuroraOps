//go:build windows

package gui

import (
	"fmt"
	"os"
	"path/filepath"
)

type SingleInstanceGuard struct{}

func DefaultSingleInstanceSocketPath() string {
	return filepath.Join(os.TempDir(), fmt.Sprintf("auroraops-gui-%d.lock", os.Getpid()))
}

func AcquireSingleInstance(_ string, _ func()) (*SingleInstanceGuard, bool, error) {
	return &SingleInstanceGuard{}, false, nil
}

func (g *SingleInstanceGuard) Close() {}
