//go:build !linux

package service

import "errors"

func NewSystemDaemon(_ string) (*Daemon, error) {
	return nil, errors.New("system-service is Linux only")
}
