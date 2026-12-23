//! Pure screen capture stall recovery and backend ordering policies.
//!
//! Shared across Windows (DXGI -> GDI fallback) and Linux (DRM / X11 / Wayland / fbdev).

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CaptureStallAction {
    Wait,
    RefreshPrimary,
    FallbackBackend,
}

const FIRST_FRAME_ALLOWANCE_MS: u64 = 3000;
const ACTIVE_STALL_THRESHOLD_MS: u64 = 2000;
const POST_REFRESH_GRACE_MS: u64 = 1000;
const RETRY_COOLDOWN_MS: u64 = 3000;

/// Evaluates whether a stalled capture backend should keep waiting, refresh
/// the primary backend (e.g. DXGI Desktop Duplication), or switch to fallback.
pub fn evaluate_capture_stall(
    now_ms: u64,
    last_progress_ms: u64,
    last_retry_ms: u64,
    is_primary_dxgi: bool,
    delivered_first_frame: bool,
    reset_pending: bool,
) -> CaptureStallAction {
    if last_progress_ms == 0 || now_ms < last_progress_ms || now_ms < last_retry_ms {
        return CaptureStallAction::Wait;
    }
    if is_primary_dxgi && last_retry_ms > 0 && last_progress_ms <= last_retry_ms {
        return if now_ms - last_retry_ms >= POST_REFRESH_GRACE_MS {
            CaptureStallAction::FallbackBackend
        } else {
            CaptureStallAction::Wait
        };
    }
    let threshold = if is_primary_dxgi && delivered_first_frame {
        ACTIVE_STALL_THRESHOLD_MS
    } else {
        FIRST_FRAME_ALLOWANCE_MS
    };
    if now_ms - last_progress_ms < threshold {
        return CaptureStallAction::Wait;
    }
    if last_retry_ms > 0 && now_ms - last_retry_ms < RETRY_COOLDOWN_MS {
        return CaptureStallAction::Wait;
    }
    if is_primary_dxgi && !reset_pending {
        CaptureStallAction::RefreshPrimary
    } else {
        CaptureStallAction::FallbackBackend
    }
}

/// Returns the ordered Windows capture backend chain.
pub fn windows_backend_order(prefer_gdi: bool) -> &'static [&'static str] {
    if prefer_gdi {
        &["gdi", "dxgi"]
    } else {
        &["dxgi", "gdi"]
    }
}

/// Returns the ordered Linux capture backend chain.
/// `forced_env` corresponds to `AURORAOPS_SCREEN_BACKEND`.
pub fn linux_backend_order(
    forced_env: Option<&str>,
    wayland_session: bool,
    has_drm: bool,
) -> Vec<&'static str> {
    if let Some(raw) = forced_env {
        match raw.trim().to_ascii_lowercase().as_str() {
            "drm" => return vec!["drm"],
            "x11" => return vec!["x11"],
            "wayland" => return vec!["wayland"],
            "fbdev" => return vec!["fbdev"],
            _ => {}
        }
    }
    if wayland_session {
        if has_drm {
            vec!["drm", "x11", "wayland", "fbdev"]
        } else {
            vec!["x11", "wayland", "fbdev"]
        }
    } else if has_drm {
        vec!["x11", "drm", "fbdev"]
    } else {
        vec!["x11", "fbdev"]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stall_policy_refreshes_then_falls_back() {
        assert_eq!(
            evaluate_capture_stall(5000, 4200, 0, true, true, false),
            CaptureStallAction::Wait
        );
        assert_eq!(
            evaluate_capture_stall(6000, 3900, 0, true, true, false),
            CaptureStallAction::RefreshPrimary
        );
        assert_eq!(
            evaluate_capture_stall(7200, 3900, 6100, true, true, false),
            CaptureStallAction::FallbackBackend
        );
        assert_eq!(
            evaluate_capture_stall(5500, 3000, 0, true, false, false),
            CaptureStallAction::Wait
        );
        assert_eq!(
            evaluate_capture_stall(6500, 3000, 0, true, true, true),
            CaptureStallAction::FallbackBackend
        );
    }

    #[test]
    fn backend_orders_match_contract() {
        assert_eq!(windows_backend_order(false), &["dxgi", "gdi"]);
        assert_eq!(windows_backend_order(true), &["gdi", "dxgi"]);
        assert_eq!(linux_backend_order(Some("drm"), false, true), vec!["drm"]);
        assert_eq!(
            linux_backend_order(None, true, true),
            vec!["drm", "x11", "wayland", "fbdev"]
        );
        assert_eq!(
            linux_backend_order(None, false, true),
            vec!["x11", "drm", "fbdev"]
        );
    }
}
