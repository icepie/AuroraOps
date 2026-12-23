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
/// On headless/minimal environments (e.g. Xvfb or SSH with a lingering DBus address
/// but no graphical display), returns `false` cleanly so the GUI preserves normal
/// window entry without hiding into an unreachable tray.
pub fn desktop_tray_available() -> bool {
    #[cfg(target_os = "linux")]
    {
        let has_display = std::env::var("WAYLAND_DISPLAY")
            .map(|v| !v.trim().is_empty())
            .unwrap_or(false)
            || std::env::var("DISPLAY")
                .map(|v| !v.trim().is_empty())
                .unwrap_or(false);
        if !has_display {
            return false;
        }
        let has_dbus = std::env::var("DBUS_SESSION_BUS_ADDRESS")
            .map(|v| !v.trim().is_empty())
            .unwrap_or(false)
            || std::env::var("XDG_RUNTIME_DIR")
                .map(|dir| std::path::Path::new(dir.trim()).join("bus").exists())
                .unwrap_or(false);
        has_dbus && (linux_appindicator_available() || std::env::var("DISPLAY").map(|v| !v.trim().is_empty()).unwrap_or(false))
    }
    #[cfg(windows)]
    {
        windows_interactive_session()
    }
    #[cfg(not(any(target_os = "linux", windows)))]
    {
        false
    }
}

/// Runtime `dlopen` probe for Ayatana / legacy AppIndicator libraries without
/// introducing a compile-time link dependency (preserves glibc 2.31 baseline).
#[cfg(target_os = "linux")]
pub fn linux_appindicator_available() -> bool {
    use std::ffi::CString;
    for name in ["libayatana-appindicator3.so.1", "libappindicator3.so.1"] {
        if let Ok(c_name) = CString::new(name) {
            // SAFETY: c_name is a valid NUL-terminated library name.
            let handle = unsafe { libc::dlopen(c_name.as_ptr(), libc::RTLD_LAZY | libc::RTLD_LOCAL) };
            if !handle.is_null() {
                unsafe { libc::dlclose(handle) };
                return true;
            }
        }
    }
    false
}

/// Runtime `dlopen` probe for PipeWire 0.3 on Linux (zero link-time dependency,
/// safe on Ubuntu 20.04 / Kylin V10 SP1 glibc 2.31).
#[cfg(target_os = "linux")]
pub fn linux_pipewire_runtime_available() -> bool {
    use std::ffi::CString;
    for name in ["libpipewire-0.3.so.0", "libpipewire-0.3.so"] {
        if let Ok(c_name) = CString::new(name) {
            // SAFETY: c_name is a valid NUL-terminated library name.
            let handle = unsafe { libc::dlopen(c_name.as_ptr(), libc::RTLD_LAZY | libc::RTLD_LOCAL) };
            if !handle.is_null() {
                unsafe { libc::dlclose(handle) };
                return true;
            }
        }
    }
    false
}

/// Checks via `dlopen("libsystemd.so.0")` whether the current desktop login
/// session is actively closing (logout), so a supervisor/GUI can distinguish
/// desktop logout from an unexpected crash.
#[cfg(target_os = "linux")]
pub fn linux_login_session_closing() -> bool {
    use std::ffi::{CStr, CString};
    use std::os::raw::{c_char, c_int};

    type SdPidGetSession = unsafe extern "C" fn(libc::pid_t, *mut *mut c_char) -> c_int;
    type SdSessionGetState = unsafe extern "C" fn(*const c_char, *mut *mut c_char) -> c_int;

    let Ok(lib_name) = CString::new("libsystemd.so.0") else {
        return false;
    };
    let handle = unsafe { libc::dlopen(lib_name.as_ptr(), libc::RTLD_LAZY | libc::RTLD_LOCAL) };
    if handle.is_null() {
        return false;
    }

    let mut closing = false;
    let sym_pid = CString::new("sd_pid_get_session").unwrap();
    let sym_state = CString::new("sd_session_get_state").unwrap();
    unsafe {
        let pid_fn_ptr = libc::dlsym(handle, sym_pid.as_ptr());
        let state_fn_ptr = libc::dlsym(handle, sym_state.as_ptr());
        if !pid_fn_ptr.is_null() && !state_fn_ptr.is_null() {
            let sd_pid_get_session: SdPidGetSession = std::mem::transmute(pid_fn_ptr);
            let sd_session_get_state: SdSessionGetState = std::mem::transmute(state_fn_ptr);

            let mut session_ptr: *mut c_char = std::ptr::null_mut();
            let got = sd_pid_get_session(libc::getpid(), &mut session_ptr);
            let session_cstr = if got >= 0 && !session_ptr.is_null() {
                let s = CStr::from_ptr(session_ptr).to_string_lossy().into_owned();
                libc::free(session_ptr as *mut libc::c_void);
                CString::new(s).ok()
            } else {
                std::env::var("XDG_SESSION_ID")
                    .ok()
                    .and_then(|s| CString::new(s.trim()).ok())
            };

            if let Some(sess) = session_cstr {
                let mut state_ptr: *mut c_char = std::ptr::null_mut();
                if sd_session_get_state(sess.as_ptr(), &mut state_ptr) >= 0 && !state_ptr.is_null() {
                    let state = CStr::from_ptr(state_ptr).to_string_lossy();
                    closing = state == "closing";
                    libc::free(state_ptr as *mut libc::c_void);
                }
            }
        }
        libc::dlclose(handle);
    }
    closing
}

#[cfg(windows)]
fn windows_interactive_session() -> bool {
    use windows_sys::Win32::System::RemoteDesktop::ProcessIdToSessionId;
    use windows_sys::Win32::System::Threading::GetCurrentProcessId;
    let mut session_id: u32 = 0;
    let ok = unsafe { ProcessIdToSessionId(GetCurrentProcessId(), &mut session_id) };
    ok != 0 && session_id != 0
}

/// Allows Explorer's top-level `TaskbarCreated` broadcast through UIPI so
/// elevated tray windows recreate their icon after Explorer restarts.
#[cfg(windows)]
#[allow(dead_code)]
pub fn windows_allow_taskbar_created_message(hwnd: windows_sys::Win32::Foundation::HWND) -> u32 {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        ChangeWindowMessageFilterEx, RegisterWindowMessageW, MSGFLT_ALLOW,
    };
    let name: Vec<u16> = "TaskbarCreated\0".encode_utf16().collect();
    let msg = unsafe { RegisterWindowMessageW(name.as_ptr()) };
    if msg != 0 && !hwnd.is_null() {
        unsafe {
            ChangeWindowMessageFilterEx(hwnd, msg, MSGFLT_ALLOW, std::ptr::null_mut());
        }
    }
    msg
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
