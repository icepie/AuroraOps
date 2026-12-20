package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCLIRequiresExplicitSequenceAndTrust(t *testing.T) {
	for _, args := range [][]string{
		{},
		{"-bundle", "bundle.aoupdate", "-trusted-key", "pub.pem", "-deployment", "linux-standalone", "-arch", "amd64", "-current-version", "1.0.0"},
		{"-bundle", "bundle.aoupdate", "-deployment", "linux-standalone", "-arch", "amd64", "-current-version", "1.0.0", "-last-release-sequence", "0"},
	} {
		var out, stderr bytes.Buffer
		if code := run(args, &out, &stderr); code != 2 || out.Len() != 0 {
			t.Fatalf("expected usage error, got %d / %q", code, out.String())
		}
	}
}

func TestCLIProducesNoSuccessReportForUntrustedData(t *testing.T) {
	dir := t.TempDir()
	bundle, key := filepath.Join(dir, "fixture.zip"), filepath.Join(dir, "not-a-key.pem")
	if err := os.WriteFile(bundle, []byte("not a bundle"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(key, []byte("not a public key"), 0600); err != nil {
		t.Fatal(err)
	}
	var out, stderr bytes.Buffer
	args := []string{"-bundle", bundle, "-trusted-key", key, "-deployment", "linux-standalone", "-arch", "amd64", "-current-version", "1.0.0", "-last-release-sequence", "0"}
	if code := run(args, &out, &stderr); code != 1 || out.Len() != 0 || !strings.Contains(stderr.String(), "public key") {
		t.Fatalf("expected read-only verification failure, got %d / %q / %q", code, out.String(), stderr.String())
	}
}

func TestRejectSymlinkInput(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "regular")
	if err := os.WriteFile(file, []byte("fixture input"), 0600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "alias")
	if err := os.Symlink(file, link); err != nil {
		t.Skip(err)
	}
	if opened, _, err := openRegular(link, 100); err == nil {
		opened.Close()
		t.Fatal("symlink should not be accepted")
	}
}
