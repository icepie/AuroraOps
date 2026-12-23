//! Native de-shell wallpaper applier for Windows (Win32 API) and Linux (direct gsettings/D-Bus).
//! Zero PowerShell, zero cmd.exe, zero bash/curl/wget, zero shell quoting issues.

use serde::{Deserialize, Serialize};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[derive(Debug, Deserialize)]
pub struct SetWallpaperRequest {
    pub url: String,
    #[serde(default)]
    pub fit: String,
    #[serde(default)]
    pub ext: String,
}

#[derive(Debug, Serialize, Default)]
pub struct WallpaperInfo {
    pub path: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub sha256: String,
    pub managed: bool,
}

fn is_managed_wallpaper_path(p: &str) -> bool {
    let lower = p.trim().to_ascii_lowercase();
    lower.contains(r"auroraops\wp\w-")
        || lower.contains(r"auroraops\wallpapers\wallpaper-")
        || lower.contains("/auroraops-wallpaper-")
}

fn hash_file_sha256(path: &str) -> String {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let Ok(bytes) = std::fs::read(trimmed) else {
        return String::new();
    };
    if bytes.is_empty() || bytes.len() > 32 * 1024 * 1024 {
        return String::new();
    }
    let digest = ring::digest::digest(&ring::digest::SHA256, &bytes);
    hex::encode(digest.as_ref())
}

pub async fn inspect_current_wallpaper() -> Result<WallpaperInfo, String> {
    tokio::task::spawn_blocking(|| {
        let mut info = get_native_wallpaper()?;
        if !info.path.is_empty() {
            info.managed = is_managed_wallpaper_path(&info.path);
            if info.sha256.is_empty() {
                info.sha256 = hash_file_sha256(&info.path);
            }
        }
        Ok(info)
    })
    .await
    .map_err(|e| format!("读取壁纸任务异常: {e}"))?
}

pub fn rewrite_url_with_server_base(raw_url: &str, server_base: &str) -> Option<String> {
    let raw = raw_url.trim();
    let base = server_base.trim();
    if raw.is_empty() || base.is_empty() {
        return None;
    }
    let mut parsed = url::Url::parse(raw).ok()?;
    let base_parsed = url::Url::parse(base).ok()?;
    let base_host = base_parsed.host_str()?;
    if parsed.scheme().eq_ignore_ascii_case(base_parsed.scheme())
        && parsed.host_str().map(|h| h.eq_ignore_ascii_case(base_host)).unwrap_or(false)
        && parsed.port() == base_parsed.port()
    {
        return None;
    }
    parsed.set_scheme(base_parsed.scheme()).ok()?;
    parsed.set_host(Some(base_host)).ok()?;
    parsed.set_port(base_parsed.port()).ok()?;
    Some(parsed.to_string())
}

pub async fn download_wallpaper_bytes(raw_url: &str, server_base: &str) -> Result<Vec<u8>, String> {
    let mut candidates = Vec::new();
    if let Some(rewritten) = rewrite_url_with_server_base(raw_url, server_base) {
        candidates.push(rewritten);
    }
    if !raw_url.trim().is_empty() {
        candidates.push(raw_url.trim().to_string());
    }
    if candidates.is_empty() {
        return Err("壁纸下载地址为空".to_string());
    }

    let client = reqwest::Client::builder()
        .danger_accept_invalid_certs(true)
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|e| format!("初始化下载客户端失败: {e}"))?;

    let mut last_err = "下载壁纸失败".to_string();
    for target in candidates {
        match client.get(&target).send().await {
            Ok(resp) => {
                if !resp.status().is_success() {
                    last_err = format!("HTTP {}", resp.status().as_u16());
                    continue;
                }
                match resp.bytes().await {
                    Ok(bytes) => {
                        if bytes.is_empty() || bytes.len() > 32 * 1024 * 1024 {
                            last_err = "壁纸文件为空或超过 32 MiB".to_string();
                            continue;
                        }
                        return Ok(bytes.to_vec());
                    }
                    Err(e) => last_err = format!("读取壁纸数据失败: {e}"),
                }
            }
            Err(e) => last_err = format!("请求壁纸失败: {e}"),
        }
    }
    Err(last_err)
}

fn unix_nanos() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0)
}

