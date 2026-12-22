//! Embedded RDev/Weylus GPU desktop service lifecycle.
//! Starts `rdev_desktop` (Weylus protocol: H.264 fMP4, VAAPI/NVENC/MediaFoundation/VideoToolbox/libx264,
//! full pointer/touch/pen/keyboard/clipboard) on loopback `127.0.0.1:1701..=1720`.

use std::net::SocketAddr;

#[cfg(feature = "embedded-rdev-desktop")]
pub struct WeylusService {
    _weylus: rdev_desktop::Weylus,
    bind_addr: SocketAddr,
}

#[cfg(feature = "embedded-rdev-desktop")]
impl WeylusService {
    pub fn bind_addr(&self) -> SocketAddr {
        self.bind_addr
    }
}

#[cfg(not(feature = "embedded-rdev-desktop"))]
pub struct WeylusService;

#[cfg(not(feature = "embedded-rdev-desktop"))]
impl WeylusService {
    #[allow(dead_code)]
    pub fn bind_addr(&self) -> SocketAddr {
        SocketAddr::from(([127, 0, 0, 1], 1701))
    }
}

pub fn candidate_bind_addrs(requested_addr: SocketAddr) -> Vec<SocketAddr> {
    let mut addrs = vec![requested_addr];
    for port in 1702..=1720 {
        if port != requested_addr.port() {
            addrs.push(SocketAddr::new(requested_addr.ip(), port));
        }
    }
    addrs
}

#[cfg(feature = "embedded-rdev-desktop")]
pub fn start_exact(bind_addr: SocketAddr) -> Option<WeylusService> {
    if std::env::var("AURORAOPS_DISABLE_WEYLUS")
        .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
        .unwrap_or(false)
    {
        return None;
    }
    let hints = crate::desktop_env::prepare();
    let cfg = build_config(bind_addr, &hints);
    let hw_summary = format_hw_summary(&cfg);
    if let Some(weylus) = start_on_thread(cfg) {
        eprintln!(
            "auroraops-client-rs embedded Weylus GPU desktop listening on {bind_addr} ({hw_summary})"
        );
        return Some(WeylusService {
            _weylus: weylus,
            bind_addr,
        });
    }
    eprintln!(
        "auroraops-client-rs embedded Weylus GPU desktop failed to bind {bind_addr}"
    );
    None
}

#[cfg(not(feature = "embedded-rdev-desktop"))]
#[allow(dead_code)]
pub fn start_exact(_bind_addr: SocketAddr) -> Option<WeylusService> {
    None
}

#[cfg(feature = "embedded-rdev-desktop")]
pub fn start() -> Option<WeylusService> {
    if std::env::var("AURORAOPS_DISABLE_WEYLUS")
        .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
        .unwrap_or(false)
    {
        return None;
    }
    let hints = crate::desktop_env::prepare();
    let requested_addr: SocketAddr = std::env::var("AURORAOPS_WEYLUS_ADDR")
        .ok()
        .and_then(|v| v.trim().parse().ok())
        .unwrap_or_else(|| SocketAddr::from(([127, 0, 0, 1], 1701)));

    for bind_addr in candidate_bind_addrs(requested_addr) {
        let cfg = build_config(bind_addr, &hints);
        let hw_summary = format_hw_summary(&cfg);
        if let Some(weylus) = start_on_thread(cfg) {
            eprintln!(
                "auroraops-client-rs embedded Weylus GPU desktop listening on {bind_addr} ({hw_summary})"
            );
            return Some(WeylusService {
                _weylus: weylus,
                bind_addr,
            });
        }
    }
    eprintln!("auroraops-client-rs embedded Weylus GPU desktop failed to bind any local port");
    None
}

#[cfg(not(feature = "embedded-rdev-desktop"))]
pub fn start() -> Option<WeylusService> {
    None
}

