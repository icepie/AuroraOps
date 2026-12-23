package serverfiles

import (
	"bytes"
	"context"
	"io"
	"testing"
)

func TestLocalBackendCRUDAndPathSafety(t *testing.T) {
	b, err := NewLocalBackend(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalBackend: %v", err)
	}
	ctx := context.Background()

	if err := b.Mkdir(ctx, "installers/linux"); err != nil {
		t.Fatalf("Mkdir: %v", err)
	}
	sha, n, err := b.Put(ctx, "installers/linux/setup.sh", bytes.NewBufferString("#!/bin/sh\necho ok\n"), 18, "text/x-shellscript")
	if err != nil || n != 18 || sha == "" {
		t.Fatalf("Put failed: err=%v n=%d sha=%q", err, n, sha)
	}

	entries, err := b.List(ctx, "installers/linux")
	if err != nil || len(entries) != 1 || entries[0].Name != "setup.sh" {
		t.Fatalf("List unexpected: entries=%+v err=%v", entries, err)
	}

	if err := b.Rename(ctx, "installers/linux/setup.sh", "installers/linux/install.sh"); err != nil {
		t.Fatalf("Rename: %v", err)
	}

	rc, size, name, err := b.Open(ctx, "installers/linux/install.sh")
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	body, _ := io.ReadAll(rc)
	_ = rc.Close()
	if size != 18 || name != "install.sh" || !bytes.Contains(body, []byte("echo ok")) {
		t.Fatalf("unexpected downloaded content: size=%d name=%s body=%q", size, name, body)
	}

	if _, err := b.List(ctx, "../../etc"); err == nil {
		t.Fatal("expected path traversal error")
	}

	if err := b.Delete(ctx, "installers/linux/install.sh"); err != nil {
		t.Fatalf("Delete: %v", err)
	}
}