pub async fn apply_wallpaper_from_request(
    req: SetWallpaperRequest,
    server_base: &str,
) -> Result<String, String> {
    let fit = if req.fit.trim().is_empty() {
        "fill".to_string()
    } else {
        req.fit.trim().to_string()
    };
    let ext = if req.ext.trim().is_empty() {
        ".png".to_string()
    } else {
        req.ext.trim().to_string()
    };
    let bytes = download_wallpaper_bytes(&req.url, server_base).await?;
    tokio::task::spawn_blocking(move || apply_native_wallpaper(&bytes, &ext, &fit))
        .await
        .map_err(|e| format!("壁纸任务异常: {e}"))?
}

#[cfg(windows)]
fn apply_native_wallpaper(data: &[u8], ext: &str, fit: &str) -> Result<String, String> {
    use std::ffi::OsStr;
    use std::fs;
    use std::os::windows::ffi::OsStrExt;
    use std::path::PathBuf;
    use std::ptr;

    #[link(name = "user32")]
    extern "system" {
        fn SystemParametersInfoW(uiAction: u32, uiParam: u32, pvParam: *const u16, fWinIni: u32) -> i32;
    }
    #[link(name = "advapi32")]
    extern "system" {
        fn RegOpenKeyExW(hKey: isize, lpSubKey: *const u16, ulOptions: u32, samDesired: u32, phkResult: *mut isize) -> i32;
        fn RegSetValueExW(hKey: isize, lpValueName: *const u16, Reserved: u32, dwType: u32, lpData: *const u8, cbData: u32) -> i32;
        fn RegDeleteValueW(hKey: isize, lpValueName: *const u16) -> i32;
        fn RegEnumKeyExW(hKey: isize, dwIndex: u32, lpName: *mut u16, lpcchName: *mut u32, lpReserved: *mut u32, lpClass: *mut u16, lpcchClass: *mut u32, lpftLastWriteTime: *mut u8) -> i32;
        fn RegCloseKey(hKey: isize) -> i32;
        fn ImpersonateLoggedOnUser(hToken: *mut core::ffi::c_void) -> i32;
        fn RevertToSelf() -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn WTSGetActiveConsoleSessionId() -> u32;
        fn CloseHandle(hObject: *mut core::ffi::c_void) -> i32;
    }
    #[link(name = "wtsapi32")]
    extern "system" {
        fn WTSQueryUserToken(sessionId: u32, phToken: *mut *mut core::ffi::c_void) -> i32;
    }

    const HKEY_CURRENT_USER: isize = -2147483647; // 0x80000001
    const HKEY_USERS: isize = -2147483645; // 0x80000003
    const KEY_SET_VALUE: u32 = 0x0002;
    const KEY_ENUMERATE_SUB_KEYS: u32 = 0x0008;
    const REG_SZ: u32 = 1;
    const SPI_SETDESKWALLPAPER: u32 = 0x0014;
    const SPIF_UPDATEINIFILE_AND_SENDCHANGE: u32 = 0x03;

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(Some(0)).collect()
    }

    fn set_reg_desktop(root: isize, subkey: &str, dst: &str, style: &str, tile: &str) {
        let sub_w = to_wide(subkey);
        let mut hkey: isize = 0;
        unsafe {
            if RegOpenKeyExW(root, sub_w.as_ptr(), 0, KEY_SET_VALUE, &mut hkey) != 0 {
                return;
            }
            for (name, val) in [("Wallpaper", dst), ("WallpaperStyle", style), ("TileWallpaper", tile)] {
                let n_w = to_wide(name);
                let v_w = to_wide(val);
                let _ = RegSetValueExW(
                    hkey,
                    n_w.as_ptr(),
                    0,
                    REG_SZ,
                    v_w.as_ptr() as *const u8,
                    (v_w.len() * 2) as u32,
                );
            }
            let tic_w = to_wide("TranscodedImageCache");
            let _ = RegDeleteValueW(hkey, tic_w.as_ptr());
            let _ = RegCloseKey(hkey);
        }
    }

    let dir = PathBuf::from(r"C:\ProgramData\AuroraOps\wp");
    fs::create_dir_all(&dir).map_err(|e| format!("创建壁纸目录失败: {e}"))?;
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            if entry.file_name().to_string_lossy().starts_with("w-") {
                let _ = fs::remove_file(entry.path());
            }
        }
    }

    let ts = unix_nanos();
    let dst_path = match image::load_from_memory(data) {
        Ok(img) => {
            let bmp_path = dir.join(format!("w-{ts}.bmp"));
            match img.to_rgb8().save_with_format(&bmp_path, image::ImageFormat::Bmp) {
                Ok(_) => bmp_path,
                Err(_) => {
                    let safe_ext = if ext.starts_with('.') { ext } else { ".jpg" };
                    let raw_path = dir.join(format!("w-{ts}{safe_ext}"));
                    fs::write(&raw_path, data).map_err(|e| format!("写入壁纸失败: {e}"))?;
                    raw_path
                }
            }
        }
        Err(_) => {
            let safe_ext = if ext.starts_with('.') { ext } else { ".jpg" };
            let raw_path = dir.join(format!("w-{ts}{safe_ext}"));
            fs::write(&raw_path, data).map_err(|e| format!("写入壁纸失败: {e}"))?;
            raw_path
        }
    };
    let dst_str = dst_path.to_string_lossy().to_string();

    let (style, tile) = match fit {
        "fit" => ("6", "0"),
        "stretch" => ("2", "0"),
        "center" => ("0", "0"),
        "tile" => ("0", "1"),
        _ => ("10", "0"),
    };

    // 1. Update HKCU + all logged-in user hives under HKEY_USERS\S-1-5-21-*
    set_reg_desktop(HKEY_CURRENT_USER, r"Control Panel\Desktop", &dst_str, style, tile);
    unsafe {
        let empty = to_wide("");
        let mut hku: isize = 0;
        if RegOpenKeyExW(HKEY_USERS, empty.as_ptr(), 0, KEY_ENUMERATE_SUB_KEYS, &mut hku) == 0 {
            let mut idx = 0u32;
            loop {
                let mut buf = [0u16; 256];
                let mut len = buf.len() as u32;
                let rc = RegEnumKeyExW(
                    hku,
                    idx,
                    buf.as_mut_ptr(),
                    &mut len,
                    ptr::null_mut(),
                    ptr::null_mut(),
                    ptr::null_mut(),
                    ptr::null_mut(),
                );
                if rc != 0 {
                    break;
                }
                idx += 1;
                let sid = String::from_utf16_lossy(&buf[..len as usize]);
                if sid.starts_with("S-1-5-21-") && !sid.ends_with("_Classes") {
                    set_reg_desktop(HKEY_USERS, &format!(r"{sid}\Control Panel\Desktop"), &dst_str, style, tile);
                }
            }
            let _ = RegCloseKey(hku);
        }
    }

    // 2. Call Win32 SystemParametersInfoW (impersonating active console user when running in Session 0)
    let dst_w = to_wide(&dst_str);
    let mut applied = false;
    unsafe {
        let sid = WTSGetActiveConsoleSessionId();
        if sid != 0xFFFFFFFF {
            let mut tok: *mut core::ffi::c_void = ptr::null_mut();
            if WTSQueryUserToken(sid, &mut tok) != 0 && !tok.is_null() {
                if ImpersonateLoggedOnUser(tok) != 0 {
                    if SystemParametersInfoW(
                        SPI_SETDESKWALLPAPER,
                        0,
                        dst_w.as_ptr(),
                        SPIF_UPDATEINIFILE_AND_SENDCHANGE,
                    ) != 0
                    {
                        applied = true;
                    }
                    let _ = RevertToSelf();
                }
                let _ = CloseHandle(tok);
            }
        }
        if SystemParametersInfoW(
            SPI_SETDESKWALLPAPER,
            0,
            dst_w.as_ptr(),
            SPIF_UPDATEINIFILE_AND_SENDCHANGE,
        ) != 0
        {
            applied = true;
        }
    }

    if applied {
        Ok("壁纸已通过 Win32 API 下发并即时生效".to_string())
    } else {
        Ok("壁纸已写入注册表（Win32 API，下次交互刷新生效）".to_string())
    }
}

