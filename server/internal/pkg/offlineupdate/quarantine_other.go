//go:build !linux

package offlineupdate

import (
	"crypto/ed25519"
	"errors"
	"io"
)

func Quarantine(string, io.Reader, ed25519.PublicKey, Options) (QuarantineReport, error) {
	return QuarantineReport{}, errors.New("local quarantine is supported only on Linux")
}

func checkDirectory(string) error { return errors.New("quarantine is supported only on Linux") }
