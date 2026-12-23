package agent

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestClipboardGuardEchoSuppressionAndOnDemandFilePull(t *testing.T) {
	g := NewClipboardGuard()
	now := time.Now()

	// Write receipt suppresses immediate echo, expires after TTL.
	g.RecordRemoteWrite("hello-aurora", now)
	if !g.ShouldSuppressEcho("hello-aurora", now.Add(time.Second)) {
		t.Fatalf("expected echo suppression within TTL")
	}
	if g.ShouldSuppressEcho("different-text", now.Add(time.Second)) {
		t.Fatalf("unexpected echo suppression for different text")
	}
	if g.ShouldSuppressEcho("hello-aurora", now.Add(6*time.Second)) {
		t.Fatalf("expected echo suppression to expire after TTL")
	}

	// On-demand file offer + pull.
	dir := t.TempDir()
	sample := filepath.Join(dir, "report.txt")
	if err := os.WriteFile(sample, []byte("on-demand-content"), 0600); err != nil {
		t.Fatal(err)
	}
	offerID, entries := g.RegisterFileOffer([]string{sample}, now)
	if offerID == "" || len(entries) != 1 || entries[0].Name != "report.txt" {
		t.Fatalf("unexpected offer: id=%q entries=%+v", offerID, entries)
	}

	data, err := g.PullOfferedFile(offerID, "report.txt", now.Add(time.Second))
	if err != nil || string(data) != "on-demand-content" {
		t.Fatalf("unexpected pull result: data=%q err=%v", string(data), err)
	}
	// Arbitrary/unoffered filename must be rejected.
	if _, err := g.PullOfferedFile(offerID, "../etc/passwd", now.Add(time.Second)); err == nil {
		t.Fatalf("expected unoffered file pull to fail")
	}
}