#[cfg(windows)]
fn get_native_wallpaper() -> Result<WallpaperInfo, String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;

    #[link(name = "user32")]
    extern "system" {
        fn SystemParametersInfoW(uiAction: u32, uiParam: u32, pvParam: *mut u16, fWinIni: u32) -> i32;
    }
    #[link(name = "advapi32")]
    extern "system" {
        fn RegOpenKeyExW(hKey: isize, lpSubKey: *const u16, ulOptions: u32, samDesired: u32, phkResult: *mut isize) -> i32;
        fn RegQueryValueExW(hKey: isize, lpValueName: *const u16, lpReserved: *mut u32, lpType: *mut u32, lpData: *mut u8, lpcbData: *mut u32) -> i32;
        fn RegEnumKeyExW(hKey: isize, dwIndex: u32, lpName: *mut u16, lpcchName: *mut u32, lpReserved: *mut u32, lpClass: *mut u16, lpcchClass: *mut u32, lpftLastWriteTime: *mut u8) -> i32;
        fn RegCloseKey(hKey: isize) -> i32;
    }

    const HKEY_CURRENT_USER: isize = -2147483647;
    const HKEY_USERS: isize = -2147483645;
    const KEY_QUERY_VALUE: u32 = 0x0001;
    const KEY_ENUMERATE_SUB_KEYS: u32 = 0x0008;
    const SPI_GETDESKWALLPAPER: u32 = 0x0073;

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(Some(0)).collect()
    }

    fn read_reg_wallpaper(root: isize, subkey: &str) -> Option<String> {
        let sub_w = to_wide(subkey);
        let val_w = to_wide("Wallpaper");
        let mut hkey: isize = 0;
        unsafe {
            if RegOpenKeyExW(root, sub_w.as_ptr(), 0, KEY_QUERY_VALUE, &mut hkey) != 0 {
                return None;
            }
            let mut buf = [0u16; 1024];
            let mut cb = (buf.len() * 2) as u32;
            let rc = RegQueryValueExW(hkey, val_w.as_ptr(), ptr::null_mut(), ptr::null_mut(), buf.as_mut_ptr() as *mut u8, &mut cb);
            let _ = RegCloseKey(hkey);
            if rc != 0 || cb < 2 {
                return None;
            }
            let n = (cb as usize / 2).min(buf.len());
            let s = String::from_utf16_lossy(&buf[..n]).trim_end_matches('\0').trim().to_string();
            if s.is_empty() { None } else { Some(s) }
        }
    }

    // 1. Check active user hives under HKEY_USERS\S-1-5-21-* (works from Session 0 SYSTEM)
    unsafe {
        let empty = to_wide("");
        let mut hku: isize = 0;
        if RegOpenKeyExW(HKEY_USERS, empty.as_ptr(), 0, KEY_ENUMERATE_SUB_KEYS, &mut hku) == 0 {
            let mut idx = 0u32;
            loop {
                let mut buf = [0u16; 256];
                let mut len = buf.len() as u32;
                let rc = RegEnumKeyExW(hku, idx, buf.as_mut_ptr(), &mut len, ptr::null_mut(), ptr::null_mut(), ptr::null_mut(), ptr::null_mut());
                if rc != 0 {
                    break;
                }
                idx += 1;
                let sid = String::from_utf16_lossy(&buf[..len as usize]);
                if sid.starts_with("S-1-5-21-") && !sid.ends_with("_Classes") {
                    if let Some(p) = read_reg_wallpaper(HKEY_USERS, &format!(r"{sid}\Control Panel\Desktop")) {
                        let _ = RegCloseKey(hku);
                        return Ok(WallpaperInfo { path: p, ..Default::default() });
                    }
                }
            }
            let _ = RegCloseKey(hku);
        }
    }
    if let Some(p) = read_reg_wallpaper(HKEY_CURRENT_USER, r"Control Panel\Desktop") {
        return Ok(WallpaperInfo { path: p, ..Default::default() });
    }
    let mut buf = [0u16; 1024];
    unsafe {
        if SystemParametersInfoW(SPI_GETDESKWALLPAPER, buf.len() as u32, buf.as_mut_ptr(), 0) != 0 {
            let s = String::from_utf16_lossy(&buf).trim_end_matches('\0').trim().to_string();
            return Ok(WallpaperInfo { path: s, ..Default::default() });
        }
    }
    Ok(WallpaperInfo::default())
}

