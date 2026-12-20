//go:build linux

package offlineupdate

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"
)

func privateSlot(t *testing.T) string {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "private")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestQuarantineRetainsOnlyExactVerifiedArchive(t *testing.T) {
	pub, key, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	m, options, files := testManifest()
	body := bundle(t, key, m, files)
	dir := privateSlot(t)
	got, err := Quarantine(dir, bytes.NewReader(body), pub, options)
	hash := sha256.Sum256(body)
	if err != nil || got.Mode != "quarantined-only" || got.ArchiveBytes != int64(len(body)) || got.ArchiveSHA256 != hex.EncodeToString(hash[:]) {
		t.Fatalf("quarantine: %+v, %v", got, err)
	}
	names, err := os.ReadDir(dir)
	if err != nil || len(names) != 1 || names[0].Name() != verifiedName {
		t.Fatalf("unexpected directory: %v %v", names, err)
	}
	stat, err := names[0].Info()
	if err != nil || stat.Mode() != 0400 {
		t.Fatalf("verified file is not mode 0400: %v %v", stat, err)
	}
	original, err := os.ReadFile(filepath.Join(dir, verifiedName))
	if err != nil || !bytes.Equal(original, body) {
		t.Fatalf("stored bytes differ: %v", err)
	}
	if _, err := Quarantine(dir, bytes.NewReader([]byte("untrusted")), pub, options); !errors.Is(err, ErrQuarantineOccupied) {
		t.Fatalf("second write: %v", err)
	}
	after, err := os.ReadFile(filepath.Join(dir, verifiedName))
	if err != nil || !bytes.Equal(after, body) {
		t.Fatalf("verified slot changed: %v", err)
	}
}

type interrupted struct{}

func (interrupted) Read([]byte) (int, error) { return 0, io.ErrUnexpectedEOF }

func TestQuarantineRejectsAndCleansInterruptedOrUntrustedInputs(t *testing.T) {
	pub, key, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	_, wrong, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	m, options, files := testManifest()
	body := bundle(t, key, m, files)
	tests := []struct {
		name   string
		source io.Reader
	}{
		{"truncated", bytes.NewReader(body[:len(body)/2])},
		{"wrong signature", bytes.NewReader(bundle(t, wrong, m, files))},
		{"interrupted", io.MultiReader(bytes.NewReader(body), interrupted{})},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			dir := privateSlot(t)
			got, err := Quarantine(dir, tc.source, pub, options)
			if err == nil || got.Mode != "" {
				t.Fatalf("accepted bad source: %+v %v", got, err)
			}
			if remaining, err := os.ReadDir(dir); err != nil || len(remaining) != 0 {
				t.Fatalf("left data behind: %v %v", remaining, err)
			}
		})
	}
}

func TestQuarantineRejectsPublicDirAndPendingSymlink(t *testing.T) {
	dir := privateSlot(t)
	if err := os.Chmod(dir, 0755); err != nil {
		t.Fatal(err)
	}
	if _, err := Quarantine(dir, interrupted{}, nil, Options{}); err == nil || errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatalf("public directory: %v", err)
	}
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	other := filepath.Join(t.TempDir(), "must-not-touch")
	if err := os.Symlink(other, filepath.Join(dir, pendingName)); err != nil {
		t.Fatal(err)
	}
	if _, err := Quarantine(dir, interrupted{}, nil, Options{}); !errors.Is(err, ErrQuarantineOccupied) {
		t.Fatalf("pending symlink: %v", err)
	}
	if _, err := os.Lstat(other); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("outside path touched: %v", err)
	}
}
