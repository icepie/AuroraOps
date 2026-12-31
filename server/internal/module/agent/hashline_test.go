package agentmod

import (
	"strings"
	"testing"
)

func TestHashlineFormatAndApplyLineEdits(t *testing.T) {
	orig := "alpha = 1\nbeta = 2\ngamma = 3\ndelta = 4"
	formatted := formatWithLineHashes(orig)
	if !strings.Contains(formatted, "1:"+lineHash("alpha = 1")+" | alpha = 1") {
		t.Fatalf("unexpected formatted output:\n%s", formatted)
	}
	if lineHash("beta = 2\r") != lineHash("beta = 2") {
		t.Fatal("CRLF and LF line hashes must match")
	}

	// Apply two non-overlapping edits simultaneously.
	updated, diff, err := applyLineEdits("/etc/app.conf", orig, []lineEdit{
		{StartLine: 1, StartHash: lineHash("alpha = 1"), Replacement: "alpha = 10"},
		{StartLine: 3, StartHash: lineHash("gamma = 3"), EndLine: 4, EndHash: lineHash("delta = 4"), Replacement: "gamma = 30\nepsilon = 5"},
	})
	if err != nil {
		t.Fatalf("applyLineEdits failed: %v", err)
	}
	want := "alpha = 10\nbeta = 2\ngamma = 30\nepsilon = 5"
	if updated != want {
		t.Fatalf("updated = %q, want %q", updated, want)
	}
	if !strings.Contains(diff, "-alpha = 1") || !strings.Contains(diff, "+epsilon = 5") {
		t.Fatalf("unexpected unified diff:\n%s", diff)
	}

	// Mismatched hash must be rejected.
	if _, _, err := applyLineEdits("/etc/app.conf", orig, []lineEdit{
		{StartLine: 2, StartHash: "0000", Replacement: "beta = 99"},
	}); err == nil || !strings.Contains(err.Error(), "哈希不匹配") {
		t.Fatalf("expected hash mismatch error, got %v", err)
	}

	// Overlapping edits must be rejected.
	if _, _, err := applyLineEdits("/etc/app.conf", orig, []lineEdit{
		{StartLine: 1, StartHash: lineHash("alpha = 1"), EndLine: 3, EndHash: lineHash("gamma = 3"), Replacement: "x"},
		{StartLine: 2, StartHash: lineHash("beta = 2"), EndLine: 4, EndHash: lineHash("delta = 4"), Replacement: "y"},
	}); err == nil || !strings.Contains(err.Error(), "重叠") {
		t.Fatalf("expected overlap error, got %v", err)
	}
}