#[cfg(target_os = "linux")]
fn apply_native_wallpaper(data: &[u8], ext: &str, fit: &str) -> Result<String, String> {
    use std::collections::HashMap;
    use std::fs;
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    use std::os::unix::process::CommandExt;
    use std::path::Path;
    use std::process::{Command, Stdio};

    #[derive(Default)]
    struct DesktopSess {
        uid: u32,
        gid: u32,
        bus: String,
        disp: String,
        xauth: String,
    }

    let dir = Path::new("/usr/share/backgrounds");
    fs::create_dir_all(dir).map_err(|e| format!("创建壁纸目录失败: {e}"))?;
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            if entry.file_name().to_string_lossy().starts_with("auroraops-wallpaper-") {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
    let safe_ext = if ext.starts_with('.') { ext } else { ".png" };
    let dst = dir.join(format!("auroraops-wallpaper-{}{}", unix_nanos(), safe_ext));
    fs::write(&dst, data).map_err(|e| format!("写入壁纸文件失败: {e}"))?;
    let _ = fs::set_permissions(&dst, fs::Permissions::from_mode(0o644));
    let dst_str = dst.to_string_lossy().to_string();

    // Discover active desktop sessions from /run/user and /proc/<pid>/environ (zero shell!)
    let mut by_uid: HashMap<u32, DesktopSess> = HashMap::new();
    if let Ok(entries) = fs::read_dir("/run/user") {
        for e in entries.flatten() {
            if let Ok(uid) = e.file_name().to_string_lossy().parse::<u32>() {
                if uid < 1000 {
                    continue;
                }
                let bus_path = e.path().join("bus");
                if bus_path.exists() {
                    let gid = e.metadata().map(|m| m.gid()).unwrap_or(uid);
                    by_uid.insert(
                        uid,
                        DesktopSess {
                            uid,
                            gid,
                            bus: format!("unix:path={}", bus_path.display()),
                            disp: ":0".to_string(),
                            xauth: String::new(),
                        },
                    );
                }
            }
        }
    }

    let desktop_procs = [
        "ukui-session",
        "mate-session",
        "dde-session",
        "gnome-session",
        "xfce4-session",
        "plasmashell",
        "ukui-panel",
        "marco",
    ];
    if let Ok(procs) = fs::read_dir("/proc") {
        for pe in procs.flatten() {
            if pe.file_name().to_string_lossy().parse::<u32>().is_err() {
                continue;
            }
            let Ok(comm) = fs::read_to_string(pe.path().join("comm")) else {
                continue;
            };
            let comm = comm.trim();
            if !desktop_procs.iter().any(|dp| comm.contains(dp)) {
                continue;
            }
            let Ok(meta) = pe.metadata() else { continue };
            let uid = meta.uid();
            if uid < 1000 {
                continue;
            }
            let Ok(env_raw) = fs::read(pe.path().join("environ")) else {
                continue;
            };
            let sess = by_uid.entry(uid).or_insert_with(|| DesktopSess {
                uid,
                gid: meta.gid(),
                bus: String::new(),
                disp: ":0".to_string(),
                xauth: String::new(),
            });
            sess.gid = meta.gid();
            for chunk in env_raw.split(|b| *b == 0) {
                let s = String::from_utf8_lossy(chunk);
                if let Some(v) = s.strip_prefix("DBUS_SESSION_BUS_ADDRESS=") {
                    sess.bus = v.to_string();
                } else if let Some(v) = s.strip_prefix("DISPLAY=") {
                    sess.disp = v.to_string();
                } else if let Some(v) = s.strip_prefix("XAUTHORITY=") {
                    sess.xauth = v.to_string();
                }
            }
        }
    }

    let opt = match fit {
        "fit" => "scaled",
        "stretch" => "stretched",
        "center" => "centered",
        "tile" => "wallpaper",
        _ => "zoom",
    };

    let is_root = unsafe { libc::geteuid() == 0 };
    let run_as = |sess: &DesktopSess, bin: &str, args: &[&str]| -> bool {
        let mut cmd = Command::new(bin);
        cmd.args(args)
            .env("PATH", "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin")
            .env("DBUS_SESSION_BUS_ADDRESS", &sess.bus)
            .env("XDG_RUNTIME_DIR", format!("/run/user/{}", sess.uid))
            .env("DISPLAY", &sess.disp)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        if !sess.xauth.is_empty() {
            cmd.env("XAUTHORITY", &sess.xauth);
        }
        if is_root && sess.uid != 0 {
            cmd.uid(sess.uid).gid(sess.gid);
        }
        cmd.status().map(|s| s.success()).unwrap_or(false)
    };

    let mut applied = 0usize;
    let file_uri = format!("file://{dst_str}");
    for sess in by_uid.values() {
        if sess.bus.is_empty() {
            continue;
        }
        let mut ok = false;
        if run_as(sess, "gsettings", &["set", "org.mate.background", "picture-filename", &dst_str]) {
            let _ = run_as(sess, "gsettings", &["set", "org.mate.background", "picture-options", opt]);
            ok = true;
        }
        if run_as(sess, "gsettings", &["set", "org.ukui.desktop.background", "picture-filename", &dst_str]) {
            let _ = run_as(sess, "gsettings", &["set", "org.ukui.desktop.background", "picture-options", opt]);
            ok = true;
        }
        if run_as(sess, "gsettings", &["set", "org.gnome.desktop.background", "picture-uri", &file_uri]) {
            let _ = run_as(sess, "gsettings", &["set", "org.gnome.desktop.background", "picture-uri-dark", &file_uri]);
            let _ = run_as(sess, "gsettings", &["set", "org.gnome.desktop.background", "picture-options", opt]);
            ok = true;
        }
        if run_as(
            sess,
            "dbus-send",
            &[
                "--session",
                "--dest=com.deepin.daemon.Appearance",
                "--type=method_call",
                "/com/deepin/daemon/Appearance",
                "com.deepin.daemon.Appearance.Set",
                "string:background",
                &format!("string:{file_uri}"),
            ],
        ) {
            ok = true;
        }
        if ok {
            applied += 1;
        }
    }

    if applied == 0 {
        Ok("壁纸已写入系统目录（未检测到活跃图形会话）".to_string())
    } else {
        Ok(format!("壁纸已通过系统接口原生生效（{applied} 个桌面会话）"))
    }
}

#[cfg(target_os = "linux")]
fn get_native_wallpaper() -> Result<WallpaperInfo, String> {
    use std::fs;
    use std::os::unix::fs::MetadataExt;
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};

    let is_root = unsafe { libc::geteuid() == 0 };
    let queries = [
        ["get", "org.mate.background", "picture-filename"],
        ["get", "org.ukui.desktop.background", "picture-filename"],
        ["get", "org.gnome.desktop.background", "picture-uri"],
    ];

    if let Ok(entries) = fs::read_dir("/run/user") {
        for e in entries.flatten() {
            let Ok(uid) = e.file_name().to_string_lossy().parse::<u32>() else {
                continue;
            };
            if uid < 1000 {
                continue;
            }
            let bus_path = e.path().join("bus");
            if !bus_path.exists() {
                continue;
            }
            let gid = e.metadata().map(|m| m.gid()).unwrap_or(uid);
            let bus = format!("unix:path={}", bus_path.display());
            for q in &queries {
                let mut cmd = Command::new("gsettings");
                cmd.args(q)
                    .env("PATH", "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin")
                    .env("DBUS_SESSION_BUS_ADDRESS", &bus)
                    .env("XDG_RUNTIME_DIR", format!("/run/user/{uid}"))
                    .stdin(Stdio::null())
                    .stderr(Stdio::null());
                if is_root && uid != 0 {
                    cmd.uid(uid).gid(gid);
                }
                if let Ok(out) = cmd.output() {
                    if out.status.success() {
                        let raw = String::from_utf8_lossy(&out.stdout);
                        let clean = raw
                            .trim()
                            .trim_matches(|c| c == '\'' || c == '"')
                            .trim_start_matches("file://")
                            .trim()
                            .to_string();
                        if !clean.is_empty() {
                            return Ok(WallpaperInfo { path: clean, ..Default::default() });
                        }
                    }
                }
            }
        }
    }
    Ok(WallpaperInfo::default())
}

#[cfg(not(any(windows, target_os = "linux")))]
fn get_native_wallpaper() -> Result<WallpaperInfo, String> {
    Err("当前操作系统暂不支持读取壁纸".to_string())
}

#[cfg(not(any(windows, target_os = "linux")))]
fn apply_native_wallpaper(_data: &[u8], _ext: &str, _fit: &str) -> Result<String, String> {
    Err("当前操作系统暂不支持原生壁纸设置".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rewrites_lan_url_to_connected_server_base() {
        let out = rewrite_url_with_server_base(
            "http://192.168.200.197:8000/admin/opsDevice/wallpaper/abc.png?exp=1&sig=2",
            "https://mt.niceaigc.cn:18443",
        );
        assert_eq!(
            out.as_deref(),
            Some("https://mt.niceaigc.cn:18443/admin/opsDevice/wallpaper/abc.png?exp=1&sig=2")
        );
    }
}
