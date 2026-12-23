package desktop

import "testing"

func TestShouldEmitCursor(t *testing.T) {
	base := CursorState{
		RenderMode: CursorRenderSeparate,
		Shape:      "default",
		Visible:    true,
		X:          100,
		Y:          200,
	}
	if !ShouldEmitCursor(CursorState{}, base, 0, 1000) {
		t.Fatalf("expected initial cursor sample to emit")
	}
	// Identical sample within 500ms heartbeat is suppressed.
	if ShouldEmitCursor(base, base, 1000, 1300) {
		t.Fatalf("expected identical cursor within heartbeat to be throttled")
	}
	// Identical sample at >= 500ms emits heartbeat.
	if !ShouldEmitCursor(base, base, 1000, 1500) {
		t.Fatalf("expected cursor heartbeat at 500ms")
	}
	// Shape or position change emits immediately.
	moved := base
	moved.Shape = "pointer"
	if !ShouldEmitCursor(base, moved, 1000, 1050) {
		t.Fatalf("expected shape change to emit immediately")
	}
}
