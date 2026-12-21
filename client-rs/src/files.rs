use std::fs;
use std::path::{Path, PathBuf};

use base64::Engine;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::channel::AgentFrame;

const MAX_FILE_TRANSFER_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct FileEntry {
    name: String,
    path: String,
    is_dir: bool,
    size: u64,
    mod_time: String,
    mode: String,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct FileReqPayload {
    #[serde(default)]
    path: String,
    #[serde(default)]
    from: String,
    #[serde(default)]
    to: String,
}

pub fn handle_file_rpc(req: AgentFrame) -> AgentFrame {
    let action = req.action.as_deref().unwrap_or("");
    let p: FileReqPayload = req
        .payload
        .as_ref()
        .and_then(|v| serde_json::from_value(v.clone()).ok())
        .unwrap_or_default();

    let fail = |msg: String| AgentFrame {
        frame_type: "file_res".into(),
        request_id: req.request_id.clone(),
        error: Some(msg),
        ..Default::default()
    };

    let ok_json = |val: Value| AgentFrame {
        frame_type: "file_res".into(),
        request_id: req.request_id.clone(),
        payload: Some(val),
        ..Default::default()
    };

    match action {
        "home" => {
            let home = user_home_dir();
            let sep = std::path::MAIN_SEPARATOR.to_string();
            let roots = list_roots();
            ok_json(json!({
                "home": home.to_string_lossy(),
                "separator": sep,
                "roots": roots,
            }))
        }
        "list" => {
            let target = if p.path.trim().is_empty() {
                user_home_dir()
            } else {
                PathBuf::from(p.path.trim())
            };
            let rd = match fs::read_dir(&target) {
                Ok(r) => r,
                Err(e) => return fail(e.to_string()),
            };
            let mut entries = Vec::new();
            for entry in rd.flatten() {
                let Ok(meta) = entry.metadata() else {
                    continue;
                };
                let name = entry.file_name().to_string_lossy().to_string();
                let full = target.join(&name);
                let mod_time = meta
                    .modified()
                    .ok()
                    .map(|t| {
                        let dt: DateTime<Utc> = t.into();
                        dt.format("%Y-%m-%dT%H:%M:%SZ").to_string()
                    })
                    .unwrap_or_default();
                entries.push(FileEntry {
                    name,
                    path: full.to_string_lossy().to_string(),
                    is_dir: meta.is_dir(),
                    size: meta.len(),
                    mod_time,
                    mode: format_mode(&meta),
                });
            }
            entries.sort_by(|a, b| {
                b.is_dir
                    .cmp(&a.is_dir)
                    .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            });
            let parent = target
                .parent()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_default();
            ok_json(json!({
                "path": target.to_string_lossy(),
                "parent": parent,
                "entries": entries,
            }))
        }
        "read" => {
            let trimmed = p.path.trim();
            if trimmed.is_empty() || trimmed == "." {
                return fail("path is required".into());
            }
            let target = PathBuf::from(trimmed);
            let meta = match fs::metadata(&target) {
                Ok(m) => m,
                Err(e) => return fail(e.to_string()),
            };
            if meta.is_dir() {
                return fail("cannot read directory as file".into());
            }
            if meta.len() as usize > MAX_FILE_TRANSFER_BYTES {
                return fail("file exceeds 8 MiB single-request limit".into());
            }
            let data = match fs::read(&target) {
                Ok(d) => d,
                Err(e) => return fail(e.to_string()),
            };
            if data.len() > MAX_FILE_TRANSFER_BYTES {
                return fail("file exceeds 8 MiB single-request limit".into());
            }
            let mod_time = meta
                .modified()
                .ok()
                .map(|t| {
                    let dt: DateTime<Utc> = t.into();
                    dt.format("%Y-%m-%dT%H:%M:%SZ").to_string()
                })
                .unwrap_or_default();
            let name = target
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default();
            let is_text = is_likely_text(&data);
            let b64 = base64::engine::general_purpose::STANDARD.encode(&data);
            AgentFrame {
                frame_type: "file_res".into(),
                request_id: req.request_id.clone(),
                payload: Some(json!({
                    "path": target.to_string_lossy(),
                    "name": name,
                    "size": data.len(),
                    "isText": is_text,
                    "modTime": mod_time,
                })),
                data: Some(b64),
                ..Default::default()
            }
        }
        "write" => {
            let trimmed = p.path.trim();
            if trimmed.is_empty() || trimmed == "." {
                return fail("path is required".into());
            }
            let raw_b64 = req.data.as_deref().unwrap_or("");
            let data = match base64::engine::general_purpose::STANDARD.decode(raw_b64) {
                Ok(d) => d,
                Err(_) => return fail("invalid base64 file content".into()),
            };
            if data.len() > MAX_FILE_TRANSFER_BYTES {
                return fail("file exceeds 8 MiB single-request limit".into());
            }
            let target = PathBuf::from(trimmed);
            if let Some(parent) = target.parent() {
                if let Err(e) = fs::create_dir_all(parent) {
                    return fail(e.to_string());
                }
            }
            let tmp_name = format!(
                ".auroraops-write-{}",
                uuid::Uuid::new_v4().simple()
            );
            let tmp_path = target
                .parent()
                .unwrap_or_else(|| Path::new("."))
                .join(tmp_name);
            if let Err(e) = fs::write(&tmp_path, &data) {
                let _ = fs::remove_file(&tmp_path);
                return fail(e.to_string());
            }
            if let Err(e) = fs::rename(&tmp_path, &target) {
                let _ = fs::remove_file(&tmp_path);
                return fail(e.to_string());
            }
            ok_json(json!({
                "path": target.to_string_lossy(),
                "size": data.len(),
            }))
        }
        "mkdir" => {
            let trimmed = p.path.trim();
            if trimmed.is_empty() || trimmed == "." {
                return fail("path is required".into());
            }
            if let Err(e) = fs::create_dir_all(trimmed) {
                return fail(e.to_string());
            }
            ok_json(json!({ "path": trimmed }))
        }
        "rename" => {
            let from = p.from.trim();
            let to = p.to.trim();
            if from.is_empty() || to.is_empty() || from == "." || to == "." {
                return fail("from and to paths are required".into());
            }
            if let Err(e) = fs::rename(from, to) {
                return fail(e.to_string());
            }
            ok_json(json!({ "from": from, "to": to }))
        }
        "delete" => {
            let trimmed = p.path.trim();
            if trimmed.is_empty()
                || trimmed == "."
                || trimmed == "/"
                || (trimmed.len() <= 3 && trimmed.ends_with(":\\"))
            {
                return fail("refusing to delete root path".into());
            }
            let target = Path::new(trimmed);
            let res = if target.is_dir() {
                fs::remove_dir_all(target)
            } else {
                fs::remove_file(target)
            };
            if let Err(e) = res {
                return fail(e.to_string());
            }
            ok_json(json!({ "path": trimmed }))
        }
        _ => fail("unsupported file action".into()),
    }
}

fn user_home_dir() -> PathBuf {
    #[cfg(windows)]
    if let Ok(p) = std::env::var("USERPROFILE") {
        if !p.trim().is_empty() {
            return PathBuf::from(p);
        }
    }
    if let Ok(h) = std::env::var("HOME") {
        if !h.trim().is_empty() {
            return PathBuf::from(h);
        }
    }
    #[cfg(windows)]
    {
        PathBuf::from("C:\\")
    }
    #[cfg(not(windows))]
    {
        PathBuf::from("/")
    }
}

fn list_roots() -> Vec<String> {
    #[cfg(windows)]
    {
        let mut out = Vec::new();
        for c in b'C'..=b'Z' {
            let r = format!("{}:\\", c as char);
            if Path::new(&r).exists() {
                out.push(r);
            }
        }
        if out.is_empty() {
            out.push("C:\\".into());
        }
        out
    }
    #[cfg(not(windows))]
    {
        vec!["/".into()]
    }
}

fn format_mode(meta: &fs::Metadata) -> String {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = meta.permissions().mode();
        let kind = if meta.is_dir() { 'd' } else { '-' };
        let bits = [
            (0o400, 'r'),
            (0o200, 'w'),
            (0o100, 'x'),
            (0o040, 'r'),
            (0o020, 'w'),
            (0o010, 'x'),
            (0o004, 'r'),
            (0o002, 'w'),
            (0o001, 'x'),
        ];
        let mut s = String::with_capacity(10);
        s.push(kind);
        for (mask, ch) in bits {
            s.push(if mode & mask != 0 { ch } else { '-' });
        }
        s
    }
    #[cfg(not(unix))]
    {
        if meta.is_dir() {
            "drwxr-xr-x".into()
        } else {
            "-rw-r--r--".into()
        }
    }
}

fn is_likely_text(data: &[u8]) -> bool {
    if data.is_empty() {
        return true;
    }
    let sample = &data[..data.len().min(8192)];
    if sample.contains(&0) {
        return false;
    }
    std::str::from_utf8(sample).is_ok()
}
