//go:build linux

package offlineupdate

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"syscall"
)

const (
	pendingName  = ".pending.aoupdate"
	verifiedName = "verified.aoupdate"
)

// Quarantine copies an entire archive into a single private local slot and
// verifies those same bytes before publishing the slot. dir must be a trusted
// operator-selected directory, outside web roots, owned by the effective UID.
// This is write-once for this operation, not protection from the owner or root.
func Quarantine(dir string, source io.Reader, key ed25519.PublicKey, options Options) (out QuarantineReport, err error) {
	if !filepath.IsAbs(dir) {
		return out, errors.New("quarantine requires an absolute operator-selected directory")
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return out, err
	}
	defer root.Close()
	directory, err := root.Open(".")
	if err != nil {
		return out, err
	}
	defer directory.Close()
	if err := validateDirectory(directory); err != nil {
		return out, err
	}
	if _, err := root.Lstat(verifiedName); err == nil {
		return out, ErrQuarantineOccupied
	} else if !errors.Is(err, fs.ErrNotExist) {
		return out, err
	}
	write, err := root.OpenFile(pendingName, os.O_RDWR|os.O_CREATE|os.O_EXCL, 0600)
	if errors.Is(err, fs.ErrExist) {
		return out, ErrQuarantineOccupied
	}
	if err != nil {
		return out, err
	}
	defer func() {
		_ = write.Close()
		if cleanup := root.Remove(pendingName); cleanup != nil {
			err = errors.Join(err, fmt.Errorf("quarantine pending cleanup: %w", cleanup))
			out = QuarantineReport{}
		}
		if syncErr := directory.Sync(); syncErr != nil {
			err = errors.Join(err, fmt.Errorf("quarantine directory sync: %w", syncErr))
			out = QuarantineReport{}
		}
	}()
	// A publisher may have completed between the first lookup and our lock.
	if _, err := root.Lstat(verifiedName); err == nil {
		return out, ErrQuarantineOccupied
	} else if !errors.Is(err, fs.ErrNotExist) {
		return out, err
	}
	// Do not write even one extra byte when rejecting an oversized stream.
	n, err := io.Copy(write, io.LimitReader(source, MaxArchiveBytes))
	if err != nil {
		return out, err
	}
	if n == MaxArchiveBytes {
		extra, readErr := io.CopyN(io.Discard, source, 1)
		if extra != 0 {
			return out, errors.New("quarantine archive exceeds size limit")
		}
		if !errors.Is(readErr, io.EOF) {
			return out, readErr
		}
	}
	if err = write.Chmod(0400); err != nil {
		return out, err
	}
	if err = write.Sync(); err != nil {
		return out, err
	}
	original, err := write.Stat()
	if err != nil {
		return out, err
	}
	if err = write.Close(); err != nil {
		return out, err
	}
	frozen, err := root.Open(pendingName)
	if err != nil {
		return out, err
	}
	defer frozen.Close()
	observed, err := frozen.Stat()
	if err != nil {
		return out, err
	}
	if !os.SameFile(original, observed) || !observed.Mode().IsRegular() || observed.Mode().Perm() != 0400 || observed.Size() != n {
		return out, errors.New("quarantine file changed before verification")
	}
	report, err := Verify(frozen, n, key, options)
	if err != nil {
		return out, err
	}
	digest := sha256.New()
	if _, err := io.Copy(digest, io.NewSectionReader(frozen, 0, n)); err != nil {
		return out, err
	}
	if err := root.Link(pendingName, verifiedName); errors.Is(err, fs.ErrExist) {
		return out, ErrQuarantineOccupied
	} else if err != nil {
		return out, err
	}
	report.Mode = "quarantined-only"
	return QuarantineReport{Report: report, ArchiveSHA256: hex.EncodeToString(digest.Sum(nil)), ArchiveBytes: n}, nil
}

func checkDirectory(dir string) error {
	file, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer file.Close()
	return validateDirectory(file)
}

func validateDirectory(directory *os.File) error {
	info, err := directory.Stat()
	if err != nil {
		return err
	}
	owner, ok := info.Sys().(*syscall.Stat_t)
	if !info.IsDir() || info.Mode().Perm() != 0700 || !ok || int(owner.Uid) != os.Geteuid() {
		return errors.New("quarantine requires a directory owned by the effective UID with mode 0700")
	}
	return nil
}
