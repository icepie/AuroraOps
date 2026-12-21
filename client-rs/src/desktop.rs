use std::collections::HashMap;
use std::io::Cursor;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine;
use image::codecs::jpeg::JpegEncoder;
use image::{imageops, RgbImage};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::mpsc;

use crate::channel::AgentFrame;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSource {
    pub id: String,
    pub label: String,
    pub kind: String,
    pub backend: String,
    #[serde(default)]
    pub width: i32,
    #[serde(default)]
    pub height: i32,
    #[serde(default)]
    pub primary: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DesktopOpenOpts {
    #[serde(default = "default_fps")]
    fps: u32,
    #[serde(default = "default_quality")]
    quality: u8,
    #[serde(default)]
    max_width: u32,
    #[serde(default)]
    max_height: u32,
    #[serde(default)]
    source: String,
    #[serde(default)]
    thumbnail: bool,
}

impl Default for DesktopOpenOpts {
    fn default() -> Self {
        Self {
            fps: default_fps(),
            quality: default_quality(),
            max_width: 0,
            max_height: 0,
            source: String::new(),
            thumbnail: false,
        }
    }
}

fn default_fps() -> u32 {
    12
}

fn default_quality() -> u8 {
    78
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct DesktopConfigPatch {
    fps: Option<u32>,
    quality: Option<u8>,
    max_width: Option<u32>,
    max_height: Option<u32>,
    source: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct DesktopInputEvent {
    #[serde(rename = "type", default)]
    ev_type: String,
    #[serde(default)]
    x: i32,
    #[serde(default)]
    y: i32,
    #[serde(default)]
    button: i32,
    #[serde(default)]
    delta_x: f64,
    #[serde(default)]
    delta_y: f64,
    #[serde(default)]
    key: String,
    #[serde(default)]
    code: String,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct DesktopClipboardMsg {
    #[serde(default)]
    action: String,
    #[serde(default)]
    text: String,
}

enum SessionCmd {
    Config(DesktopConfigPatch),
    Input(DesktopInputEvent),
}

struct DesktopSessionHandle {
    stop: Arc<AtomicBool>,
    cmd_tx: std::sync::mpsc::SyncSender<SessionCmd>,
}

#[derive(Clone, Default)]
pub struct DesktopManager {
    sessions: Arc<Mutex<HashMap<String, DesktopSessionHandle>>>,
}

impl DesktopManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn handle_frame(&self, tx: mpsc::Sender<AgentFrame>, frame: AgentFrame) {
        let sid = frame.session_id.clone().unwrap_or_default();
        if sid.is_empty() {
            return;
        }
        match frame.frame_type.as_str() {
            "desktop_open" => {
                let mut opts: DesktopOpenOpts = frame
                    .payload
                    .as_ref()
                    .and_then(|v| serde_json::from_value(v.clone()).ok())
                    .unwrap_or_default();
                clamp_opts(&mut opts);
                self.open_session(sid, opts, tx);
            }
            "desktop_config" => {
                if let Some(patch) = frame
                    .payload
                    .as_ref()
                    .and_then(|v| serde_json::from_value::<DesktopConfigPatch>(v.clone()).ok())
                {
                    if let Some(h) = self.sessions.lock().unwrap().get(&sid) {
                        let _ = h.cmd_tx.try_send(SessionCmd::Config(patch));
                    }
                }
            }
            "desktop_input" => {
                if let Some(ev) = frame
                    .payload
                    .as_ref()
                    .and_then(|v| serde_json::from_value::<DesktopInputEvent>(v.clone()).ok())
                {
                    if let Some(h) = self.sessions.lock().unwrap().get(&sid) {
                        let _ = h.cmd_tx.try_send(SessionCmd::Input(ev));
                    }
                }
            }
            "desktop_clipboard" => {
                if let Some(req) = frame
                    .payload
                    .as_ref()
                    .and_then(|v| serde_json::from_value::<DesktopClipboardMsg>(v.clone()).ok())
                {
                    tokio::spawn(async move {
                        handle_clipboard(sid, req, tx).await;
                    });
                }
            }
            "desktop_close" => {
                self.close_session(&sid);
            }
            _ => {}
        }
    }

    fn open_session(&self, sid: String, opts: DesktopOpenOpts, tx: mpsc::Sender<AgentFrame>) {
        let stop = Arc::new(AtomicBool::new(false));
        let (cmd_tx, cmd_rx) = std::sync::mpsc::sync_channel::<SessionCmd>(64);
        {
            let mut map = self.sessions.lock().unwrap();
            if let Some(old) = map.insert(
                sid.clone(),
                DesktopSessionHandle {
                    stop: Arc::clone(&stop),
                    cmd_tx,
                },
            ) {
                old.stop.store(true, Ordering::Relaxed);
            }
        }

        let mgr = self.clone();
        std::thread::Builder::new()
            .name(format!("auroraops-desktop-{}", &sid[..sid.len().min(8)]))
            .spawn(move || {
                #[cfg(target_os = "linux")]
                linux_x11::run_session(sid.clone(), opts, stop, cmd_rx, tx);
                #[cfg(not(target_os = "linux"))]
                {
                    let _ = (opts, stop, cmd_rx);
                    let _ = tx.blocking_send(AgentFrame {
                        frame_type: "desktop_closed".into(),
                        session_id: Some(sid.clone()),
                        error: Some("当前平台暂不支持 Rust 版屏幕采集".into()),
                        ..Default::default()
                    });
                }
                mgr.close_session(&sid);
            })
            .ok();
    }

    pub fn close_session(&self, sid: &str) {
        if let Some(h) = self.sessions.lock().unwrap().remove(sid) {
            h.stop.store(true, Ordering::Relaxed);
        }
    }

    pub fn close_all(&self) {
        let all: Vec<_> = {
            let mut map = self.sessions.lock().unwrap();
            map.drain().map(|(_, v)| v).collect()
        };
        for h in all {
            h.stop.store(true, Ordering::Relaxed);
        }
    }
}

fn clamp_opts(opts: &mut DesktopOpenOpts) {
    if opts.fps == 0 || opts.fps > 60 {
        opts.fps = 12;
    }
    if opts.quality < 10 || opts.quality > 95 {
        opts.quality = 78;
    }
    if opts.max_width > 7680 {
        opts.max_width = 1920;
    }
    if opts.max_height > 4320 {
        opts.max_height = 0;
    }
}

fn encode_frame_jpeg(
    img: &RgbImage,
    max_width: u32,
    max_height: u32,
    quality: u8,
) -> Option<(Vec<u8>, u32, u32)> {
    let src_w = img.width();
    let src_h = img.height();
    if src_w == 0 || src_h == 0 {
        return None;
    }
    let mut scale = 1.0f64;
    if max_width > 0 && src_w > max_width {
        scale = scale.min(max_width as f64 / src_w as f64);
    }
    if max_height > 0 && src_h > max_height {
        scale = scale.min(max_height as f64 / src_h as f64);
    }

    let resized;
    let out_img: &RgbImage = if scale < 0.999 {
        let out_w = ((src_w as f64 * scale).round() as u32).max(1);
        let out_h = ((src_h as f64 * scale).round() as u32).max(1);
        resized = imageops::resize(img, out_w, out_h, imageops::FilterType::Triangle);
        &resized
    } else {
        img
    };

    let mut buf = Vec::with_capacity(64 * 1024);
    let mut cursor = Cursor::new(&mut buf);
    let mut enc = JpegEncoder::new_with_quality(&mut cursor, quality);
    enc.encode(
        out_img.as_raw(),
        out_img.width(),
        out_img.height(),
        image::ExtendedColorType::Rgb8,
    )
    .ok()?;
    Some((buf, out_img.width(), out_img.height()))
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

async fn handle_clipboard(sid: String, req: DesktopClipboardMsg, tx: mpsc::Sender<AgentFrame>) {
    match req.action.as_str() {
        "write" => {
            let res = write_host_clipboard(&req.text).await;
            let payload = match res {
                Ok(()) => json!({ "action": "write", "ok": true }),
                Err(e) => json!({ "action": "write", "ok": false, "error": e }),
            };
            let _ = tx
                .send(AgentFrame {
                    frame_type: "desktop_clipboard".into(),
                    session_id: Some(sid),
                    payload: Some(payload),
                    ..Default::default()
                })
                .await;
        }
        "read" => {
            let payload = match read_host_clipboard().await {
                Ok(text) => json!({ "action": "read", "ok": true, "text": text }),
                Err(e) => json!({ "action": "read", "ok": false, "error": e }),
            };
            let _ = tx
                .send(AgentFrame {
                    frame_type: "desktop_clipboard".into(),
                    session_id: Some(sid),
                    payload: Some(payload),
                    ..Default::default()
                })
                .await;
        }
        _ => {}
    }
}

async fn read_host_clipboard() -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        let out = tokio::process::Command::new("pbpaste")
            .output()
            .await
            .map_err(|e| e.to_string())?;
        return Ok(String::from_utf8_lossy(&out.stdout).to_string());
    }
    #[cfg(target_os = "windows")]
    {
        let out = tokio::process::Command::new("powershell")
            .args(["-NoProfile", "-Command", "Get-Clipboard -Raw"])
            .output()
            .await
            .map_err(|e| e.to_string())?;
        return Ok(String::from_utf8_lossy(&out.stdout)
            .trim_end_matches("\r\n")
            .to_string());
    }
    #[cfg(target_os = "linux")]
    {
        let display = linux_x11::detect_display_env().0;
        let xauth = linux_x11::detect_display_env().1;
        for (prog, args) in [
            ("xclip", &["-o", "-selection", "clipboard"][..]),
            ("xsel", &["--clipboard", "--output"][..]),
            ("wl-paste", &["--no-newline"][..]),
        ] {
            let mut cmd = tokio::process::Command::new(prog);
            cmd.args(args);
            if let Some(ref d) = display {
                cmd.env("DISPLAY", d);
            }
            if let Some(ref x) = xauth {
                cmd.env("XAUTHORITY", x);
            }
            if let Ok(out) = tokio::time::timeout(Duration::from_secs(3), cmd.output()).await {
                if let Ok(o) = out {
                    if o.status.success() {
                        return Ok(String::from_utf8_lossy(&o.stdout).to_string());
                    }
                }
            }
        }
        Err("未找到可用的剪贴板工具（xclip/xsel/wl-paste）".into())
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    Err("当前系统暂不支持剪贴板同步".into())
}

async fn write_host_clipboard(text: &str) -> Result<(), String> {
    use tokio::io::AsyncWriteExt;
    #[cfg(target_os = "macos")]
    let candidates: &[(&str, &[&str])] = &[("pbcopy", &[])];
    #[cfg(target_os = "windows")]
    let candidates: &[(&str, &[&str])] = &[(
        "powershell",
        &[
            "-NoProfile",
            "-Command",
            "Set-Clipboard -Value ([Console]::In.ReadToEnd())",
        ],
    )];
    #[cfg(target_os = "linux")]
    let candidates: &[(&str, &[&str])] = &[
        ("xclip", &["-i", "-selection", "clipboard"]),
        ("xsel", &["--clipboard", "--input"]),
        ("wl-copy", &[]),
    ];
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    let candidates: &[(&str, &[&str])] = &[];

    for (prog, args) in candidates {
        let mut cmd = tokio::process::Command::new(prog);
        cmd.args(*args).stdin(std::process::Stdio::piped());
        #[cfg(target_os = "linux")]
        {
            let (display, xauth) = linux_x11::detect_display_env();
            if let Some(ref d) = display {
                cmd.env("DISPLAY", d);
            }
            if let Some(ref x) = xauth {
                cmd.env("XAUTHORITY", x);
            }
        }
        if let Ok(mut child) = cmd.spawn() {
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(text.as_bytes()).await;
                let _ = stdin.shutdown().await;
            }
            if let Ok(Ok(status)) =
                tokio::time::timeout(Duration::from_secs(3), child.wait()).await
            {
                if status.success() {
                    return Ok(());
                }
            }
        }
    }
    Err("未找到可用的剪贴板工具（xclip/xsel/wl-paste）".into())
}

#[cfg(target_os = "linux")]
mod linux_x11 {
    use super::*;
    use std::path::PathBuf;
    use x11rb::connection::Connection;
    use x11rb::protocol::randr::ConnectionExt as RandrExt;
    use x11rb::protocol::xproto::{
        ConnectionExt as XprotoExt, ImageFormat, ImageOrder, Screen, Visualtype,
    };
    use x11rb::protocol::xtest::ConnectionExt as XtestExt;
    use x11rb::rust_connection::RustConnection;

    #[derive(Clone, Copy)]
    struct CaptureRect {
        x: i16,
        y: i16,
        w: u16,
        h: u16,
    }

    pub fn detect_display_env() -> (Option<String>, Option<PathBuf>) {
        let display = std::env::var("DISPLAY")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .or_else(scan_x11_socket);
        let xauth = std::env::var_os("XAUTHORITY")
            .map(PathBuf::from)
            .filter(|p| p.is_file())
            .or_else(find_xauthority);
        (display, xauth)
    }

    fn scan_x11_socket() -> Option<String> {
        let entries = std::fs::read_dir("/tmp/.X11-unix").ok()?;
        let mut displays: Vec<u16> = entries
            .filter_map(Result::ok)
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                name.strip_prefix('X')?.parse::<u16>().ok()
            })
            .collect();
        displays.sort();
        displays.first().map(|d| format!(":{d}"))
    }

    fn find_xauthority() -> Option<PathBuf> {
        let mut candidates = Vec::new();
        if let Some(home) = std::env::var_os("HOME") {
            candidates.push(PathBuf::from(home).join(".Xauthority"));
        }
        if let Ok(entries) = std::fs::read_dir("/home") {
            for entry in entries.filter_map(Result::ok) {
                candidates.push(entry.path().join(".Xauthority"));
            }
        }
        candidates.push(PathBuf::from("/root/.Xauthority"));
        candidates.into_iter().find(|p| {
            std::fs::metadata(p)
                .map(|m| m.is_file() && m.len() > 0)
                .unwrap_or(false)
        })
    }

    fn connect_x11() -> anyhow::Result<(RustConnection, usize, String)> {
        let (display, xauth) = detect_display_env();
        if let Some(ref d) = display {
            if std::env::var_os("DISPLAY").is_none() {
                std::env::set_var("DISPLAY", d);
            }
        }
        if let Some(ref xa) = xauth {
            if std::env::var_os("XAUTHORITY").is_none() {
                std::env::set_var("XAUTHORITY", xa);
            }
        }
        let disp_str = display.clone().unwrap_or_else(|| ":0".to_string());
        let (conn, screen_num) = RustConnection::connect(Some(disp_str.as_str()))
            .or_else(|_| RustConnection::connect(None))?;
        Ok((conn, screen_num, disp_str))
    }

    fn find_root_visual(screen: &Screen) -> Option<Visualtype> {
        for depth in &screen.allowed_depths {
            for vis in &depth.visuals {
                if vis.visual_id == screen.root_visual {
                    return Some(*vis);
                }
            }
        }
        None
    }

    fn enumerate_sources(
        conn: &RustConnection,
        screen: &Screen,
        disp: &str,
    ) -> (Vec<DesktopSource>, HashMap<String, CaptureRect>) {
        let full = CaptureRect {
            x: 0,
            y: 0,
            w: screen.width_in_pixels,
            h: screen.height_in_pixels,
        };
        let mut sources = vec![
            DesktopSource {
                id: "auto".into(),
                label: "自动".into(),
                kind: "screen".into(),
                backend: "x11".into(),
                width: full.w as i32,
                height: full.h as i32,
                primary: true,
            },
            DesktopSource {
                id: "screen:all".into(),
                label: format!("全部屏幕 ({disp})"),
                kind: "screen".into(),
                backend: "x11".into(),
                width: full.w as i32,
                height: full.h as i32,
                primary: true,
            },
        ];
        let mut rects = HashMap::new();
        rects.insert("auto".into(), full);
        rects.insert("".into(), full);
        rects.insert("screen:all".into(), full);

        if let Ok(cookie) = conn.randr_get_monitors(screen.root, true) {
            if let Ok(reply) = cookie.reply() {
                for (idx, m) in reply.monitors.iter().enumerate() {
                    if m.width == 0 || m.height == 0 {
                        continue;
                    }
                    let id = format!("monitor:{idx}");
                    let label = if m.primary {
                        format!("显示器 {} ({}x{}, 主屏)", idx + 1, m.width, m.height)
                    } else {
                        format!("显示器 {} ({}x{})", idx + 1, m.width, m.height)
                    };
                    let rect = CaptureRect {
                        x: m.x,
                        y: m.y,
                        w: m.width,
                        h: m.height,
                    };
                    rects.insert(id.clone(), rect);
                    sources.push(DesktopSource {
                        id,
                        label,
                        kind: "monitor".into(),
                        backend: "x11-randr".into(),
                        width: m.width as i32,
                        height: m.height as i32,
                        primary: m.primary,
                    });
                }
            }
        }
        (sources, rects)
    }

    fn channel_shift_and_max(mask: u32) -> (u32, u32) {
        if mask == 0 {
            return (0, 255);
        }
        let shift = mask.trailing_zeros();
        let max = mask >> shift;
        (shift, max.max(1))
    }

    fn capture_x11_rgb(
        conn: &RustConnection,
        screen: &Screen,
        visual: &Visualtype,
        rect: CaptureRect,
    ) -> anyhow::Result<RgbImage> {
        let reply = conn
            .get_image(
                ImageFormat::Z_PIXMAP,
                screen.root,
                rect.x,
                rect.y,
                rect.w,
                rect.h,
                u32::MAX,
            )?
            .reply()?;
        let data = &reply.data;
        let w = rect.w as usize;
        let h = rect.h as usize;
        let pixels = w * h;
        if pixels == 0 {
            anyhow::bail!("empty capture rect");
        }
        let bpp = data.len() / pixels;
        if bpp < 2 || bpp > 4 {
            anyhow::bail!("unsupported X11 bytes-per-pixel: {bpp}");
        }
        let msb = conn.setup().image_byte_order == ImageOrder::MSB_FIRST;
        let (r_shift, r_max) = channel_shift_and_max(visual.red_mask);
        let (g_shift, g_max) = channel_shift_and_max(visual.green_mask);
        let (b_shift, b_max) = channel_shift_and_max(visual.blue_mask);
        let fast_bgrx = !msb
            && bpp == 4
            && visual.red_mask == 0x00ff0000
            && visual.green_mask == 0x0000ff00
            && visual.blue_mask == 0x000000ff;

        let mut rgb = vec![0u8; pixels * 3];
        if fast_bgrx {
            for i in 0..pixels {
                let s = i * 4;
                let d = i * 3;
                rgb[d] = data[s + 2];
                rgb[d + 1] = data[s + 1];
                rgb[d + 2] = data[s];
            }
        } else {
            for i in 0..pixels {
                let s = i * bpp;
                let v = match (bpp, msb) {
                    (4, false) => u32::from_le_bytes([data[s], data[s + 1], data[s + 2], data[s + 3]]),
                    (4, true) => u32::from_be_bytes([data[s], data[s + 1], data[s + 2], data[s + 3]]),
                    (3, false) => {
                        (data[s] as u32) | ((data[s + 1] as u32) << 8) | ((data[s + 2] as u32) << 16)
                    }
                    (3, true) => {
                        ((data[s] as u32) << 16) | ((data[s + 1] as u32) << 8) | (data[s + 2] as u32)
                    }
                    (2, false) => u16::from_le_bytes([data[s], data[s + 1]]) as u32,
                    (2, true) => u16::from_be_bytes([data[s], data[s + 1]]) as u32,
                    _ => 0,
                };
                let d = i * 3;
                rgb[d] = (((v & visual.red_mask) >> r_shift) * 255 / r_max) as u8;
                rgb[d + 1] = (((v & visual.green_mask) >> g_shift) * 255 / g_max) as u8;
                rgb[d + 2] = (((v & visual.blue_mask) >> b_shift) * 255 / b_max) as u8;
            }
        }
        RgbImage::from_raw(rect.w as u32, rect.h as u32, rgb)
            .ok_or_else(|| anyhow::anyhow!("failed to construct RGB image"))
    }

    fn apply_xtest_input(
        conn: &RustConnection,
        root: u32,
        rect: CaptureRect,
        ev: &DesktopInputEvent,
    ) {
        let abs_x = (ev.x + rect.x as i32).clamp(i16::MIN as i32, i16::MAX as i32) as i16;
        let abs_y = (ev.y + rect.y as i32).clamp(i16::MIN as i32, i16::MAX as i32) as i16;
        const MOTION_NOTIFY: u8 = 6;
        const BUTTON_PRESS: u8 = 4;
        const BUTTON_RELEASE: u8 = 5;
        const KEY_PRESS: u8 = 2;
        const KEY_RELEASE: u8 = 3;

        match ev.ev_type.as_str() {
            "mouse_move" => {
                let _ = conn.xtest_fake_input(MOTION_NOTIFY, 0, 0, root, abs_x, abs_y, 0);
            }
            "mouse_down" => {
                let btn = x11_button(ev.button);
                let _ = conn.xtest_fake_input(MOTION_NOTIFY, 0, 0, root, abs_x, abs_y, 0);
                let _ = conn.xtest_fake_input(BUTTON_PRESS, btn, 0, root, abs_x, abs_y, 0);
            }
            "mouse_up" => {
                let btn = x11_button(ev.button);
                let _ = conn.xtest_fake_input(MOTION_NOTIFY, 0, 0, root, abs_x, abs_y, 0);
                let _ = conn.xtest_fake_input(BUTTON_RELEASE, btn, 0, root, abs_x, abs_y, 0);
            }
            "wheel" => {
                if ev.delta_y != 0.0 {
                    let btn = if ev.delta_y < 0.0 { 4 } else { 5 };
                    let _ = conn.xtest_fake_input(BUTTON_PRESS, btn, 0, root, abs_x, abs_y, 0);
                    let _ = conn.xtest_fake_input(BUTTON_RELEASE, btn, 0, root, abs_x, abs_y, 0);
                }
                if ev.delta_x != 0.0 {
                    let btn = if ev.delta_x < 0.0 { 6 } else { 7 };
                    let _ = conn.xtest_fake_input(BUTTON_PRESS, btn, 0, root, abs_x, abs_y, 0);
                    let _ = conn.xtest_fake_input(BUTTON_RELEASE, btn, 0, root, abs_x, abs_y, 0);
                }
            }
            "key_down" => {
                let kc = x11_keycode(&ev.code, &ev.key);
                if kc != 0 {
                    let _ = conn.xtest_fake_input(KEY_PRESS, kc, 0, root, 0, 0, 0);
                }
            }
            "key_up" => {
                let kc = x11_keycode(&ev.code, &ev.key);
                if kc != 0 {
                    let _ = conn.xtest_fake_input(KEY_RELEASE, kc, 0, root, 0, 0, 0);
                }
            }
            _ => {}
        }
        let _ = conn.flush();
    }

    fn x11_button(button: i32) -> u8 {
        match button {
            1 => 2,
            2 => 3,
            3 => 8,
            4 => 9,
            _ => 1,
        }
    }

    fn x11_keycode(code: &str, key: &str) -> u8 {
        let mut c = code.to_string();
        if (c.is_empty() || c == "Unidentified") && key.len() == 1 {
            let b = key.as_bytes()[0];
            if b.is_ascii_lowercase() {
                c = format!("Key{}", (b - b'a' + b'A') as char);
            } else if b.is_ascii_uppercase() {
                c = format!("Key{}", b as char);
            } else if b.is_ascii_digit() {
                c = format!("Digit{}", b as char);
            }
        }
        match c.as_str() {
            "KeyA" => 38, "KeyB" => 56, "KeyC" => 54, "KeyD" => 40, "KeyE" => 26,
            "KeyF" => 41, "KeyG" => 42, "KeyH" => 43, "KeyI" => 31, "KeyJ" => 44,
            "KeyK" => 45, "KeyL" => 46, "KeyM" => 58, "KeyN" => 57, "KeyO" => 32,
            "KeyP" => 33, "KeyQ" => 24, "KeyR" => 27, "KeyS" => 39, "KeyT" => 28,
            "KeyU" => 30, "KeyV" => 55, "KeyW" => 25, "KeyX" => 53, "KeyY" => 29,
            "KeyZ" => 52,
            "Digit1" => 10, "Digit2" => 11, "Digit3" => 12, "Digit4" => 13, "Digit5" => 14,
            "Digit6" => 15, "Digit7" => 16, "Digit8" => 17, "Digit9" => 18, "Digit0" => 19,
            "Escape" => 9, "Backspace" => 22, "Tab" => 23, "Enter" => 36, "NumpadEnter" => 104,
            "ControlLeft" => 37, "ShiftLeft" => 50, "ShiftRight" => 62, "AltLeft" => 64,
            "Space" => 65, "CapsLock" => 66,
            "F1" => 67, "F2" => 68, "F3" => 69, "F4" => 70, "F5" => 71, "F6" => 72,
            "F7" => 73, "F8" => 74, "F9" => 75, "F10" => 76, "F11" => 95, "F12" => 96,
            "Home" => 110, "ArrowUp" => 111, "PageUp" => 112, "ArrowLeft" => 113,
            "ArrowRight" => 114, "End" => 115, "ArrowDown" => 116, "PageDown" => 117,
            "Insert" => 118, "Delete" => 119, "MetaLeft" | "OSLeft" => 133,
            "MetaRight" | "OSRight" => 134, "ContextMenu" => 135, "NumLock" => 77,
            "ScrollLock" => 78, "IntlBackslash" => 94, "PrintScreen" => 107, "Pause" => 127,
            "ControlRight" => 105, "AltRight" => 108, "Minus" => 20, "Equal" => 21,
            "BracketLeft" => 34, "BracketRight" => 35, "Backslash" => 51, "Semicolon" => 47,
            "Quote" => 48, "Backquote" => 49, "Comma" => 59, "Period" => 60, "Slash" => 61,
            "Numpad0" => 90, "Numpad1" => 87, "Numpad2" => 88, "Numpad3" => 89,
            "Numpad4" => 83, "Numpad5" => 84, "Numpad6" => 85, "Numpad7" => 79,
            "Numpad8" => 80, "Numpad9" => 81, "NumpadAdd" => 86, "NumpadSubtract" => 82,
            "NumpadMultiply" => 63, "NumpadDivide" => 106, "NumpadDecimal" => 91,
            _ => 0,
        }
    }

    pub fn run_session(
        sid: String,
        mut opts: DesktopOpenOpts,
        stop: Arc<AtomicBool>,
        cmd_rx: std::sync::mpsc::Receiver<SessionCmd>,
        tx: mpsc::Sender<AgentFrame>,
    ) {
        let (conn, screen_num, disp) = match connect_x11() {
            Ok(v) => v,
            Err(e) => {
                let _ = tx.blocking_send(AgentFrame {
                    frame_type: "desktop_closed".into(),
                    session_id: Some(sid),
                    error: Some(format!("无法打开 X11 桌面采集: {e}")),
                    ..Default::default()
                });
                return;
            }
        };
        let screen = conn.setup().roots[screen_num].clone();
        let Some(visual) = find_root_visual(&screen) else {
            let _ = tx.blocking_send(AgentFrame {
                frame_type: "desktop_closed".into(),
                session_id: Some(sid),
                error: Some("无法识别 X11 根窗口像素格式".into()),
                ..Default::default()
            });
            return;
        };

        let xtest_ok = !opts.thumbnail
            && conn
                .xtest_get_version(2, 2)
                .ok()
                .and_then(|c| c.reply().ok())
                .is_some();
        let (mut sources, mut rects) = enumerate_sources(&conn, &screen, &disp);
        let mut active_source = if rects.contains_key(&opts.source) {
            opts.source.clone()
        } else {
            "auto".to_string()
        };
        let mut rect = *rects
            .get(&active_source)
            .unwrap_or(&CaptureRect {
                x: 0,
                y: 0,
                w: screen.width_in_pixels,
                h: screen.height_in_pixels,
            });

        let mut sent_sources = false;
        let mut last_hash: u64 = 0;
        let mut last_emit = Instant::now() - Duration::from_secs(10);
        let mut force_next = true;

        while !stop.load(Ordering::Relaxed) {
            let tick_start = Instant::now();

            // Drain pending control/input commands first for snappy interaction.
            while let Ok(cmd) = cmd_rx.try_recv() {
                match cmd {
                    SessionCmd::Config(patch) => {
                        if let Some(fps) = patch.fps {
                            if (1..=60).contains(&fps) {
                                opts.fps = fps;
                            }
                        }
                        if let Some(q) = patch.quality {
                            if (10..=95).contains(&q) {
                                opts.quality = q;
                            }
                        }
                        if let Some(mw) = patch.max_width {
                            if mw <= 7680 {
                                opts.max_width = mw;
                            }
                        }
                        if let Some(mh) = patch.max_height {
                            if mh <= 4320 {
                                opts.max_height = mh;
                            }
                        }
                        if let Some(src) = patch.source {
                            let (next_sources, next_rects) =
                                enumerate_sources(&conn, &screen, &disp);
                            sources = next_sources;
                            rects = next_rects;
                            if let Some(&r) = rects.get(&src) {
                                active_source = src;
                                rect = r;
                                sent_sources = false;
                            }
                        }
                        force_next = true;
                    }
                    SessionCmd::Input(ev) => {
                        if xtest_ok {
                            apply_xtest_input(&conn, screen.root, rect, &ev);
                        }
                    }
                }
            }

            if let Ok(rgb) = capture_x11_rgb(&conn, &screen, &visual, rect) {
                if let Some((jpeg_bytes, out_w, out_h)) =
                    encode_frame_jpeg(&rgb, opts.max_width, opts.max_height, opts.quality)
                {
                    let h = fnv1a_64(&jpeg_bytes);
                    let now = Instant::now();
                    if force_next || h != last_hash || now.duration_since(last_emit) >= Duration::from_secs(2) {
                        last_hash = h;
                        last_emit = now;
                        force_next = false;

                        let mut meta = json!({
                            "width": out_w,
                            "height": out_h,
                            "sourceWidth": rect.w,
                            "sourceHeight": rect.h,
                            "boundsX": rect.x,
                            "boundsY": rect.y,
                            "format": "jpeg",
                            "viewOnly": !xtest_ok,
                            "inputBackend": if xtest_ok { "x11-xtest" } else { "" },
                            "source": active_source,
                            "ts": chrono::Utc::now().timestamp_millis(),
                        });
                        if !sent_sources {
                            if let Some(obj) = meta.as_object_mut() {
                                obj.insert("sources".into(), json!(sources));
                            }
                            sent_sources = true;
                        }

                        let b64 = base64::engine::general_purpose::STANDARD.encode(&jpeg_bytes);
                        if tx
                            .blocking_send(AgentFrame {
                                frame_type: "desktop_frame".into(),
                                session_id: Some(sid.clone()),
                                payload: Some(meta),
                                data: Some(b64),
                                ..Default::default()
                            })
                            .is_err()
                        {
                            break;
                        }
                    }
                }
            }

            let frame_interval = Duration::from_millis((1000 / opts.fps.max(1)) as u64);
            let elapsed = tick_start.elapsed();
            if elapsed < frame_interval {
                let wait = frame_interval - elapsed;
                // Wait on cmd_rx so mouse/keyboard events apply with ~0ms latency!
                if let Ok(cmd) = cmd_rx.recv_timeout(wait) {
                    match cmd {
                        SessionCmd::Config(patch) => {
                            if let Some(fps) = patch.fps {
                                if (1..=60).contains(&fps) {
                                    opts.fps = fps;
                                }
                            }
                            if let Some(q) = patch.quality {
                                if (10..=95).contains(&q) {
                                    opts.quality = q;
                                }
                            }
                            if let Some(mw) = patch.max_width {
                                if mw <= 7680 {
                                    opts.max_width = mw;
                                }
                            }
                            if let Some(mh) = patch.max_height {
                                if mh <= 4320 {
                                    opts.max_height = mh;
                                }
                            }
                            if let Some(src) = patch.source {
                                if let Some(&r) = rects.get(&src) {
                                    active_source = src;
                                    rect = r;
                                    sent_sources = false;
                                }
                            }
                            force_next = true;
                        }
                        SessionCmd::Input(ev) => {
                            if xtest_ok {
                                apply_xtest_input(&conn, screen.root, rect, &ev);
                            }
                        }
                    }
                }
            }
        }
    }
}
