package desktop

import (
	"reflect"
	"testing"
)

func TestEvaluateCaptureStall(t *testing.T) {
	// Healthy progress: wait.
	if got := EvaluateCaptureStall(5000, 4200, 0, true, true, false); got != CaptureWait {
		t.Fatalf("expected wait for healthy DXGI, got %v", got)
	}
	// Active DXGI stalled >= 2000ms: refresh primary first.
	if got := EvaluateCaptureStall(6000, 3900, 0, true, true, false); got != CaptureRefreshPrimary {
		t.Fatalf("expected refresh for stalled DXGI, got %v", got)
	}
	// After refresh with no progress for >= 1000ms: fallback.
	if got := EvaluateCaptureStall(7200, 3900, 6100, true, true, false); got != CaptureFallbackBackend {
		t.Fatalf("expected fallback after failed DXGI refresh, got %v", got)
	}
	// First frame gets longer 3000ms allowance.
	if got := EvaluateCaptureStall(5500, 3000, 0, true, false, false); got != CaptureWait {
		t.Fatalf("expected wait during first-frame grace, got %v", got)
	}
	// Reset already pending on DXGI: fallback directly after threshold.
	if got := EvaluateCaptureStall(6500, 3000, 0, true, true, true); got != CaptureFallbackBackend {
		t.Fatalf("expected fallback when reset pending, got %v", got)
	}
}

func TestBackendOrders(t *testing.T) {
	if got := WindowsBackendOrder(false); !reflect.DeepEqual(got, []string{"dxgi", "gdi"}) {
		t.Fatalf("unexpected default Windows order: %v", got)
	}
	if got := WindowsBackendOrder(true); !reflect.DeepEqual(got, []string{"gdi", "dxgi"}) {
		t.Fatalf("unexpected preferGDI Windows order: %v", got)
	}
	if got := LinuxBackendOrder("drm", false, true); !reflect.DeepEqual(got, []string{"drm"}) {
		t.Fatalf("unexpected forced DRM Linux order: %v", got)
	}
	if got := LinuxBackendOrder("", true, true); !reflect.DeepEqual(got, []string{"drm", "x11", "wayland", "fbdev"}) {
		t.Fatalf("unexpected Wayland Linux order: %v", got)
	}
	if got := LinuxBackendOrder("", false, true); !reflect.DeepEqual(got, []string{"x11", "drm", "fbdev"}) {
		t.Fatalf("unexpected X11 Linux order: %v", got)
	}
}
