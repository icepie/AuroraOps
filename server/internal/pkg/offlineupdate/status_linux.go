//go:build linux

package offlineupdate

import (
	"context"
	"errors"
	"io"
	"io/fs"
	"os"
	"strconv"
	"syscall"
)

var errUnsafeStagedSlot = errors.New("staged offline package is not safe to inspect")

func (h *HTTPHandler) verifyStagedSlot(ctx context.Context) (StagedStatus, error) {
	root, err := os.OpenRoot(h.directory)
	if err != nil {
		return StagedStatus{}, err
	}
	defer root.Close()
	d, err := root.Open(".")
	if err != nil {
		return StagedStatus{}, err
	}
	defer d.Close()
	if err := validateDirectory(d); err != nil {
		return StagedStatus{}, err
	}
	openedDir, err := d.Stat()
	if err != nil || h.directoryIdentity == nil || !os.SameFile(openedDir, h.directoryIdentity) {
		return StagedStatus{}, errUnsafeStagedSlot
	}
	before, err := root.Lstat(verifiedName)
	if errors.Is(err, fs.ErrNotExist) {
		return StagedStatus{State: "missing"}, nil
	}
	if err != nil || !safeStagedInfo(before) {
		return StagedStatus{}, errUnsafeStagedSlot
	}
	// The literal leaf must not follow symlinks. Nonblocking avoids waiting on a
	// non-regular file even if an operator changes the slot during inspection.
	f, err := root.OpenFile(verifiedName, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return StagedStatus{}, err
	}
	defer f.Close()
	opened, err := f.Stat()
	if err != nil || !sameStagedFile(before, opened) {
		return StagedStatus{}, errUnsafeStagedSlot
	}
	section := io.NewSectionReader(f, 0, opened.Size())
	bounded := &statusReaderAt{ctx: ctx, r: section, remaining: 2 * MaxArchiveBytes}
	report, err := Verify(bounded, opened.Size(), h.key, h.options)
	if err != nil {
		return StagedStatus{}, err
	}
	after, err := f.Stat()
	if err != nil || !sameStagedFile(opened, after) {
		return StagedStatus{}, errUnsafeStagedSlot
	}
	current, err := root.Lstat(verifiedName)
	if err != nil || !sameStagedFile(opened, current) {
		return StagedStatus{}, errUnsafeStagedSlot
	}
	dirNow, err := os.Lstat(h.directory)
	if err != nil || !os.SameFile(openedDir, dirNow) || dirNow.Mode() != fs.ModeDir|0700 {
		return StagedStatus{}, errUnsafeStagedSlot
	}
	if err := ctx.Err(); err != nil {
		return StagedStatus{}, err
	}
	return StagedStatus{State: "verified", Summary: &StagedSummary{
		FormatVersion: report.Manifest.FormatVersion, TargetVersion: report.Manifest.TargetVersion,
		ReleaseSequence: strconv.FormatUint(report.Manifest.ReleaseSequence, 10), VerifiedArtifacts: report.ArtifactCount,
		VerifiedArtifactBytes: report.ArtifactBytes, ArchiveBytes: opened.Size(),
	}}, nil
}

func safeStagedInfo(info fs.FileInfo) bool {
	if info == nil || info.Mode() != 0400 || info.Size() < 1 || info.Size() > MaxArchiveBytes {
		return false
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok && int(stat.Uid) == os.Geteuid() && stat.Nlink == 1
}

func sameStagedFile(expected, actual fs.FileInfo) bool {
	if !safeStagedInfo(expected) || !safeStagedInfo(actual) || !os.SameFile(expected, actual) ||
		expected.Size() != actual.Size() || !expected.ModTime().Equal(actual.ModTime()) {
		return false
	}
	a := expected.Sys().(*syscall.Stat_t)
	b := actual.Sys().(*syscall.Stat_t)
	return a.Ctim == b.Ctim
}
