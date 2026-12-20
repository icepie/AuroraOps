package gui

// Adapted from icepie/rdev@02b1eda (internal/clientui/clientui_test.go).

import "testing"

func TestLogRingBoundsAndLevelInference(t *testing.T) {
	ring := NewLogRing(3, nil)
	_, _ = ring.Write([]byte("line 1\nwarn: line 2\nerror: line 3\nline 4\n"))
	snap := ring.Snapshot()
	if len(snap) != 3 {
		t.Fatalf("expected 3 entries, got %d", len(snap))
	}
	if snap[0].Level != "WARN" || snap[1].Level != "ERROR" || snap[2].Text != "line 4" {
		t.Fatalf("unexpected log ring snapshot: %+v", snap)
	}
}
