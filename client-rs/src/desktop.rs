use std::collections::HashMap;
use std::io::{BufRead, BufReader, Cursor, Read, Write};
use std::net::SocketAddr;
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
    #[serde(default)]
    prevent_sleep: bool,
    #[serde(default)]
    lock_on_disconnect: bool,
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
            prevent_sleep: false,
            lock_on_disconnect: false,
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
    #[serde(default)]
    request_id: Option<u32>,
    fps: Option<u32>,
    quality: Option<u8>,
    max_width: Option<u32>,
    max_height: Option<u32>,
    source: Option<String>,
    #[serde(default)]
    prevent_sleep: Option<bool>,
    #[serde(default)]
    lock_on_disconnect: Option<bool>,
}

/// Returns true when `next` should supersede `prev` using 32-bit wrap-around
/// arithmetic. `0` is treated as unsequenced (legacy caller) and always accepted.
fn is_newer_request_id(prev: u32, next: u32) -> bool {
    if next == 0 || prev == 0 {
        return true;
    }
    next != prev && next.wrapping_sub(prev) < 0x8000_0000
}

/// Applies a config patch, supporting `fps == 0` pause / `1..=60` resume and
/// monotonic `request_id` filtering. Returns `false` if the patch was stale.
fn apply_desktop_config_patch(
    opts: &mut DesktopOpenOpts,
    paused: &mut bool,
    last_request_id: &mut u32,
    patch: &DesktopConfigPatch,
) -> bool {
    if let Some(req_id) = patch.request_id {
        if req_id != 0 {
            if !is_newer_request_id(*last_request_id, req_id) {
                return false;
            }
            *last_request_id = req_id;
        }
    }
    if let Some(fps) = patch.fps {
        if fps == 0 {
            *paused = true;
        } else if (1..=60).contains(&fps) {
            *paused = false;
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
    if let Some(ps) = patch.prevent_sleep {
        opts.prevent_sleep = ps;
    }
    if let Some(lod) = patch.lock_on_disconnect {
        opts.lock_on_disconnect = lod;
    }
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DesktopInputEvent {
    #[serde(rename = "type", default)]
    pub(crate) ev_type: String,
    #[serde(default)]
    pub(crate) x: i32,
    #[serde(default)]
    pub(crate) y: i32,
    #[serde(default)]
    pub(crate) button: i32,
    #[serde(default)]
    pub(crate) delta_x: f64,
    #[serde(default)]
    pub(crate) delta_y: f64,
    #[serde(default)]
    pub(crate) key: String,
    #[serde(default)]
    pub(crate) code: String,
    #[serde(default)]
    pub(crate) text: String,
}

/// Tracks held keyboard keys and mouse buttons so blur (`release_all`) or
/// session disconnect automatically releases every held input (non-modifiers
/// before modifiers, then mouse buttons) to prevent stuck keys.
#[derive(Debug, Default)]
struct HeldInputTracker {
    held_keys: HashMap<String, DesktopInputEvent>,
    held_buttons: HashMap<i32, DesktopInputEvent>,
}

impl HeldInputTracker {
    fn key_identity(ev: &DesktopInputEvent) -> String {
        if !ev.code.is_empty() && ev.code != "Unidentified" {
            return ev.code.clone();
        }
        if ev.key.len() == 1 && ev.key.as_bytes()[0].is_ascii_lowercase() {
            return ev.key.to_ascii_uppercase();
        }
        ev.key.clone()
    }

    fn is_modifier(id: &str) -> bool {
        matches!(
            id,
            "ShiftLeft"
                | "ShiftRight"
                | "Shift"
                | "ControlLeft"
                | "ControlRight"
                | "Control"
                | "AltLeft"
                | "AltRight"
                | "Alt"
                | "AltGraph"
                | "MetaLeft"
                | "MetaRight"
                | "Meta"
                | "OSLeft"
                | "OSRight"
        )
    }

    fn record(&mut self, ev: &DesktopInputEvent) {
        match ev.ev_type.as_str() {
            "key_down" => {
                let id = Self::key_identity(ev);
                if !id.is_empty() {
                    self.held_keys.insert(id, ev.clone());
                }
            }
            "key_up" => {
                let id = Self::key_identity(ev);
                self.held_keys.remove(&id);
            }
            "mouse_down" => {
                self.held_buttons.insert(ev.button, ev.clone());
            }
            "mouse_up" => {
                self.held_buttons.remove(&ev.button);
            }
            _ => {}
        }
    }

    fn drain_release_events(&mut self) -> Vec<DesktopInputEvent> {
        let mut out = Vec::with_capacity(self.held_keys.len() + self.held_buttons.len());
        for want_modifier in [false, true] {
            for (id, ev) in &self.held_keys {
                if Self::is_modifier(id) == want_modifier {
                    let mut up = ev.clone();
                    up.ev_type = "key_up".to_string();
                    out.push(up);
                }
            }
        }
        for ev in self.held_buttons.values() {
            let mut up = ev.clone();
            up.ev_type = "mouse_up".to_string();
            out.push(up);
        }
        self.held_keys.clear();
        self.held_buttons.clear();
        out
    }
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

/// Derive the loopback JPEG/input helper capture port from the Weylus helper address
/// (e.g. `127.0.0.1:1701` -> `127.0.0.1:1801`), staying outside Weylus's `1701..=1720` range.
pub fn helper_capture_addr(weylus_addr: SocketAddr) -> SocketAddr {
    let port = if weylus_addr.port() <= u16::MAX - 100 {
        weylus_addr.port() + 100
    } else {
        weylus_addr.port().saturating_sub(100).max(1024)
    };
    SocketAddr::new(weylus_addr.ip(), port)
}

#[allow(dead_code)]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HelperCaptureReq {
    op: String,
    #[serde(default)]
    max_width: u32,
    #[serde(default)]
    max_height: u32,
    #[serde(default)]
    quality: u8,
    #[serde(default)]
    vx: i32,
    #[serde(default)]
    vy: i32,
    #[serde(default)]
    vw: i32,
    #[serde(default)]
    vh: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    event: Option<DesktopInputEvent>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct HelperCaptureMeta {
    ok: bool,
    #[serde(default)]
    width: u32,
    #[serde(default)]
    height: u32,
    #[serde(default)]
    source_width: i32,
    #[serde(default)]
    source_height: i32,
    #[serde(default)]
    bounds_x: i32,
    #[serde(default)]
    bounds_y: i32,
    #[serde(default)]
    len: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[allow(dead_code)]
fn write_helper_response<W: Write>(
    writer: &mut W,
    meta: &HelperCaptureMeta,
    payload: &[u8],
) -> std::io::Result<()> {
    let line = serde_json::to_string(meta)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    writer.write_all(line.as_bytes())?;
    writer.write_all(b"\n")?;
    if !payload.is_empty() {
        writer.write_all(payload)?;
    }
    writer.flush()
}

#[allow(dead_code)]
fn read_helper_response<R: Read>(
    reader: R,
) -> anyhow::Result<(HelperCaptureMeta, Vec<u8>)> {
    const MAX_HELPER_FRAME_BYTES: usize = 32 * 1024 * 1024;
    let mut br = BufReader::new(reader);
    let mut line = String::new();
    let n = br.read_line(&mut line)?;
    if n == 0 {
        anyhow::bail!("helper closed connection before sending header");
    }
    let meta: HelperCaptureMeta = serde_json::from_str(line.trim())?;
    if !meta.ok {
        anyhow::bail!(
            "{}",
            meta.error
                .unwrap_or_else(|| "helper capture request failed".into())
        );
    }
    if meta.len > MAX_HELPER_FRAME_BYTES {
        anyhow::bail!("helper frame too large: {} bytes", meta.len);
    }
    let mut buf = vec![0u8; meta.len];
    if meta.len > 0 {
        br.read_exact(&mut buf)?;
    }
    Ok((meta, buf))
}

#[derive(Clone, Default)]
pub struct DesktopManager {
    sessions: Arc<Mutex<HashMap<String, DesktopSessionHandle>>>,
    external_capture_addr: Option<SocketAddr>,
}

impl DesktopManager {
    #[allow(dead_code)]
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_external_capture(external_capture_addr: Option<SocketAddr>) -> Self {
        Self {
            sessions: Arc::new(Mutex::new(HashMap::new())),
            external_capture_addr,
        }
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
        let external_capture_addr = self.external_capture_addr;
        std::thread::Builder::new()
            .name(format!("auroraops-desktop-{}", &sid[..sid.len().min(8)]))
            .spawn(move || {
                let _ = external_capture_addr;
                #[cfg(target_os = "linux")]
                linux_x11::run_session(sid.clone(), opts, stop, cmd_rx, tx);
                #[cfg(target_os = "windows")]
                windows_gdi::run_session(sid.clone(), opts, stop, cmd_rx, tx, external_capture_addr);
                #[cfg(target_os = "macos")]
                macos_cg::run_session(sid.clone(), opts, stop, cmd_rx, tx);
                #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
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

fn parallel_bgrx_to_rgb(src: &[u8], dst: &mut [u8], pixels: usize) {
    const PARALLEL_PIXEL_THRESHOLD: usize = 512 * 512;
    let max_pixels = pixels.min(src.len() / 4).min(dst.len() / 3);
    if max_pixels == 0 {
        return;
    }
    let workers = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1)
        .min(16);
    if workers <= 1 || max_pixels < PARALLEL_PIXEL_THRESHOLD {
        for (s, d) in src[..max_pixels * 4]
            .chunks_exact(4)
            .zip(dst[..max_pixels * 3].chunks_exact_mut(3))
        {
            d[0] = s[2];
            d[1] = s[1];
            d[2] = s[0];
        }
        return;
    }
    let pixels_per_worker = max_pixels.div_ceil(workers);
    std::thread::scope(|scope| {
        for (chunk_idx, dst_chunk) in dst[..max_pixels * 3]
            .chunks_mut(pixels_per_worker * 3)
            .enumerate()
        {
            let start_px = chunk_idx * pixels_per_worker;
            let count_px = dst_chunk.len() / 3;
            let src_chunk = &src[start_px * 4..(start_px + count_px) * 4];
            scope.spawn(move || {
                for (s, d) in src_chunk.chunks_exact(4).zip(dst_chunk.chunks_exact_mut(3)) {
                    d[0] = s[2];
                    d[1] = s[1];
                    d[2] = s[0];
                }
            });
        }
    });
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

pub(crate) async fn read_host_clipboard() -> Result<String, String> {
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
        let (display, xauth) = linux_x11::detect_display_env();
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

pub(crate) async fn write_host_clipboard(text: &str) -> Result<(), String> {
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

    pub(super) fn connect_x11_pub() -> anyhow::Result<(RustConnection, usize, String)> {
        connect_x11()
    }

    pub(super) fn find_root_visual_pub(screen: &Screen) -> Option<Visualtype> {
        find_root_visual(screen)
    }

    pub(super) fn enumerate_sources_pub(
        conn: &RustConnection,
        screen: &Screen,
        disp: &str,
    ) -> (Vec<DesktopSource>, HashMap<String, (i16, i16, u16, u16)>) {
        let (sources, rects) = enumerate_sources(conn, screen, disp);
        let mapped = rects
            .into_iter()
            .map(|(k, r)| (k, (r.x, r.y, r.w, r.h)))
            .collect();
        (sources, mapped)
    }

    pub(super) fn capture_x11_rgb_pub(
        conn: &RustConnection,
        screen: &Screen,
        visual: &Visualtype,
        rect: (i16, i16, u16, u16),
    ) -> anyhow::Result<RgbImage> {
        capture_x11_rgb(
            conn,
            screen,
            visual,
            CaptureRect {
                x: rect.0,
                y: rect.1,
                w: rect.2,
                h: rect.3,
            },
        )
    }

    pub(super) fn apply_xtest_input_pub(
        conn: &RustConnection,
        root: u32,
        rect: (i16, i16, u16, u16),
        ev: &DesktopInputEvent,
    ) {
        apply_xtest_input(
            conn,
            root,
            CaptureRect {
                x: rect.0,
                y: rect.1,
                w: rect.2,
                h: rect.3,
            },
            ev,
        );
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
            parallel_bgrx_to_rgb(&data, &mut rgb, pixels);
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
        const WHEEL_STEP: f64 = 60.0;

        // Drain queued X11 events (e.g. MappingNotify) so the connection buffer never stalls.
        while conn.poll_for_event().ok().flatten().is_some() {}

        static WHEEL_ACC: std::sync::OnceLock<std::sync::Mutex<(f64, f64)>> =
            std::sync::OnceLock::new();
        let wheel_acc = WHEEL_ACC.get_or_init(|| std::sync::Mutex::new((0.0, 0.0)));

        match ev.ev_type.as_str() {
            "mouse_move" => {
                let _ = conn.xtest_fake_input(MOTION_NOTIFY, 0, 0, root, abs_x, abs_y, 0);
            }
            "mouse_delta" => {
                let rx = ev.x.clamp(i16::MIN as i32, i16::MAX as i32) as i16;
                let ry = ev.y.clamp(i16::MIN as i32, i16::MAX as i32) as i16;
                let _ = conn.xtest_fake_input(MOTION_NOTIFY, 1, 0, root, rx, ry, 0);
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
                if let Ok(mut acc) = wheel_acc.lock() {
                    let add = |a: f64, d: f64| if a * d < 0.0 { d } else { a + d };
                    if ev.delta_y != 0.0 {
                        let d = if ev.delta_y.abs() >= WHEEL_STEP {
                            ev.delta_y
                        } else {
                            ev.delta_y * 1.5
                        };
                        acc.1 = add(acc.1, d);
                        while acc.1.abs() >= WHEEL_STEP {
                            let btn = if acc.1 < 0.0 { 4 } else { 5 };
                            let _ = conn.xtest_fake_input(BUTTON_PRESS, btn, 0, root, abs_x, abs_y, 0);
                            let _ = conn.xtest_fake_input(BUTTON_RELEASE, btn, 0, root, abs_x, abs_y, 0);
                            acc.1 -= WHEEL_STEP * acc.1.signum();
                        }
                    }
                    if ev.delta_x != 0.0 {
                        let d = if ev.delta_x.abs() >= WHEEL_STEP {
                            ev.delta_x
                        } else {
                            ev.delta_x * 1.5
                        };
                        acc.0 = add(acc.0, d);
                        while acc.0.abs() >= WHEEL_STEP {
                            let btn = if acc.0 < 0.0 { 6 } else { 7 };
                            let _ = conn.xtest_fake_input(BUTTON_PRESS, btn, 0, root, abs_x, abs_y, 0);
                            let _ = conn.xtest_fake_input(BUTTON_RELEASE, btn, 0, root, abs_x, abs_y, 0);
                            acc.0 -= WHEEL_STEP * acc.0.signum();
                        }
                    }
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
            "text" => {
                const SHIFT_L: u8 = 50;
                for ch in ev.text.chars() {
                    let (kc, shift) = match ch {
                        '\r' | '\n' => (36, false),
                        '\t' => (23, false),
                        ' ' => (65, false),
                        'a'..='z' => (x11_keycode("", &ch.to_string()), false),
                        'A'..='Z' => (x11_keycode("", &ch.to_string()), true),
                        '0'..='9' => (x11_keycode("", &ch.to_string()), false),
                        _ => (0, false),
                    };
                    if kc != 0 {
                        if shift {
                            let _ = conn.xtest_fake_input(KEY_PRESS, SHIFT_L, 0, root, 0, 0, 0);
                        }
                        let _ = conn.xtest_fake_input(KEY_PRESS, kc, 0, root, 0, 0, 0);
                        let _ = conn.xtest_fake_input(KEY_RELEASE, kc, 0, root, 0, 0, 0);
                        if shift {
                            let _ = conn.xtest_fake_input(KEY_RELEASE, SHIFT_L, 0, root, 0, 0, 0);
                        }
                    }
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
        let mut paused = false;
        let mut last_request_id: u32 = 0;
        let mut held_inputs = HeldInputTracker::default();

        let dispatch_input =
            |ev: &DesktopInputEvent, cur_rect: CaptureRect, tracker: &mut HeldInputTracker| {
                if !xtest_ok {
                    return;
                }
                if ev.ev_type == "release_all" {
                    for rel in tracker.drain_release_events() {
                        apply_xtest_input(&conn, screen.root, cur_rect, &rel);
                    }
                    return;
                }
                if ev.ev_type == "text_input" {
                    if !ev.text.is_empty() {
                        let mut cmd = std::process::Command::new("xdotool");
                        cmd.args(["type", "--clearmodifiers", "--delay", "0", "--", &ev.text]);
                        if !disp.is_empty() {
                            cmd.env("DISPLAY", &disp);
                        }
                        let _ = cmd.status();
                    }
                    return;
                }
                tracker.record(ev);
                apply_xtest_input(&conn, screen.root, cur_rect, ev);
            };

        while !stop.load(Ordering::Relaxed) {
            let tick_start = Instant::now();

            // Drain pending control/input commands first for snappy interaction.
            while let Ok(cmd) = cmd_rx.try_recv() {
                match cmd {
                    SessionCmd::Config(patch) => {
                        if !apply_desktop_config_patch(
                            &mut opts,
                            &mut paused,
                            &mut last_request_id,
                            &patch,
                        ) {
                            continue;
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
                        if !paused {
                            force_next = true;
                        }
                    }
                    SessionCmd::Input(ev) => {
                        dispatch_input(&ev, rect, &mut held_inputs);
                    }
                }
            }

            if paused {
                if let Ok(cmd) = cmd_rx.recv_timeout(Duration::from_millis(100)) {
                    match cmd {
                        SessionCmd::Config(patch) => {
                            if apply_desktop_config_patch(
                                &mut opts,
                                &mut paused,
                                &mut last_request_id,
                                &patch,
                            ) && !paused
                            {
                                force_next = true;
                            }
                        }
                        SessionCmd::Input(ev) => {
                            dispatch_input(&ev, rect, &mut held_inputs);
                        }
                    }
                }
                continue;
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

#[cfg(target_os = "windows")]
pub use windows_gdi::serve_helper_capture;

#[cfg(target_os = "windows")]
mod windows_gdi {
    use super::*;
    use std::net::{TcpListener, TcpStream};
    use windows_sys::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC,
        GetDIBits, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
        SRCCOPY,
    };
    use windows_sys::Win32::System::StationsAndDesktops::{
        CloseDesktop, OpenInputDesktop, SetThreadDesktop, HDESK,
    };
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYEVENTF_KEYUP,
        MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
        MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN,
        MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_VIRTUALDESK, MOUSEEVENTF_WHEEL, MOUSEINPUT,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetSystemMetrics, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN,
        SM_YVIRTUALSCREEN,
    };

    const DESKTOP_CAPTURE_ACCESS: u32 = 0x01FF;

    pub(super) struct InputDesktopGuard(HDESK);

    impl Drop for InputDesktopGuard {
        fn drop(&mut self) {
            unsafe {
                if !self.0.is_null() {
                    CloseDesktop(self.0);
                }
            }
        }
    }

    fn attach_thread_to_input_desktop() -> Option<InputDesktopGuard> {
        unsafe {
            let desktop = OpenInputDesktop(0, 0, DESKTOP_CAPTURE_ACCESS);
            if desktop.is_null() {
                return None;
            }
            let _ = SetThreadDesktop(desktop);
            Some(InputDesktopGuard(desktop))
        }
    }

    pub(super) fn attach_input_desktop_pub() -> Option<InputDesktopGuard> {
        attach_thread_to_input_desktop()
    }

    pub(super) fn virtual_rect_pub() -> (i32, i32, i32, i32) {
        virtual_rect()
    }

    pub(super) fn capture_gdi_rgb_pub(x: i32, y: i32, w: i32, h: i32) -> anyhow::Result<RgbImage> {
        capture_gdi_rgb(x, y, w, h)
    }

    pub(super) fn apply_win_input_pub(vx: i32, vy: i32, vw: i32, vh: i32, ev: &DesktopInputEvent) {
        apply_win_input(vx, vy, vw, vh, ev);
    }

    fn virtual_rect() -> (i32, i32, i32, i32) {
        unsafe {
            let x = GetSystemMetrics(SM_XVIRTUALSCREEN);
            let y = GetSystemMetrics(SM_YVIRTUALSCREEN);
            let w = GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1);
            let h = GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1);
            (x, y, w, h)
        }
    }

    fn capture_gdi_rgb(x: i32, y: i32, w: i32, h: i32) -> anyhow::Result<RgbImage> {
        if w <= 0 || h <= 0 {
            anyhow::bail!("invalid GDI capture size");
        }
        unsafe {
            let hdc_screen = GetDC(std::ptr::null_mut());
            if hdc_screen.is_null() {
                anyhow::bail!("GetDC failed");
            }
            let hdc_mem = CreateCompatibleDC(hdc_screen);
            let hbm = CreateCompatibleBitmap(hdc_screen, w, h);
            let old = SelectObject(hdc_mem, hbm);
            let ok = BitBlt(hdc_mem, 0, 0, w, h, hdc_screen, x, y, SRCCOPY) != 0;
            let mut bi: BITMAPINFO = std::mem::zeroed();
            bi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
            bi.bmiHeader.biWidth = w;
            bi.bmiHeader.biHeight = -h; // top-down
            bi.bmiHeader.biPlanes = 1;
            bi.bmiHeader.biBitCount = 32;
            bi.bmiHeader.biCompression = BI_RGB;
            let mut bgra = vec![0u8; (w as usize) * (h as usize) * 4];
            let rows = if ok {
                GetDIBits(
                    hdc_mem,
                    hbm,
                    0,
                    h as u32,
                    bgra.as_mut_ptr() as *mut _,
                    &mut bi,
                    DIB_RGB_COLORS,
                )
            } else {
                0
            };
            SelectObject(hdc_mem, old);
            DeleteObject(hbm);
            DeleteDC(hdc_mem);
            ReleaseDC(std::ptr::null_mut(), hdc_screen);
            if rows <= 0 {
                anyhow::bail!("BitBlt/GetDIBits failed");
            }
            let pixels = (w as usize) * (h as usize);
            let mut rgb = vec![0u8; pixels * 3];
            parallel_bgrx_to_rgb(&bgra, &mut rgb, pixels);
            RgbImage::from_raw(w as u32, h as u32, rgb)
                .ok_or_else(|| anyhow::anyhow!("failed to construct RGB image"))
        }
    }

    fn apply_win_input(vx: i32, vy: i32, vw: i32, vh: i32, ev: &DesktopInputEvent) {
        let norm_x = (((ev.x as i64) * 65535) / (vw.max(2) as i64 - 1)).clamp(0, 65535) as i32;
        let norm_y = (((ev.y as i64) * 65535) / (vh.max(2) as i64 - 1)).clamp(0, 65535) as i32;
        let _ = (vx, vy);
        let send_mouse = |flags: u32, mouse_data: u32| {
            let input = INPUT {
                r#type: INPUT_MOUSE,
                Anonymous: INPUT_0 {
                    mi: MOUSEINPUT {
                        dx: norm_x,
                        dy: norm_y,
                        mouseData: mouse_data,
                        dwFlags: flags | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            };
            unsafe {
                SendInput(1, &input, std::mem::size_of::<INPUT>() as i32);
            }
        };
        const MOUSEEVENTF_XDOWN: u32 = 0x0080;
        const MOUSEEVENTF_XUP: u32 = 0x0100;
        const KEYEVENTF_EXTENDEDKEY: u32 = 0x0001;
        const KEYEVENTF_UNICODE: u32 = 0x0004;

        match ev.ev_type.as_str() {
            "mouse_move" => send_mouse(MOUSEEVENTF_MOVE, 0),
            "mouse_down" => match ev.button {
                1 => send_mouse(MOUSEEVENTF_MOVE | MOUSEEVENTF_MIDDLEDOWN, 0),
                2 => send_mouse(MOUSEEVENTF_MOVE | MOUSEEVENTF_RIGHTDOWN, 0),
                3 => send_mouse(MOUSEEVENTF_MOVE | MOUSEEVENTF_XDOWN, 1),
                4 => send_mouse(MOUSEEVENTF_MOVE | MOUSEEVENTF_XDOWN, 2),
                _ => send_mouse(MOUSEEVENTF_MOVE | MOUSEEVENTF_LEFTDOWN, 0),
            },
            "mouse_up" => match ev.button {
                1 => send_mouse(MOUSEEVENTF_MOVE | MOUSEEVENTF_MIDDLEUP, 0),
                2 => send_mouse(MOUSEEVENTF_MOVE | MOUSEEVENTF_RIGHTUP, 0),
                3 => send_mouse(MOUSEEVENTF_MOVE | MOUSEEVENTF_XUP, 1),
                4 => send_mouse(MOUSEEVENTF_MOVE | MOUSEEVENTF_XUP, 2),
                _ => send_mouse(MOUSEEVENTF_MOVE | MOUSEEVENTF_LEFTUP, 0),
            },
            "wheel" => {
                if ev.delta_y != 0.0 {
                    let raw = (-ev.delta_y * 1.2).round() as i32;
                    let delta = if raw == 0 {
                        if ev.delta_y < 0.0 { 30 } else { -30 }
                    } else {
                        raw.clamp(-600, 600)
                    };
                    send_mouse(MOUSEEVENTF_WHEEL, delta as u32);
                }
                if ev.delta_x != 0.0 {
                    let raw = (ev.delta_x * 1.2).round() as i32;
                    let delta = if raw == 0 {
                        if ev.delta_x > 0.0 { 30 } else { -30 }
                    } else {
                        raw.clamp(-600, 600)
                    };
                    send_mouse(MOUSEEVENTF_HWHEEL, delta as u32);
                }
            }
            "key_down" | "key_up" => {
                if let Some((vk, extended)) = win_vk(&ev.code, &ev.key) {
                    let mut flags = if ev.ev_type == "key_up" {
                        KEYEVENTF_KEYUP
                    } else {
                        0
                    };
                    if extended {
                        flags |= KEYEVENTF_EXTENDEDKEY;
                    }
                    let input = INPUT {
                        r#type: INPUT_KEYBOARD,
                        Anonymous: INPUT_0 {
                            ki: KEYBDINPUT {
                                wVk: vk,
                                wScan: 0,
                                dwFlags: flags,
                                time: 0,
                                dwExtraInfo: 0,
                            },
                        },
                    };
                    unsafe {
                        SendInput(1, &input, std::mem::size_of::<INPUT>() as i32);
                    }
                }
            }
            "text" => {
                let mut inputs: Vec<INPUT> = Vec::new();
                for ch in ev.text.chars() {
                    if ch == '\r' || ch == '\n' {
                        for flags in [0u32, KEYEVENTF_KEYUP] {
                            inputs.push(INPUT {
                                r#type: INPUT_KEYBOARD,
                                Anonymous: INPUT_0 {
                                    ki: KEYBDINPUT {
                                        wVk: 0x0D,
                                        wScan: 0,
                                        dwFlags: flags,
                                        time: 0,
                                        dwExtraInfo: 0,
                                    },
                                },
                            });
                        }
                        continue;
                    }
                    if ch == '\t' {
                        for flags in [0u32, KEYEVENTF_KEYUP] {
                            inputs.push(INPUT {
                                r#type: INPUT_KEYBOARD,
                                Anonymous: INPUT_0 {
                                    ki: KEYBDINPUT {
                                        wVk: 0x09,
                                        wScan: 0,
                                        dwFlags: flags,
                                        time: 0,
                                        dwExtraInfo: 0,
                                    },
                                },
                            });
                        }
                        continue;
                    }
                    if ch.is_control() {
                        continue;
                    }
                    let mut buf = [0u16; 2];
                    for &unit in ch.encode_utf16(&mut buf).iter() {
                        for flags in [KEYEVENTF_UNICODE, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP] {
                            inputs.push(INPUT {
                                r#type: INPUT_KEYBOARD,
                                Anonymous: INPUT_0 {
                                    ki: KEYBDINPUT {
                                        wVk: 0,
                                        wScan: unit,
                                        dwFlags: flags,
                                        time: 0,
                                        dwExtraInfo: 0,
                                    },
                                },
                            });
                        }
                    }
                }
                if !inputs.is_empty() {
                    unsafe {
                        SendInput(
                            inputs.len() as u32,
                            inputs.as_ptr(),
                            std::mem::size_of::<INPUT>() as i32,
                        );
                    }
                }
            }
            _ => {}
        }
    }

    fn win_vk(code: &str, key: &str) -> Option<(u16, bool)> {
        if let Some(rest) = code.strip_prefix("Key") {
            let b = rest.as_bytes().first().copied()?;
            if b.is_ascii_uppercase() {
                return Some((b as u16, false));
            }
        }
        if let Some(rest) = code.strip_prefix("Digit") {
            let b = rest.as_bytes().first().copied()?;
            if b.is_ascii_digit() {
                return Some((b as u16, false));
            }
        }
        let res = match code {
            "Backspace" => (0x08, false), "Tab" => (0x09, false),
            "Enter" => (0x0D, false), "NumpadEnter" => (0x0D, true),
            "ShiftLeft" => (0xA0, false), "ShiftRight" => (0xA1, true),
            "ControlLeft" => (0xA2, false), "ControlRight" => (0xA3, true),
            "AltLeft" => (0xA4, false), "AltRight" => (0xA5, true),
            "CapsLock" => (0x14, false), "Escape" => (0x1B, false),
            "Space" => (0x20, false), "PageUp" => (0x21, true), "PageDown" => (0x22, true),
            "End" => (0x23, true), "Home" => (0x24, true),
            "ArrowLeft" => (0x25, true), "ArrowUp" => (0x26, true),
            "ArrowRight" => (0x27, true), "ArrowDown" => (0x28, true),
            "Insert" => (0x2D, true), "Delete" => (0x2E, true),
            "MetaLeft" | "OSLeft" => (0x5B, true), "MetaRight" | "OSRight" => (0x5C, true),
            "ContextMenu" => (0x5D, true),
            "F1" => (0x70, false), "F2" => (0x71, false), "F3" => (0x72, false),
            "F4" => (0x73, false), "F5" => (0x74, false), "F6" => (0x75, false),
            "F7" => (0x76, false), "F8" => (0x77, false), "F9" => (0x78, false),
            "F10" => (0x79, false), "F11" => (0x7A, false), "F12" => (0x7B, false),
            "Semicolon" => (0xBA, false), "Equal" => (0xBB, false), "Comma" => (0xBC, false),
            "Minus" => (0xBD, false), "Period" => (0xBE, false), "Slash" => (0xBF, false),
            "Backquote" => (0xC0, false), "BracketLeft" => (0xDB, false),
            "Backslash" => (0xDC, false), "BracketRight" => (0xDD, false),
            "Quote" => (0xDE, false),
            _ => {
                if key.len() == 1 {
                    let b = key.as_bytes()[0].to_ascii_uppercase();
                    if b.is_ascii_alphanumeric() {
                        return Some((b as u16, false));
                    }
                }
                return None;
            }
        };
        Some(res)
    }

    fn handle_helper_conn(mut stream: TcpStream) {
        let _ = stream.set_read_timeout(Some(Duration::from_secs(15)));
        let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));
        let Ok(read_stream) = stream.try_clone() else {
            return;
        };
        let mut reader = BufReader::new(read_stream);
        let mut line = String::new();
        loop {
            line.clear();
            match reader.read_line(&mut line) {
                Ok(0) | Err(_) => return,
                Ok(_) => {}
            }
            let req: HelperCaptureReq = match serde_json::from_str(line.trim()) {
                Ok(r) => r,
                Err(e) => {
                    let _ = write_helper_response(
                        &mut stream,
                        &HelperCaptureMeta {
                            ok: false,
                            error: Some(format!("invalid helper request: {e}")),
                            ..Default::default()
                        },
                        &[],
                    );
                    return;
                }
            };

            let _desk_guard = attach_thread_to_input_desktop();
            match req.op.as_str() {
                "frame" => {
                    let quality = req.quality.clamp(10, 95);
                    let max_width = req.max_width.min(7680);
                    let max_height = req.max_height.min(4320);
                    let (vx, vy, vw, vh) = virtual_rect();
                    match capture_gdi_rgb(vx, vy, vw, vh) {
                        Ok(rgb) => match encode_frame_jpeg(&rgb, max_width, max_height, quality) {
                            Some((jpeg_bytes, out_w, out_h)) => {
                                let meta = HelperCaptureMeta {
                                    ok: true,
                                    width: out_w,
                                    height: out_h,
                                    source_width: vw,
                                    source_height: vh,
                                    bounds_x: vx,
                                    bounds_y: vy,
                                    len: jpeg_bytes.len(),
                                    error: None,
                                };
                                if write_helper_response(&mut stream, &meta, &jpeg_bytes).is_err() {
                                    return;
                                }
                            }
                            None => {
                                if write_helper_response(
                                    &mut stream,
                                    &HelperCaptureMeta {
                                        ok: false,
                                        error: Some("JPEG encode failed".into()),
                                        ..Default::default()
                                    },
                                    &[],
                                )
                                .is_err()
                                {
                                    return;
                                }
                            }
                        },
                        Err(e) => {
                            if write_helper_response(
                                &mut stream,
                                &HelperCaptureMeta {
                                    ok: false,
                                    error: Some(e.to_string()),
                                    ..Default::default()
                                },
                                &[],
                            )
                            .is_err()
                            {
                                return;
                            }
                        }
                    }
                }
                "input" => {
                    if let Some(ev) = req.event.as_ref() {
                        let (vx, vy, vw, vh) = if req.vw > 0 && req.vh > 0 {
                            (req.vx, req.vy, req.vw, req.vh)
                        } else {
                            virtual_rect()
                        };
                        apply_win_input(vx, vy, vw, vh, ev);
                    }
                    if write_helper_response(
                        &mut stream,
                        &HelperCaptureMeta {
                            ok: true,
                            ..Default::default()
                        },
                        &[],
                    )
                    .is_err()
                    {
                        return;
                    }
                }
                other => {
                    let _ = write_helper_response(
                        &mut stream,
                        &HelperCaptureMeta {
                            ok: false,
                            error: Some(format!("unsupported op: {other}")),
                            ..Default::default()
                        },
                        &[],
                    );
                    return;
                }
            }
        }
    }

    pub fn serve_helper_capture(bind_addr: SocketAddr) -> anyhow::Result<()> {
        let listener = TcpListener::bind(bind_addr)?;
        for conn in listener.incoming() {
            match conn {
                Ok(stream) => {
                    let _ = std::thread::Builder::new()
                        .name("auroraops-cap-req".into())
                        .spawn(move || handle_helper_conn(stream));
                }
                Err(_) => {
                    std::thread::sleep(Duration::from_millis(50));
                }
            }
        }
        Ok(())
    }

    fn ensure_helper_stream(
        cached: &mut Option<TcpStream>,
        addr: SocketAddr,
    ) -> anyhow::Result<&mut TcpStream> {
        if cached.is_none() {
            let stream = TcpStream::connect_timeout(&addr, Duration::from_secs(2))?;
            let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
            let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
            let _ = stream.set_nodelay(true);
            *cached = Some(stream);
        }
        Ok(cached.as_mut().unwrap())
    }

    fn fetch_helper_frame(
        cached: &mut Option<TcpStream>,
        addr: SocketAddr,
        max_width: u32,
        max_height: u32,
        quality: u8,
    ) -> anyhow::Result<(Vec<u8>, u32, u32, i32, i32, i32, i32)> {
        let req = HelperCaptureReq {
            op: "frame".into(),
            max_width,
            max_height,
            quality,
            vx: 0,
            vy: 0,
            vw: 0,
            vh: 0,
            event: None,
        };
        let line = serde_json::to_string(&req)?;
        for attempt in 0..2 {
            let stream = ensure_helper_stream(cached, addr)?;
            let io_res = (|| -> anyhow::Result<(HelperCaptureMeta, Vec<u8>)> {
                stream.write_all(line.as_bytes())?;
                stream.write_all(b"\n")?;
                stream.flush()?;
                read_helper_response(&mut *stream)
            })();
            match io_res {
                Ok((meta, bytes)) => {
                    return Ok((
                        bytes,
                        meta.width,
                        meta.height,
                        meta.bounds_x,
                        meta.bounds_y,
                        meta.source_width,
                        meta.source_height,
                    ));
                }
                Err(e) => {
                    *cached = None;
                    if attempt == 1 {
                        return Err(e);
                    }
                }
            }
        }
        unreachable!()
    }

    fn send_helper_input(
        cached: &mut Option<TcpStream>,
        addr: SocketAddr,
        vx: i32,
        vy: i32,
        vw: i32,
        vh: i32,
        ev: &DesktopInputEvent,
    ) {
        let req = HelperCaptureReq {
            op: "input".into(),
            max_width: 0,
            max_height: 0,
            quality: 0,
            vx,
            vy,
            vw,
            vh,
            event: Some(ev.clone()),
        };
        let Ok(line) = serde_json::to_string(&req) else {
            return;
        };
        for attempt in 0..2 {
            let Ok(stream) = ensure_helper_stream(cached, addr) else {
                *cached = None;
                return;
            };
            let io_res = (|| -> anyhow::Result<()> {
                stream.write_all(line.as_bytes())?;
                stream.write_all(b"\n")?;
                stream.flush()?;
                let _ = read_helper_response(&mut *stream)?;
                Ok(())
            })();
            if io_res.is_ok() {
                return;
            }
            *cached = None;
            if attempt == 1 {
                return;
            }
        }
    }

    fn apply_config_patch(opts: &mut DesktopOpenOpts, patch: DesktopConfigPatch) {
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
    }

    pub fn run_session(
        sid: String,
        mut opts: DesktopOpenOpts,
        stop: Arc<AtomicBool>,
        cmd_rx: std::sync::mpsc::Receiver<SessionCmd>,
        tx: mpsc::Sender<AgentFrame>,
        external_capture_addr: Option<SocketAddr>,
    ) {
        let mut sent_sources = false;
        let mut last_hash = 0u64;
        let mut last_emit = Instant::now() - Duration::from_secs(10);
        let mut force_next = true;
        let mut last_bounds = (0i32, 0i32, 1920i32, 1080i32);
        let mut helper_stream: Option<TcpStream> = None;

        while !stop.load(Ordering::Relaxed) {
            let tick_start = Instant::now();
            while let Ok(cmd) = cmd_rx.try_recv() {
                match cmd {
                    SessionCmd::Config(patch) => {
                        apply_config_patch(&mut opts, patch);
                        force_next = true;
                    }
                    SessionCmd::Input(ev) => {
                        if !opts.thumbnail {
                            let (vx, vy, vw, vh) = last_bounds;
                            if let Some(addr) = external_capture_addr {
                                send_helper_input(&mut helper_stream, addr, vx, vy, vw, vh, &ev);
                            } else {
                                let _desk = attach_thread_to_input_desktop();
                                apply_win_input(vx, vy, vw, vh, &ev);
                            }
                        }
                    }
                }
            }

            let captured = if let Some(addr) = external_capture_addr {
                fetch_helper_frame(&mut helper_stream, addr, opts.max_width, opts.max_height, opts.quality).ok()
            } else {
                let _desk = attach_thread_to_input_desktop();
                let (vx, vy, vw, vh) = virtual_rect();
                capture_gdi_rgb(vx, vy, vw, vh).ok().and_then(|rgb| {
                    encode_frame_jpeg(&rgb, opts.max_width, opts.max_height, opts.quality)
                        .map(|(bytes, out_w, out_h)| (bytes, out_w, out_h, vx, vy, vw, vh))
                })
            };

            if let Some((jpeg_bytes, out_w, out_h, vx, vy, vw, vh)) = captured {
                last_bounds = (vx, vy, vw, vh);
                let h = fnv1a_64(&jpeg_bytes);
                let now = Instant::now();
                if force_next
                    || h != last_hash
                    || now.duration_since(last_emit) >= Duration::from_secs(2)
                {
                    last_hash = h;
                    last_emit = now;
                    force_next = false;
                    let backend = if external_capture_addr.is_some() {
                        "win32-helper-gdi"
                    } else {
                        "win32-gdi"
                    };
                    let mut meta = json!({
                        "width": out_w,
                        "height": out_h,
                        "sourceWidth": vw,
                        "sourceHeight": vh,
                        "boundsX": vx,
                        "boundsY": vy,
                        "format": "jpeg",
                        "viewOnly": opts.thumbnail,
                        "inputBackend": if opts.thumbnail { "" } else { "win32-sendinput" },
                        "source": "auto",
                        "ts": chrono::Utc::now().timestamp_millis(),
                    });
                    if !sent_sources {
                        let sources = vec![DesktopSource {
                            id: "auto".into(),
                            label: format!("全部屏幕 ({vw}x{vh})"),
                            kind: "screen".into(),
                            backend: backend.into(),
                            width: vw,
                            height: vh,
                            primary: true,
                        }];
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
            let frame_interval = Duration::from_millis((1000 / opts.fps.max(1)) as u64);
            let elapsed = tick_start.elapsed();
            if elapsed < frame_interval {
                if let Ok(cmd) = cmd_rx.recv_timeout(frame_interval - elapsed) {
                    match cmd {
                        SessionCmd::Config(patch) => {
                            apply_config_patch(&mut opts, patch);
                            force_next = true;
                        }
                        SessionCmd::Input(ev) => {
                            if !opts.thumbnail {
                                let (vx, vy, vw, vh) = last_bounds;
                                if let Some(addr) = external_capture_addr {
                                    send_helper_input(&mut helper_stream, addr, vx, vy, vw, vh, &ev);
                                } else {
                                    let _desk = attach_thread_to_input_desktop();
                                    apply_win_input(vx, vy, vw, vh, &ev);
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

#[cfg(target_os = "macos")]
mod macos_cg {
    use super::*;
    use std::ffi::c_void;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGPoint {
        x: f64,
        y: f64,
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGSize {
        width: f64,
        height: f64,
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGRect {
        origin: CGPoint,
        size: CGSize,
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGMainDisplayID() -> u32;
        fn CGDisplayBounds(display: u32) -> CGRect;
        fn CGDisplayCreateImage(display: u32) -> *mut c_void;
        fn CGImageGetWidth(image: *mut c_void) -> usize;
        fn CGImageGetHeight(image: *mut c_void) -> usize;
        fn CGImageGetBytesPerRow(image: *mut c_void) -> usize;
        fn CGImageGetDataProvider(image: *mut c_void) -> *mut c_void;
        fn CGDataProviderCopyData(provider: *mut c_void) -> *mut c_void;
        fn CGEventSourceCreate(state_id: i32) -> *mut c_void;
        fn CGEventSourceSetLocalEventsSuppressionInterval(source: *mut c_void, seconds: f64);
        fn CGEventCreateMouseEvent(
            source: *mut c_void,
            mouse_type: u32,
            pos: CGPoint,
            mouse_button: u32,
        ) -> *mut c_void;
        fn CGEventCreateScrollWheelEvent(
            source: *mut c_void,
            units: u32,
            wheel_count: u32,
            wheel1: i32,
            wheel2: i32,
        ) -> *mut c_void;
        fn CGEventCreateKeyboardEvent(
            source: *mut c_void,
            virtual_key: u16,
            key_down: bool,
        ) -> *mut c_void;
        fn CGEventKeyboardSetUnicodeString(
            event: *mut c_void,
            string_length: usize,
            unicode_string: *const u16,
        );
        fn CGEventSetFlags(event: *mut c_void, flags: u64);
        fn CGEventSetIntegerValueField(event: *mut c_void, field: u32, value: i64);
        fn CGEventPost(tap: u32, event: *mut c_void);
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFDataGetBytePtr(data: *mut c_void) -> *const u8;
        fn CFDataGetLength(data: *mut c_void) -> isize;
        fn CFRelease(cf: *mut c_void);
    }

    pub(super) fn capture_main_display_pub() -> anyhow::Result<(RgbImage, (f64, f64, f64, f64))> {
        let (img, r) = capture_main_display()?;
        Ok((img, (r.origin.x, r.origin.y, r.size.width, r.size.height)))
    }

    pub(super) fn apply_mac_input_pub(bounds: (i32, i32, i32, i32), ev: &DesktopInputEvent) {
        let rect = CGRect {
            origin: CGPoint {
                x: bounds.0 as f64,
                y: bounds.1 as f64,
            },
            size: CGSize {
                width: bounds.2.max(1) as f64,
                height: bounds.3.max(1) as f64,
            },
        };
        apply_mac_input(rect, bounds.2.max(1) as u32, bounds.3.max(1) as u32, ev);
    }

    fn capture_main_display() -> anyhow::Result<(RgbImage, CGRect)> {
        unsafe {
            let did = CGMainDisplayID();
            let bounds = CGDisplayBounds(did);
            let img = CGDisplayCreateImage(did);
            if img.is_null() {
                anyhow::bail!("CGDisplayCreateImage returned null (check Screen Recording permission)");
            }
            let w = CGImageGetWidth(img);
            let h = CGImageGetHeight(img);
            let bpr = CGImageGetBytesPerRow(img);
            let prov = CGImageGetDataProvider(img);
            let data = CGDataProviderCopyData(prov);
            if data.is_null() {
                CFRelease(img);
                anyhow::bail!("CGDataProviderCopyData failed");
            }
            let ptr = CFDataGetBytePtr(data);
            let len = CFDataGetLength(data) as usize;
            let raw = std::slice::from_raw_parts(ptr, len);
            let mut rgb = vec![0u8; w * h * 3];
            for y in 0..h {
                let row_off = y * bpr;
                for x in 0..w {
                    let s = row_off + x * 4;
                    if s + 3 < raw.len() {
                        let d = (y * w + x) * 3;
                        rgb[d] = raw[s + 2];
                        rgb[d + 1] = raw[s + 1];
                        rgb[d + 2] = raw[s];
                    }
                }
            }
            CFRelease(data);
            CFRelease(img);
            let out = RgbImage::from_raw(w as u32, h as u32, rgb)
                .ok_or_else(|| anyhow::anyhow!("failed to construct RGB image"))?;
            Ok((out, bounds))
        }
    }

    const CG_EVENT_LEFT_MOUSE_DOWN: u32 = 1;
    const CG_EVENT_LEFT_MOUSE_UP: u32 = 2;
    const CG_EVENT_RIGHT_MOUSE_DOWN: u32 = 3;
    const CG_EVENT_RIGHT_MOUSE_UP: u32 = 4;
    const CG_EVENT_MOUSE_MOVED: u32 = 5;
    const CG_EVENT_LEFT_MOUSE_DRAGGED: u32 = 6;
    const CG_EVENT_RIGHT_MOUSE_DRAGGED: u32 = 7;
    const CG_EVENT_OTHER_MOUSE_DOWN: u32 = 25;
    const CG_EVENT_OTHER_MOUSE_UP: u32 = 26;
    const CG_EVENT_OTHER_MOUSE_DRAGGED: u32 = 27;

    const CG_MOUSE_EVENT_CLICK_STATE: u32 = 1;
    const CG_MOUSE_EVENT_BUTTON_NUMBER: u32 = 3;
    const CG_MOUSE_EVENT_DELTA_X: u32 = 4;
    const CG_MOUSE_EVENT_DELTA_Y: u32 = 5;
    const CG_KEYBOARD_EVENT_AUTOREPEAT: u32 = 8;
    const CG_SCROLL_EVENT_UNIT_PIXEL: u32 = 0;
    const MULTI_CLICK_MS: u128 = 500;
    const MULTI_CLICK_SLOP: f64 = 4.0;
    const TEXT_CHUNK: usize = 20;

    // Device-independent kCGEventFlagMask* + left/right NX_DEVICE*KEYMASK (matching sqlpxc/airhand)
    const FLAG_CAPS: u64 = 0x0001_0000;
    const FLAG_SHIFT: u64 = 0x0002_0000;
    const FLAG_CONTROL: u64 = 0x0004_0000;
    const FLAG_OPTION: u64 = 0x0008_0000;
    const FLAG_COMMAND: u64 = 0x0010_0000;
    const FLAG_FN: u64 = 0x0080_0000;

    fn modifier_flag_for_keycode(kc: u16) -> u64 {
        match kc {
            56 => FLAG_SHIFT | 0x02,      // ShiftLeft
            60 => FLAG_SHIFT | 0x04,      // ShiftRight
            59 => FLAG_CONTROL | 0x01,    // ControlLeft
            62 => FLAG_CONTROL | 0x2000,  // ControlRight
            58 => FLAG_OPTION | 0x20,     // AltLeft / OptionLeft
            61 => FLAG_OPTION | 0x40,     // AltRight / OptionRight
            55 => FLAG_COMMAND | 0x08,    // MetaLeft / CommandLeft
            54 => FLAG_COMMAND | 0x10,    // MetaRight / CommandRight
            63 => FLAG_FN,                // Fn
            _ => 0,
        }
    }

    #[derive(Default)]
    struct MacInputState {
        /// Bitmask of currently held buttons: bit 0 = left, bit 1 = middle, bit 2 = right.
        held_buttons: u8,
        /// Currently held virtual keycodes (for modifier flags & autorepeat).
        held_keys: std::collections::HashSet<u16>,
        caps_lock: bool,
        last_pos: Option<(f64, f64)>,
        last_click_button: u32,
        last_click_at: Option<std::time::Instant>,
        last_click_pos: (f64, f64),
        click_count: i64,
        wheel_acc: (f64, f64),
        /// Cached CGEventSource (CombinedSessionState, suppression interval = 0.0).
        source_ptr: usize,
    }

    impl MacInputState {
        fn button_bit(button: i32) -> u8 {
            match button {
                2 => 1 << 2, // right
                1 => 1 << 1, // middle
                _ => 1 << 0, // left
            }
        }

        fn event_source(&mut self) -> *mut c_void {
            if self.source_ptr == 0 {
                unsafe {
                    let s = CGEventSourceCreate(0 /* kCGEventSourceStateCombinedSessionState */);
                    if !s.is_null() {
                        CGEventSourceSetLocalEventsSuppressionInterval(s, 0.0);
                        self.source_ptr = s as usize;
                    }
                }
            }
            self.source_ptr as *mut c_void
        }

        fn modifier_flags(&self) -> u64 {
            let mut flags = 0u64;
            for &kc in &self.held_keys {
                flags |= modifier_flag_for_keycode(kc);
            }
            if self.caps_lock {
                flags |= FLAG_CAPS;
            }
            flags
        }

        fn on_down(&mut self, button: i32, pt: CGPoint) -> (i64, u64, *mut c_void) {
            self.held_buttons |= Self::button_bit(button);
            self.last_pos = Some((pt.x, pt.y));
            let btn_id = button.max(0) as u32;
            let now = std::time::Instant::now();
            let same_click = self.last_click_button == btn_id
                && self
                    .last_click_at
                    .is_some_and(|t| t.elapsed().as_millis() <= MULTI_CLICK_MS)
                && (pt.x - self.last_click_pos.0).abs() <= MULTI_CLICK_SLOP
                && (pt.y - self.last_click_pos.1).abs() <= MULTI_CLICK_SLOP;
            self.click_count = if same_click { self.click_count + 1 } else { 1 };
            self.last_click_button = btn_id;
            self.last_click_at = Some(now);
            self.last_click_pos = (pt.x, pt.y);
            let flags = self.modifier_flags();
            let src = self.event_source();
            (self.click_count, flags, src)
        }

        fn on_up(&mut self, button: i32, pt: CGPoint) -> (i64, u64, *mut c_void) {
            self.held_buttons &= !Self::button_bit(button);
            self.last_pos = Some((pt.x, pt.y));
            let flags = self.modifier_flags();
            let src = self.event_source();
            (self.click_count.max(1), flags, src)
        }

        fn on_move(&mut self, pt: CGPoint) -> (u32, u32, i64, i64, i64, u64, *mut c_void) {
            let (dx, dy) = match self.last_pos {
                Some((lx, ly)) => ((pt.x - lx).round() as i64, (pt.y - ly).round() as i64),
                None => (0, 0),
            };
            self.last_pos = Some((pt.x, pt.y));
            // Align with official sqlpxc/airhand macOS input: held button moves MUST post *MouseDragged.
            let (ev_type, cg_btn) = if (self.held_buttons & (1 << 0)) != 0 {
                (CG_EVENT_LEFT_MOUSE_DRAGGED, 0)
            } else if (self.held_buttons & (1 << 2)) != 0 {
                (CG_EVENT_RIGHT_MOUSE_DRAGGED, 1)
            } else if (self.held_buttons & (1 << 1)) != 0 {
                (CG_EVENT_OTHER_MOUSE_DRAGGED, 2)
            } else {
                (CG_EVENT_MOUSE_MOVED, 0)
            };
            let click_count = if self.held_buttons != 0 {
                self.click_count.max(1)
            } else {
                0
            };
            let flags = self.modifier_flags();
            let src = self.event_source();
            (ev_type, cg_btn, dx, dy, click_count, flags, src)
        }

        fn on_wheel(&mut self, dx: f64, dy: f64) -> Option<(i32, i32, u64, *mut c_void)> {
            let acc = |a: f64, d: f64| if a * d < 0.0 { d } else { a + d };
            self.wheel_acc.0 = acc(self.wheel_acc.0, dx);
            self.wheel_acc.1 = acc(self.wheel_acc.1, dy);
            let px = self.wheel_acc.0.trunc();
            let py = self.wheel_acc.1.trunc();
            if px == 0.0 && py == 0.0 {
                return None;
            }
            self.wheel_acc.0 -= px;
            self.wheel_acc.1 -= py;
            let flags = self.modifier_flags();
            let src = self.event_source();
            // macOS pixel wheel: positive wheel1 = up (invert browser deltaY), positive wheel2 = left (invert deltaX)
            Some(((-py) as i32, (-px) as i32, flags, src))
        }

        fn on_key(&mut self, kc: u16, down: bool) -> (bool, u64, *mut c_void) {
            let repeat = if down {
                !self.held_keys.insert(kc)
            } else {
                self.held_keys.remove(&kc);
                false
            };
            if kc == 57 && down && !repeat {
                self.caps_lock = !self.caps_lock;
            }
            let flags = self.modifier_flags();
            let src = self.event_source();
            (repeat, flags, src)
        }
    }

    fn input_state() -> &'static std::sync::Mutex<MacInputState> {
        static STATE: std::sync::OnceLock<std::sync::Mutex<MacInputState>> =
            std::sync::OnceLock::new();
        STATE.get_or_init(|| std::sync::Mutex::new(MacInputState::default()))
    }

    unsafe fn post_unicode_chunk(src: *mut c_void, units: &[u16]) {
        if units.is_empty() {
            return;
        }
        for down in [true, false] {
            let e = CGEventCreateKeyboardEvent(src, 0, down);
            if !e.is_null() {
                CGEventKeyboardSetUnicodeString(e, units.len(), units.as_ptr());
                CGEventSetFlags(e, 0);
                CGEventPost(0, e);
                CFRelease(e);
            }
        }
    }

    unsafe fn post_tap_key(src: *mut c_void, kc: u16) {
        for down in [true, false] {
            let e = CGEventCreateKeyboardEvent(src, kc, down);
            if !e.is_null() {
                CGEventSetFlags(e, 0);
                CGEventPost(0, e);
                CFRelease(e);
            }
        }
    }

    fn apply_mac_input(bounds: CGRect, src_w: u32, src_h: u32, ev: &DesktopInputEvent) {
        let sx = if src_w > 0 { bounds.size.width / src_w as f64 } else { 1.0 };
        let sy = if src_h > 0 { bounds.size.height / src_h as f64 } else { 1.0 };
        let pt = CGPoint {
            x: bounds.origin.x + ev.x as f64 * sx,
            y: bounds.origin.y + ev.y as f64 * sy,
        };
        unsafe {
            match ev.ev_type.as_str() {
                "mouse_move" => {
                    let (t, b, dx, dy, click_count, flags, src) = input_state()
                        .lock()
                        .map(|mut s| s.on_move(pt))
                        .unwrap_or((CG_EVENT_MOUSE_MOVED, 0, 0, 0, 0, 0, std::ptr::null_mut()));
                    let e = CGEventCreateMouseEvent(src, t, pt, b);
                    if !e.is_null() {
                        CGEventSetIntegerValueField(e, CG_MOUSE_EVENT_DELTA_X, dx);
                        CGEventSetIntegerValueField(e, CG_MOUSE_EVENT_DELTA_Y, dy);
                        if click_count > 0 {
                            CGEventSetIntegerValueField(e, CG_MOUSE_EVENT_CLICK_STATE, click_count);
                        }
                        CGEventSetFlags(e, flags);
                        CGEventPost(0, e);
                        CFRelease(e);
                    }
                }
                "mouse_down" => {
                    let (click_count, flags, src) = input_state()
                        .lock()
                        .map(|mut s| s.on_down(ev.button, pt))
                        .unwrap_or((1, 0, std::ptr::null_mut()));
                    let (t, b) = match ev.button {
                        2 => (CG_EVENT_RIGHT_MOUSE_DOWN, 1),
                        1 => (CG_EVENT_OTHER_MOUSE_DOWN, 2),
                        _ => (CG_EVENT_LEFT_MOUSE_DOWN, 0),
                    };
                    let e = CGEventCreateMouseEvent(src, t, pt, b);
                    if !e.is_null() {
                        CGEventSetIntegerValueField(e, CG_MOUSE_EVENT_CLICK_STATE, click_count);
                        CGEventSetIntegerValueField(e, CG_MOUSE_EVENT_BUTTON_NUMBER, b as i64);
                        CGEventSetFlags(e, flags);
                        CGEventPost(0, e);
                        CFRelease(e);
                    }
                }
                "mouse_up" => {
                    let (click_count, flags, src) = input_state()
                        .lock()
                        .map(|mut s| s.on_up(ev.button, pt))
                        .unwrap_or((1, 0, std::ptr::null_mut()));
                    let (t, b) = match ev.button {
                        2 => (CG_EVENT_RIGHT_MOUSE_UP, 1),
                        1 => (CG_EVENT_OTHER_MOUSE_UP, 2),
                        _ => (CG_EVENT_LEFT_MOUSE_UP, 0),
                    };
                    let e = CGEventCreateMouseEvent(src, t, pt, b);
                    if !e.is_null() {
                        CGEventSetIntegerValueField(e, CG_MOUSE_EVENT_CLICK_STATE, click_count);
                        CGEventSetIntegerValueField(e, CG_MOUSE_EVENT_BUTTON_NUMBER, b as i64);
                        CGEventSetFlags(e, flags);
                        CGEventPost(0, e);
                        CFRelease(e);
                    }
                }
                "wheel" => {
                    let step = input_state()
                        .lock()
                        .ok()
                        .and_then(|mut s| s.on_wheel(ev.delta_x, ev.delta_y));
                    if let Some((wy, wx, flags, src)) = step {
                        let e = CGEventCreateScrollWheelEvent(
                            src,
                            CG_SCROLL_EVENT_UNIT_PIXEL,
                            2,
                            wy,
                            wx,
                        );
                        if !e.is_null() {
                            CGEventSetFlags(e, flags);
                            CGEventPost(0, e);
                            CFRelease(e);
                        }
                    }
                }
                "key_down" | "key_up" => {
                    if let Some(kc) = mac_keycode(&ev.code) {
                        let down = ev.ev_type == "key_down";
                        let (repeat, flags, src) = input_state()
                            .lock()
                            .map(|mut s| s.on_key(kc, down))
                            .unwrap_or((false, 0, std::ptr::null_mut()));
                        let e = CGEventCreateKeyboardEvent(src, kc, down);
                        if !e.is_null() {
                            if repeat {
                                CGEventSetIntegerValueField(e, CG_KEYBOARD_EVENT_AUTOREPEAT, 1);
                            }
                            CGEventSetFlags(e, flags);
                            CGEventPost(0, e);
                            CFRelease(e);
                        }
                    }
                }
                "text" => {
                    let src = input_state()
                        .lock()
                        .map(|mut s| s.event_source())
                        .unwrap_or(std::ptr::null_mut());
                    let mut chunk: Vec<u16> = Vec::with_capacity(TEXT_CHUNK + 1);
                    for ch in ev.text.chars() {
                        let special = match ch {
                            '\r' | '\n' => Some(36u16), // Return
                            '\t' => Some(48u16),        // Tab
                            c if c.is_control() => continue,
                            _ => None,
                        };
                        if let Some(kc) = special {
                            post_unicode_chunk(src, &chunk);
                            chunk.clear();
                            post_tap_key(src, kc);
                            continue;
                        }
                        let mut buf = [0u16; 2];
                        let units = ch.encode_utf16(&mut buf);
                        if chunk.len() + units.len() > TEXT_CHUNK {
                            post_unicode_chunk(src, &chunk);
                            chunk.clear();
                        }
                        chunk.extend_from_slice(units);
                    }
                    post_unicode_chunk(src, &chunk);
                }
                _ => {}
            }
        }
    }

    fn mac_keycode(code: &str) -> Option<u16> {
        let kc = match code {
            "KeyA" => 0, "KeyS" => 1, "KeyD" => 2, "KeyF" => 3, "KeyH" => 4, "KeyG" => 5,
            "KeyZ" => 6, "KeyX" => 7, "KeyC" => 8, "KeyV" => 9, "KeyB" => 11, "KeyQ" => 12,
            "KeyW" => 13, "KeyE" => 14, "KeyR" => 15, "KeyY" => 16, "KeyT" => 17,
            "Digit1" => 18, "Digit2" => 19, "Digit3" => 20, "Digit4" => 21, "Digit6" => 22,
            "Digit5" => 23, "Equal" => 24, "Digit9" => 25, "Digit7" => 26, "Minus" => 27,
            "Digit8" => 28, "Digit0" => 29, "BracketRight" => 30, "KeyO" => 31, "KeyU" => 32,
            "BracketLeft" => 33, "KeyI" => 34, "KeyP" => 35, "Enter" => 36, "KeyL" => 37,
            "KeyJ" => 38, "Quote" => 39, "KeyK" => 40, "Semicolon" => 41, "Backslash" => 42,
            "Comma" => 43, "Slash" => 44, "KeyN" => 45, "KeyM" => 46, "Period" => 47,
            "Tab" => 48, "Space" => 49, "Backquote" => 50, "Backspace" => 51, "Escape" => 53,
            "MetaLeft" | "MetaRight" => 55, "ShiftLeft" | "ShiftRight" => 56,
            "CapsLock" => 57, "AltLeft" | "AltRight" => 58, "ControlLeft" | "ControlRight" => 59,
            "Delete" => 117, "ArrowLeft" => 123, "ArrowRight" => 124, "ArrowDown" => 125,
            "ArrowUp" => 126,
            _ => return None,
        };
        Some(kc)
    }

    pub fn run_session(
        sid: String,
        mut opts: DesktopOpenOpts,
        stop: Arc<AtomicBool>,
        cmd_rx: std::sync::mpsc::Receiver<SessionCmd>,
        tx: mpsc::Sender<AgentFrame>,
    ) {
        let mut sent_sources = false;
        let mut last_hash = 0u64;
        let mut last_emit = Instant::now() - Duration::from_secs(10);
        let mut force_next = true;
        let mut last_bounds = CGRect {
            origin: CGPoint { x: 0.0, y: 0.0 },
            size: CGSize { width: 1920.0, height: 1080.0 },
        };
        let mut last_src_size = (1920u32, 1080u32);

        while !stop.load(Ordering::Relaxed) {
            let tick_start = Instant::now();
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
                        force_next = true;
                    }
                    SessionCmd::Input(ev) => {
                        if !opts.thumbnail {
                            apply_mac_input(last_bounds, last_src_size.0, last_src_size.1, &ev);
                        }
                    }
                }
            }
            if let Ok((rgb, bounds)) = capture_main_display() {
                last_bounds = bounds;
                last_src_size = (rgb.width(), rgb.height());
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
                            "sourceWidth": rgb.width(),
                            "sourceHeight": rgb.height(),
                            "boundsX": bounds.origin.x as i32,
                            "boundsY": bounds.origin.y as i32,
                            "format": "jpeg",
                            "viewOnly": opts.thumbnail,
                            "inputBackend": if opts.thumbnail { "" } else { "macos-cgevent" },
                            "source": "auto",
                            "ts": chrono::Utc::now().timestamp_millis(),
                        });
                        if !sent_sources {
                            let sources = vec![DesktopSource {
                                id: "auto".into(),
                                label: format!("主屏幕 ({}x{})", rgb.width(), rgb.height()),
                                kind: "screen".into(),
                                backend: "macos-cg".into(),
                                width: rgb.width() as i32,
                                height: rgb.height() as i32,
                                primary: true,
                            }];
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
                if let Ok(cmd) = cmd_rx.recv_timeout(frame_interval - elapsed) {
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
                            force_next = true;
                        }
                        SessionCmd::Input(ev) => {
                            if !opts.thumbnail {
                                apply_mac_input(last_bounds, last_src_size.0, last_src_size.1, &ev);
                            }
                        }
                    }
                }
            }
        }
    }
}

#[cfg(target_os = "linux")]
pub(crate) struct RawDesktopBackend {
    conn: x11rb::rust_connection::RustConnection,
    screen_num: usize,
    disp: String,
    visual: x11rb::protocol::xproto::Visualtype,
    sources: Vec<DesktopSource>,
    rects: HashMap<String, (i16, i16, u16, u16)>,
    held: HeldInputTracker,
}

#[cfg(target_os = "linux")]
impl RawDesktopBackend {
    pub(crate) fn open() -> anyhow::Result<Self> {
        use x11rb::connection::Connection;
        let (conn, screen_num, disp) = linux_x11::connect_x11_pub()?;
        let screen = &conn.setup().roots[screen_num];
        let visual = linux_x11::find_root_visual_pub(screen)
            .ok_or_else(|| anyhow::anyhow!("no root X11 visual"))?;
        let (sources, raw_rects) = linux_x11::enumerate_sources_pub(&conn, screen, &disp);
        let rects = raw_rects
            .into_iter()
            .map(|(k, r)| (k, (r.0, r.1, r.2, r.3)))
            .collect();
        Ok(Self {
            conn,
            screen_num,
            disp,
            visual,
            sources,
            rects,
            held: HeldInputTracker::default(),
        })
    }

    pub(crate) fn sources(&self) -> &[DesktopSource] {
        &self.sources
    }

    pub(crate) fn capture_rgb(&self, source: &str) -> anyhow::Result<(RgbImage, (i32, i32, i32, i32))> {
        use x11rb::connection::Connection;
        let screen = &self.conn.setup().roots[self.screen_num];
        let rect = self
            .rects
            .get(source)
            .or_else(|| self.rects.get("auto"))
            .copied()
            .unwrap_or((0, 0, screen.width_in_pixels, screen.height_in_pixels));
        let img = linux_x11::capture_x11_rgb_pub(&self.conn, screen, &self.visual, rect)?;
        Ok((img, (rect.0 as i32, rect.1 as i32, rect.2 as i32, rect.3 as i32)))
    }

    pub(crate) fn inject_input(&mut self, bounds: (i32, i32, i32, i32), ev: &DesktopInputEvent) {
        use x11rb::connection::Connection;
        let screen = &self.conn.setup().roots[self.screen_num];
        let rect = (bounds.0 as i16, bounds.1 as i16, bounds.2 as u16, bounds.3 as u16);
        if ev.ev_type == "release_all" {
            for rel in self.held.drain_release_events() {
                linux_x11::apply_xtest_input_pub(&self.conn, screen.root, rect, &rel);
            }
            return;
        }
        self.held.record(ev);
        linux_x11::apply_xtest_input_pub(&self.conn, screen.root, rect, ev);
    }

    pub(crate) fn release_all(&mut self, bounds: (i32, i32, i32, i32)) {
        let ev = DesktopInputEvent {
            ev_type: "release_all".into(),
            ..Default::default()
        };
        self.inject_input(bounds, &ev);
    }
}

#[cfg(target_os = "windows")]
pub(crate) struct RawDesktopBackend {
    sources: Vec<DesktopSource>,
    held: HeldInputTracker,
}

#[cfg(target_os = "windows")]
impl RawDesktopBackend {
    pub(crate) fn open() -> anyhow::Result<Self> {
        let (_x, _y, w, h) = windows_gdi::virtual_rect_pub();
        let sources = vec![DesktopSource {
            id: "auto".into(),
            label: format!("主屏幕 ({w}x{h})"),
            kind: "screen".into(),
            backend: "win32-gdi".into(),
            width: w,
            height: h,
            primary: true,
        }];
        Ok(Self {
            sources,
            held: HeldInputTracker::default(),
        })
    }

    pub(crate) fn sources(&self) -> &[DesktopSource] {
        &self.sources
    }

    pub(crate) fn capture_rgb(&self, _source: &str) -> anyhow::Result<(RgbImage, (i32, i32, i32, i32))> {
        let _guard = windows_gdi::attach_input_desktop_pub();
        let (x, y, w, h) = windows_gdi::virtual_rect_pub();
        let img = windows_gdi::capture_gdi_rgb_pub(x, y, w, h)?;
        Ok((img, (x, y, w, h)))
    }

    pub(crate) fn inject_input(&mut self, bounds: (i32, i32, i32, i32), ev: &DesktopInputEvent) {
        let _guard = windows_gdi::attach_input_desktop_pub();
        if ev.ev_type == "release_all" {
            for rel in self.held.drain_release_events() {
                windows_gdi::apply_win_input_pub(bounds.0, bounds.1, bounds.2, bounds.3, &rel);
            }
            return;
        }
        self.held.record(ev);
        windows_gdi::apply_win_input_pub(bounds.0, bounds.1, bounds.2, bounds.3, ev);
    }

    pub(crate) fn release_all(&mut self, bounds: (i32, i32, i32, i32)) {
        let ev = DesktopInputEvent {
            ev_type: "release_all".into(),
            ..Default::default()
        };
        self.inject_input(bounds, &ev);
    }
}

#[cfg(target_os = "macos")]
pub(crate) struct RawDesktopBackend {
    sources: Vec<DesktopSource>,
    held: HeldInputTracker,
}

#[cfg(target_os = "macos")]
impl RawDesktopBackend {
    pub(crate) fn open() -> anyhow::Result<Self> {
        Ok(Self {
            sources: vec![DesktopSource {
                id: "auto".into(),
                label: "主屏幕".into(),
                kind: "screen".into(),
                backend: "macos-cg".into(),
                width: 1920,
                height: 1080,
                primary: true,
            }],
            held: HeldInputTracker::default(),
        })
    }

    pub(crate) fn sources(&self) -> &[DesktopSource] {
        &self.sources
    }

    pub(crate) fn capture_rgb(&self, _source: &str) -> anyhow::Result<(RgbImage, (i32, i32, i32, i32))> {
        let (img, bounds) = macos_cg::capture_main_display_pub()?;
        Ok((
            img,
            (
                bounds.0 as i32,
                bounds.1 as i32,
                bounds.2 as i32,
                bounds.3 as i32,
            ),
        ))
    }

    pub(crate) fn inject_input(&mut self, bounds: (i32, i32, i32, i32), ev: &DesktopInputEvent) {
        if ev.ev_type == "release_all" {
            for rel in self.held.drain_release_events() {
                macos_cg::apply_mac_input_pub(bounds, &rel);
            }
            return;
        }
        self.held.record(ev);
        macos_cg::apply_mac_input_pub(bounds, ev);
    }

    pub(crate) fn release_all(&mut self, bounds: (i32, i32, i32, i32)) {
        let ev = DesktopInputEvent {
            ev_type: "release_all".into(),
            ..Default::default()
        };
        self.inject_input(bounds, &ev);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_and_scales_jpeg_frame() {
        let img = RgbImage::from_fn(640, 360, |x, y| {
            image::Rgb([(x % 256) as u8, (y % 256) as u8, 128])
        });
        let (bytes, w, h) = encode_frame_jpeg(&img, 320, 0, 75).unwrap();
        assert_eq!((w, h), (320, 180));
        assert!(bytes.len() > 100);
        assert_eq!(&bytes[0..2], &[0xFF, 0xD8]);
    }

    #[test]
    fn derives_helper_capture_port_outside_weylus_range() {
        let weylus: SocketAddr = "127.0.0.1:1701".parse().unwrap();
        assert_eq!(helper_capture_addr(weylus), "127.0.0.1:1801".parse().unwrap());
        let high: SocketAddr = "127.0.0.1:65500".parse().unwrap();
        assert_eq!(helper_capture_addr(high), "127.0.0.1:65400".parse().unwrap());
    }

    #[test]
    fn helper_capture_wire_round_trip() {
        let payload = vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10];
        let meta = HelperCaptureMeta {
            ok: true,
            width: 1280,
            height: 720,
            source_width: 1920,
            source_height: 1080,
            bounds_x: 0,
            bounds_y: 0,
            len: payload.len(),
            error: None,
        };
        let mut wire = Vec::new();
        write_helper_response(&mut wire, &meta, &payload).unwrap();
        let (decoded, got_bytes) = read_helper_response(Cursor::new(wire)).unwrap();
        assert!(decoded.ok);
        assert_eq!((decoded.width, decoded.height), (1280, 720));
        assert_eq!((decoded.source_width, decoded.source_height), (1920, 1080));
        assert_eq!(got_bytes, payload);
    }

    #[test]
    fn desktop_config_patch_handles_pause_resume_and_request_id() {
        let mut opts = DesktopOpenOpts::default();
        let mut paused = false;
        let mut last_req = 0u32;

        assert!(apply_desktop_config_patch(
            &mut opts,
            &mut paused,
            &mut last_req,
            &DesktopConfigPatch {
                request_id: Some(1),
                fps: Some(0),
                ..Default::default()
            }
        ));
        assert!(paused);
        assert_eq!(opts.fps, 12);

        assert!(!apply_desktop_config_patch(
            &mut opts,
            &mut paused,
            &mut last_req,
            &DesktopConfigPatch {
                request_id: Some(1),
                fps: Some(30),
                ..Default::default()
            }
        ));
        assert!(paused);

        assert!(apply_desktop_config_patch(
            &mut opts,
            &mut paused,
            &mut last_req,
            &DesktopConfigPatch {
                request_id: Some(2),
                fps: Some(30),
                ..Default::default()
            }
        ));
        assert!(!paused);
        assert_eq!(opts.fps, 30);

        assert!(is_newer_request_id(u32::MAX, 1));
        assert!(!is_newer_request_id(1, u32::MAX));
    }

    #[test]
    fn held_input_tracker_releases_non_modifiers_before_modifiers_and_mouse() {
        let mut tracker = HeldInputTracker::default();
        tracker.record(&DesktopInputEvent {
            ev_type: "key_down".into(),
            code: "ControlLeft".into(),
            key: "Control".into(),
            ..Default::default()
        });
        tracker.record(&DesktopInputEvent {
            ev_type: "key_down".into(),
            code: "KeyV".into(),
            key: "v".into(),
            ..Default::default()
        });
        tracker.record(&DesktopInputEvent {
            ev_type: "mouse_down".into(),
            button: 0,
            ..Default::default()
        });

        let releases = tracker.drain_release_events();
        assert_eq!(releases.len(), 3);
        assert_eq!(releases[0].ev_type, "key_up");
        assert_eq!(releases[0].code, "KeyV");
        assert_eq!(releases[1].ev_type, "key_up");
        assert_eq!(releases[1].code, "ControlLeft");
        assert_eq!(releases[2].ev_type, "mouse_up");
        assert_eq!(releases[2].button, 0);
        assert!(tracker.drain_release_events().is_empty());
    }
}
