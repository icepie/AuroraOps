//! Desktop environment auto-detection ported from RDev (`desktop_env.rs`).
//! Ensures X11 (`DISPLAY`/`XAUTHORITY`), Wayland (`WAYLAND_DISPLAY`/`XDG_RUNTIME_DIR`),
//! and root Linux KMS fallback are prepared before starting the embedded Weylus
//! (`rdev-desktop`) service.

#[derive(Debug, Clone, Default)]
pub struct DesktopEnvHints {
    pub wayland_support: bool,
    pub kms_support: bool,
}

#[cfg(target_os = "linux")]
pub fn prepare() -> DesktopEnvHints {
    let mut hints = DesktopEnvHints::default();
    let display_present = std::env::var_os("DISPLAY").is_some();
    let wayland_present = std::env::var_os("WAYLAND_DISPLAY").is_some();

    let wayland_detected = wayland_present || detect_wayland_session();
    let x11_detected = display_present || detect_x11_session();

    if wayland_detected && cfg!(feature = "embedded-rdev-desktop-wayland") {
        hints.wayland_support = true;
        eprintln!("auroraops-client-rs desktop_env: enabled Wayland/PipeWire capture path");
    }
    if x11_detected {
        eprintln!(
            "auroraops-client-rs desktop_env: X11 DISPLAY={:?}",
            std::env::var("DISPLAY").ok()
        );
    }
    if current_uid() == Some(0) {
        hints.kms_support = true;
    }
    configure_vaapi_env();
    hints
}

#[cfg(target_os = "linux")]
fn configure_vaapi_env() {
    if std::env::var_os("LIBVA_DRIVERS_PATH").is_some() {
        return;
    }
    if let Some(path) = default_vaapi_drivers_path() {
        std::env::set_var("LIBVA_DRIVERS_PATH", &path);
    }
}

#[cfg(target_os = "linux")]
fn default_vaapi_drivers_path() -> Option<String> {
    #[cfg(target_arch = "aarch64")]
    const CANDIDATES: &[&str] = &[
        "/usr/lib/aarch64-linux-gnu/dri",
        "/usr/lib64/dri",
        "/usr/lib/dri",
    ];
    #[cfg(not(target_arch = "aarch64"))]
    const CANDIDATES: &[&str] = &[
        "/usr/lib/x86_64-linux-gnu/dri",
        "/usr/lib64/dri",
        "/usr/lib/dri",
    ];
    let existing: Vec<&str> = CANDIDATES
        .iter()
        .copied()
        .filter(|dir| std::path::Path::new(dir).is_dir())
        .collect();
    if existing.is_empty() {
        None
    } else {
        Some(existing.join(":"))
    }
}

#[cfg(not(target_os = "linux"))]
pub fn prepare() -> DesktopEnvHints {
    DesktopEnvHints::default()
}

#[cfg(target_os = "linux")]
fn detect_wayland_session() -> bool {
    let Ok(entries) = std::fs::read_dir("/run/user") else {
        return false;
    };
    let mut runtime_dirs = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.is_dir())
        .collect::<Vec<_>>();
    runtime_dirs.sort();

    for runtime_dir in runtime_dirs {
        let Ok(entries) = std::fs::read_dir(&runtime_dir) else {
            continue;
        };
        let mut wayland_sockets = entries
            .filter_map(Result::ok)
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with("wayland-"))
            .collect::<Vec<_>>();
        wayland_sockets.sort();
        let Some(wayland_display) = wayland_sockets.into_iter().next() else {
            continue;
        };

        std::env::set_var("XDG_RUNTIME_DIR", &runtime_dir);
        std::env::set_var("WAYLAND_DISPLAY", &wayland_display);
        let bus = runtime_dir.join("bus");
        if bus.exists() && std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_none() {
            std::env::set_var(
                "DBUS_SESSION_BUS_ADDRESS",
                format!("unix:path={}", bus.display()),
            );
        }
        return true;
    }
    false
}

#[cfg(target_os = "linux")]
fn detect_x11_session() -> bool {
    let Ok(entries) = std::fs::read_dir("/tmp/.X11-unix") else {
        return false;
    };
    let mut displays = entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            name.strip_prefix('X')
                .filter(|display| display.chars().all(|ch| ch.is_ascii_digit()))
                .map(|display| display.to_string())
        })
        .collect::<Vec<_>>();
    displays.sort_by_key(|display| display.parse::<u16>().unwrap_or(u16::MAX));
    let Some(display) = displays.into_iter().next() else {
        return false;
    };

    let display_value = format!(":{display}");
    std::env::set_var("DISPLAY", &display_value);
    if std::env::var_os("XAUTHORITY").is_none() {
        if let Some(xauthority) = find_xauthority() {
            std::env::set_var("XAUTHORITY", &xauthority);
        }
    }
    true
}

#[cfg(target_os = "linux")]
fn find_xauthority() -> Option<std::path::PathBuf> {
    let mut candidates = Vec::new();
    if let Some(home) = std::env::var_os("HOME") {
        candidates.push(std::path::PathBuf::from(home).join(".Xauthority"));
    }
    candidates.push(std::path::PathBuf::from("/root/.Xauthority"));
    if let Ok(entries) = std::fs::read_dir("/home") {
        for entry in entries.filter_map(Result::ok) {
            candidates.push(entry.path().join(".Xauthority"));
        }
    }
    candidates.into_iter().find(|path| {
        std::fs::metadata(path)
            .map(|metadata| metadata.is_file() && metadata.len() > 0)
            .unwrap_or(false)
    })
}

#[cfg(target_os = "linux")]
fn current_uid() -> Option<u32> {
    let status = std::fs::read_to_string("/proc/self/status").ok()?;
    let uid_line = status.lines().find(|line| line.starts_with("Uid:"))?;
    uid_line.split_whitespace().nth(1)?.parse().ok()
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;

    #[test]
    fn current_uid_is_available() {
        assert!(current_uid().is_some());
    }
}