#[cfg(feature = "embedded-rdev-desktop")]
fn start_on_thread(cfg: rdev_desktop::DesktopServiceConfig) -> Option<rdev_desktop::Weylus> {
    let (tx, rx) = std::sync::mpsc::channel();
    let _ = std::thread::Builder::new()
        .name("auroraops-weylus-start".into())
        .spawn(move || {
            let _ = tx.send(rdev_desktop::start_desktop_service(cfg));
        });
    rx.recv().ok().flatten()
}

#[cfg(feature = "embedded-rdev-desktop")]
fn build_config(
    bind_addr: SocketAddr,
    hints: &crate::desktop_env::DesktopEnvHints,
) -> rdev_desktop::DesktopServiceConfig {
    let _ = hints;
    #[cfg(target_os = "linux")]
    let try_vaapi = env_bool("AURORAOPS_WEYLUS_VAAPI")
        .unwrap_or(cfg!(feature = "embedded-rdev-desktop-vaapi"));
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    let try_nvenc = env_bool("AURORAOPS_WEYLUS_NVENC")
        .unwrap_or(cfg!(feature = "embedded-rdev-desktop-nvenc"));
    #[cfg(target_os = "macos")]
    let try_videotoolbox = env_bool("AURORAOPS_WEYLUS_VIDEOTOOLBOX").unwrap_or(true);
    #[cfg(target_os = "windows")]
    let try_mediafoundation = env_bool("AURORAOPS_WEYLUS_MEDIAFOUNDATION").unwrap_or(true);
    rdev_desktop::DesktopServiceConfig {
        bind_addr,
        no_gui: true,
        #[cfg(target_os = "linux")]
        wayland_support: hints.wayland_support,
        #[cfg(target_os = "linux")]
        kms_support: hints.kms_support,
        #[cfg(target_os = "linux")]
        try_vaapi,
        #[cfg(any(target_os = "linux", target_os = "windows"))]
        try_nvenc,
        #[cfg(target_os = "macos")]
        try_videotoolbox,
        #[cfg(target_os = "windows")]
        try_mediafoundation,
        #[cfg(target_os = "windows")]
        windows_capture_source: "auto".into(),
        ..Default::default()
    }
}

#[cfg(feature = "embedded-rdev-desktop")]
fn format_hw_summary(cfg: &rdev_desktop::DesktopServiceConfig) -> String {
    let mut parts: Vec<&'static str> = Vec::new();
    #[cfg(target_os = "linux")]
    {
        if cfg.try_vaapi {
            parts.push("vaapi");
        }
        if cfg.try_nvenc {
            parts.push("nvenc");
        }
    }
    #[cfg(target_os = "windows")]
    {
        if cfg.try_mediafoundation {
            parts.push("mediafoundation");
        }
        if cfg.try_nvenc {
            parts.push("nvenc");
        }
    }
    #[cfg(target_os = "macos")]
    {
        if cfg.try_videotoolbox {
            parts.push("videotoolbox");
        }
    }
    if parts.is_empty() {
        "hw=off, software=libx264".into()
    } else {
        format!("hw={}, fallback=libx264", parts.join("+"))
    }
}

#[cfg(feature = "embedded-rdev-desktop")]
fn env_bool(key: &str) -> Option<bool> {
    let val = std::env::var(key).ok()?;
    match val.trim().to_ascii_lowercase().as_str() {
        "1" | "true" | "yes" | "on" => Some(true),
        "0" | "false" | "no" | "off" => Some(false),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn candidate_bind_addrs_include_default_and_fallbacks() {
        let req: SocketAddr = "127.0.0.1:1701".parse().unwrap();
        let addrs = candidate_bind_addrs(req);
        assert_eq!(addrs.first().copied(), Some(req));
        assert!(addrs.contains(&"127.0.0.1:1702".parse().unwrap()));
        assert!(addrs.contains(&"127.0.0.1:1720".parse().unwrap()));
    }
}
