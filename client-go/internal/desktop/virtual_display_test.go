package desktop

import (
	"reflect"
	"testing"
)

func TestVirtualDisplaySpecAndXvfbArgs(t *testing.T) {
	norm := NormalizeVirtualDisplaySpec(VirtualDisplaySpec{})
	if norm.DisplayNumber != 99 || norm.Width != 1920 || norm.Height != 1080 || norm.Depth != 24 {
		t.Fatalf("unexpected default virtual display spec: %+v", norm)
	}

	clamped := NormalizeVirtualDisplaySpec(VirtualDisplaySpec{
		DisplayNumber: 500,
		Width:         100,
		Height:        9999,
		Depth:         8,
	})
	if clamped.DisplayNumber != 99 || clamped.Width != 640 || clamped.Height != 2160 || clamped.Depth != 24 {
		t.Fatalf("unexpected clamped virtual display spec: %+v", clamped)
	}

	args := BuildLinuxXvfbArgs(VirtualDisplaySpec{DisplayNumber: 42, Width: 1280, Height: 720, Depth: 24})
	want := []string{":42", "-screen", "0", "1280x720x24", "-nolisten", "tcp", "+extension", "RANDR"}
	if !reflect.DeepEqual(args, want) {
		t.Fatalf("unexpected Xvfb args: got %v want %v", args, want)
	}
	if got := FormatDisplayEnv(42); got != ":42" {
		t.Fatalf("expected :42, got %q", got)
	}
}
