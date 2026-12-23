package desktop

import "strings"

// CaptureStallAction describes the recovery step when a capture backend stops
// producing frames for an extended period.
type CaptureStallAction int

const (
	CaptureWait CaptureStallAction = iota
	CaptureRefreshPrimary
	CaptureFallbackBackend
)

const (
	captureFirstFrameAllowanceMS uint64 = 3000
	captureActiveStallThresholdMS uint64 = 2000
	capturePostRefreshGraceMS     uint64 = 1000
	captureRetryCooldownMS        uint64 = 3000
)

// EvaluateCaptureStall decides whether a stalled capturer should keep waiting,
// re-initialize its primary backend (e.g. DXGI Desktop Duplication), or switch
// to a fallback backend (e.g. GDI).
func EvaluateCaptureStall(
	nowMS uint64,
	lastProgressMS uint64,
	lastRetryMS uint64,
	isPrimaryDXGI bool,
	deliveredFirstFrame bool,
	resetPending bool,
) CaptureStallAction {
	if lastProgressMS == 0 || nowMS < lastProgressMS || nowMS < lastRetryMS {
		return CaptureWait
	}
	if isPrimaryDXGI && lastRetryMS > 0 && lastProgressMS <= lastRetryMS {
		if nowMS-lastRetryMS >= capturePostRefreshGraceMS {
			return CaptureFallbackBackend
		}
		return CaptureWait
	}
	threshold := captureFirstFrameAllowanceMS
	if isPrimaryDXGI && deliveredFirstFrame {
		threshold = captureActiveStallThresholdMS
	}
	if nowMS-lastProgressMS < threshold {
		return CaptureWait
	}
	if lastRetryMS > 0 && nowMS-lastRetryMS < captureRetryCooldownMS {
		return CaptureWait
	}
	if isPrimaryDXGI && !resetPending {
		return CaptureRefreshPrimary
	}
	return CaptureFallbackBackend
}

// WindowsBackendOrder returns the ordered Windows screen capture backend chain.
func WindowsBackendOrder(preferGDI bool) []string {
	if preferGDI {
		return []string{"gdi", "dxgi"}
	}
	return []string{"dxgi", "gdi"}
}

// LinuxBackendOrder returns the ordered Linux screen capture backend chain.
// forcedEnv corresponds to AURORAOPS_SCREEN_BACKEND (e.g. "drm", "x11", "wayland", "fbdev").
func LinuxBackendOrder(forcedEnv string, waylandSession bool, hasDRM bool) []string {
	switch strings.ToLower(strings.TrimSpace(forcedEnv)) {
	case "drm":
		return []string{"drm"}
	case "x11":
		return []string{"x11"}
	case "wayland":
		return []string{"wayland"}
	case "fbdev":
		return []string{"fbdev"}
	}
	if waylandSession {
		if hasDRM {
			return []string{"drm", "x11", "wayland", "fbdev"}
		}
		return []string{"x11", "wayland", "fbdev"}
	}
	if hasDRM {
		return []string{"x11", "drm", "fbdev"}
	}
	return []string{"x11", "fbdev"}
}
