//! Official AuroraOps brand and multi-DPI system tray assets derived directly
//! from `web/public/assets/auroraops-mark.svg`, plus graceful tray controller.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrayIconStyle {
    Color,
    Mono,
    System,
}

impl TrayIconStyle {
    pub fn label(self) -> &'static str {
        match self {
            TrayIconStyle::Color => "彩色",
            TrayIconStyle::Mono => "黑白",
            TrayIconStyle::System => "跟随系统",
        }
    }
}

pub const BRAND_COLOR_64: &[u8] = include_bytes!("../assets/brand-color-64.png");
pub const BRAND_COLOR_128: &[u8] = include_bytes!("../assets/brand-color-128.png");

const TRAY_COLOR_16: &[u8] = include_bytes!("../assets/tray-color-16.png");
const TRAY_COLOR_24: &[u8] = include_bytes!("../assets/tray-color-24.png");
const TRAY_COLOR_32: &[u8] = include_bytes!("../assets/tray-color-32.png");
const TRAY_COLOR_48: &[u8] = include_bytes!("../assets/tray-color-48.png");
const TRAY_COLOR_64: &[u8] = include_bytes!("../assets/tray-color-64.png");

const TRAY_BLACK_16: &[u8] = include_bytes!("../assets/tray-black-16.png");
const TRAY_BLACK_24: &[u8] = include_bytes!("../assets/tray-black-24.png");
const TRAY_BLACK_32: &[u8] = include_bytes!("../assets/tray-black-32.png");
const TRAY_BLACK_48: &[u8] = include_bytes!("../assets/tray-black-48.png");
const TRAY_BLACK_64: &[u8] = include_bytes!("../assets/tray-black-64.png");

const TRAY_WHITE_16: &[u8] = include_bytes!("../assets/tray-white-16.png");
const TRAY_WHITE_24: &[u8] = include_bytes!("../assets/tray-white-24.png");
const TRAY_WHITE_32: &[u8] = include_bytes!("../assets/tray-white-32.png");
const TRAY_WHITE_48: &[u8] = include_bytes!("../assets/tray-white-48.png");
const TRAY_WHITE_64: &[u8] = include_bytes!("../assets/tray-white-64.png");

/// Resolves transparent PNG bytes and template flag for Windows DPI & Linux panel sizes.
pub fn resolve_tray_icon(style: TrayIconStyle, size: u32, is_dark: bool) -> (&'static [u8], bool) {
    let bucket = match size {
        0..=16 => 16,
        17..=24 => 24,
        25..=32 => 32,
        33..=48 => 48,
        _ => 64,
    };
    match style {
        TrayIconStyle::Color => (
            match bucket {
                16 => TRAY_COLOR_16,
                24 => TRAY_COLOR_24,
                32 => TRAY_COLOR_32,
                48 => TRAY_COLOR_48,
                _ => TRAY_COLOR_64,
            },
            false,
        ),
        TrayIconStyle::Mono | TrayIconStyle::System => {
            let bytes = if is_dark {
                match bucket {
                    16 => TRAY_WHITE_16,
                    24 => TRAY_WHITE_24,
                    32 => TRAY_WHITE_32,
                    48 => TRAY_WHITE_48,
                    _ => TRAY_WHITE_64,
                }
            } else {
                match bucket {
                    16 => TRAY_BLACK_16,
                    24 => TRAY_BLACK_24,
                    32 => TRAY_BLACK_32,
                    48 => TRAY_BLACK_48,
                    _ => TRAY_BLACK_64,
                }
            };
            (bytes, true)
        }
    }
}

/// Checks whether a desktop system tray host is reachable on the current session.
/// On headless/minimal environments (e.g. Xvfb), returns `false` cleanly so the
/// GUI preserves normal window entry without failing.
pub fn desktop_tray_available() -> bool {
    #[cfg(target_os = "linux")]
    {
        std::env::var("DBUS_SESSION_BUS_ADDRESS")
            .map(|v| !v.trim().is_empty())
            .unwrap_or(false)
    }
    #[cfg(windows)]
    {
        true
    }
    #[cfg(not(any(target_os = "linux", windows)))]
    {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_official_pngs_are_valid_and_multi_dpi() {
        assert!(BRAND_COLOR_64.starts_with(b"\x89PNG\r\n\x1a\n"));
        assert!(BRAND_COLOR_128.starts_with(b"\x89PNG\r\n\x1a\n"));
        for size in [16u32, 24, 32, 48, 64] {
            let (color, c_tmpl) = resolve_tray_icon(TrayIconStyle::Color, size, false);
            assert!(color.starts_with(b"\x89PNG\r\n\x1a\n") && !c_tmpl);

            let (black, b_tmpl) = resolve_tray_icon(TrayIconStyle::Mono, size, false);
            assert!(black.starts_with(b"\x89PNG\r\n\x1a\n") && b_tmpl);

            let (white, w_tmpl) = resolve_tray_icon(TrayIconStyle::System, size, true);
            assert!(white.starts_with(b"\x89PNG\r\n\x1a\n") && w_tmpl);
            assert_ne!(black, white);
        }
    }
}
