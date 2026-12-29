use std::path::PathBuf;

use anyhow::{anyhow, bail, Context, Result};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const PROTOCOL_VERSION: u32 = 1;

pub const METHOD_GET_CAPABILITIES: &str = "get_capabilities";
pub const METHOD_GET_STATUS: &str = "get_status";
pub const METHOD_GET_DIAGNOSTICS: &str = "get_diagnostics";
pub const METHOD_LIST_NEARBY_SERVERS: &str = "list_nearby_servers";
pub const METHOD_PROBE_SERVER: &str = "probe_server";
pub const METHOD_FETCH_SCHEMA: &str = "fetch_schema";
pub const METHOD_STAGE_IMAGE: &str = "stage_image";
pub const METHOD_ENROLL: &str = "enroll";
pub const METHOD_FETCH_PROFILE: &str = "fetch_profile";
pub const METHOD_UPDATE_PROFILE: &str = "update_profile";
pub const METHOD_CHANGE_DEVICE_PASSWORD: &str = "change_device_password";
pub const METHOD_FLUSH_DIAGNOSTICS: &str = "flush_diagnostics";
pub const METHOD_REPORT_INVENTORY: &str = "report_inventory";
pub const METHOD_CHAT_HISTORY: &str = "chat_history";
pub const METHOD_SUBSCRIBE_EVENTS: &str = "subscribe_events";
pub const METHOD_CHAT_SEND: &str = "chat_send";
pub const METHOD_CHAT_UPLOAD: &str = "chat_upload";
pub const METHOD_CHAT_DOWNLOAD: &str = "chat_download";
pub const METHOD_CHAT_ACK: &str = "chat_ack";
pub const METHOD_CHAT_CLEAR_LOCAL: &str = "chat_clear_local";
pub const METHOD_SUPPORT_REQUEST: &str = "support_request";
pub const METHOD_SUPPORT_CANCEL: &str = "support_cancel";

#[cfg(unix)]
pub const TRANSPORT_NAME: &str = "unix-domain-socket";
#[cfg(windows)]
pub const TRANSPORT_NAME: &str = "windows-named-pipe";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub version: u32,
    pub id: String,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Response {
    pub version: u32,
    pub id: String,
    pub ok: bool,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub error: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub code: String,
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub result: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub protocol_version: u32,
    pub core: String,
    pub gui: String,
    pub version: String,
    pub transport: String,
    pub read_methods: Vec<String>,
    pub write_methods: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct CallerIdentity {
    pub uid: u32,
    pub gid: u32,
    pub pid: i32,
    pub is_writer: bool,
}

#[derive(Debug, Clone, Default)]
pub struct AccessPolicy {
    pub allowed_read_uids: Vec<u32>,
    pub allowed_write_uids: Vec<u32>,
    pub require_same_uid: bool,
    pub allow_local_desktop_writers: bool,
}

pub fn is_write_method(method: &str) -> bool {
    !matches!(
        method,
        METHOD_GET_CAPABILITIES
            | METHOD_GET_STATUS
            | METHOD_GET_DIAGNOSTICS
            | METHOD_LIST_NEARBY_SERVERS
            | METHOD_SUBSCRIBE_EVENTS
    )
}

pub fn default_address() -> String {
    #[cfg(unix)]
    {
        if let Ok(run) = std::env::var("XDG_RUNTIME_DIR") {
            if !run.trim().is_empty() {
                return PathBuf::from(run)
                    .join("auroraops")
                    .join("service.sock")
                    .to_string_lossy()
                    .to_string();
            }
        }
        "/run/auroraops/service.sock".to_string()
    }
    #[cfg(windows)]
    {
        r"\\.\pipe\AuroraOpsServiceV1".to_string()
    }
}

pub fn ok_response(id: String, value: impl Serialize) -> Response {
    Response {
        version: PROTOCOL_VERSION,
        id,
        ok: true,
        error: String::new(),
        code: String::new(),
        result: serde_json::to_value(value).unwrap_or(Value::Null),
    }
}

pub fn err_response(id: String, code: &str, msg: impl Into<String>) -> Response {
    Response {
        version: PROTOCOL_VERSION,
        id,
        ok: false,
        error: msg.into(),
        code: code.to_string(),
        result: Value::Null,
    }
}

#[cfg(unix)]
pub fn call_sync<P: Serialize, R: DeserializeOwned>(
    addr: &str,
    method: &str,
    params: Option<&P>,
) -> Result<R> {
    use std::io::{BufRead, BufReader, Write};
    use std::os::unix::net::UnixStream;
    use std::time::Duration;

    let mut stream = UnixStream::connect(addr)
        .with_context(|| format!("connect to service IPC socket {addr}"))?;
    stream.set_read_timeout(Some(Duration::from_secs(20)))?;
    stream.set_write_timeout(Some(Duration::from_secs(10)))?;

    let req = Request {
        version: PROTOCOL_VERSION,
        id: format!("req-{}", uuid::Uuid::new_v4()),
        method: method.to_string(),
        params: match params {
            Some(p) => serde_json::to_value(p)?,
            None => Value::Null,
        },
    };
    let mut line = serde_json::to_vec(&req)?;
    line.push(b'\n');
    stream.write_all(&line)?;

    let mut reader = BufReader::new(stream);
    let mut resp_line = String::new();
    reader.read_line(&mut resp_line)?;
    let resp: Response =
        serde_json::from_str(resp_line.trim()).context("decode IPC response JSON")?;
    if resp.version != PROTOCOL_VERSION {
        bail!(
            "IPC version mismatch: got {} want {}",
            resp.version,
            PROTOCOL_VERSION
        );
    }
    if !resp.ok {
        if !resp.code.is_empty() {
            bail!("{}: {}", resp.code, resp.error);
        }
        bail!("{}", resp.error);
    }
    serde_json::from_value(resp.result).map_err(|e| anyhow!("decode IPC result: {e}"))
}

#[cfg(windows)]
pub fn call_sync<P: Serialize, R: DeserializeOwned>(
    addr: &str,
    method: &str,
    params: Option<&P>,
) -> Result<R> {
    use std::fs::OpenOptions;
    use std::io::{BufRead, BufReader, Write};

    let mut pipe = {
        let mut last_err = None;
        let mut opened = None;
        for _ in 0..20 {
            match OpenOptions::new().read(true).write(true).open(addr) {
                Ok(f) => {
                    opened = Some(f);
                    break;
                }
                Err(e) if e.raw_os_error() == Some(231) => {
                    last_err = Some(e);
                    std::thread::sleep(std::time::Duration::from_millis(25));
                }
                Err(e) => {
                    last_err = Some(e);
                    break;
                }
            }
        }
        match opened {
            Some(f) => f,
            None => {
                let err = last_err.unwrap_or_else(|| std::io::Error::other("pipe unavailable"));
                return Err(anyhow!(err)).with_context(|| format!("open Windows Named Pipe {addr}"));
            }
        }
    };
    let req = Request {
        version: PROTOCOL_VERSION,
        id: format!("req-{}", uuid::Uuid::new_v4()),
        method: method.to_string(),
        params: match params {
            Some(p) => serde_json::to_value(p)?,
            None => Value::Null,
        },
    };
    let mut line = serde_json::to_vec(&req)?;
    line.push(b'\n');
    pipe.write_all(&line)?;
    pipe.flush()?;

    let mut reader = BufReader::new(pipe);
    let mut resp_line = String::new();
    reader.read_line(&mut resp_line)?;
    let resp: Response = serde_json::from_str(resp_line.trim())?;
    if !resp.ok {
        bail!("{}: {}", resp.code, resp.error);
    }
    serde_json::from_value(resp.result).map_err(|e| anyhow!("decode IPC result: {e}"))
}

#[cfg(unix)]
fn evaluate_unix_peer(peer_uid: u32, self_uid: u32, policy: &AccessPolicy) -> Result<bool> {
    let mut read_allowed =
        peer_uid == 0 || peer_uid == self_uid || policy.allowed_read_uids.contains(&peer_uid);
    if !read_allowed && policy.allowed_read_uids.is_empty() && !policy.require_same_uid {
        read_allowed = true;
    }
    if !read_allowed {
        bail!("peer uid {peer_uid} denied IPC access");
    }

    let mut write_allowed =
        peer_uid == 0 || peer_uid == self_uid || policy.allowed_write_uids.contains(&peer_uid);
    if !write_allowed
        && policy.allow_local_desktop_writers
        && policy.allowed_write_uids.is_empty()
        && !policy.require_same_uid
        && peer_uid >= 1000
    {
        write_allowed = true;
    }
    if !policy.allowed_write_uids.is_empty() && !policy.allowed_write_uids.contains(&peer_uid) {
        write_allowed = false;
    }

    Ok(write_allowed)
}

#[cfg(unix)]
pub fn inspect_unix_peer(
    stream: &tokio::net::UnixStream,
    policy: &AccessPolicy,
) -> Result<CallerIdentity> {
    let cred = stream.peer_cred().context("read SO_PEERCRED")?;
    let peer_uid = cred.uid();
    let self_uid = unsafe { libc::geteuid() };
    let write_allowed = evaluate_unix_peer(peer_uid, self_uid, policy)?;

    Ok(CallerIdentity {
        uid: peer_uid,
        gid: cred.gid(),
        pid: cred.pid().unwrap_or(0),
        is_writer: write_allowed,
    })
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn root_service_allows_local_desktop_writer_when_enabled() {
        let policy = AccessPolicy {
            allow_local_desktop_writers: true,
            ..Default::default()
        };
        assert!(evaluate_unix_peer(1000, 0, &policy).unwrap());
        assert!(!evaluate_unix_peer(33, 0, &policy).unwrap());
    }

    #[test]
    fn default_and_system_policies_reject_unlisted_desktop_writer() {
        let default_policy = AccessPolicy::default();
        assert!(!evaluate_unix_peer(1000, 0, &default_policy).unwrap());

        let locked_policy = AccessPolicy {
            require_same_uid: true,
            allow_local_desktop_writers: true,
            ..Default::default()
        };
        assert!(evaluate_unix_peer(1000, 0, &locked_policy).is_err());

        let explicit_list = AccessPolicy {
            allowed_write_uids: vec![999_999],
            allow_local_desktop_writers: true,
            ..Default::default()
        };
        assert!(!evaluate_unix_peer(1000, 0, &explicit_list).unwrap());
    }
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ServiceEvent {
    Snapshot,
    State,
    Chat,
}

#[cfg(feature = "gui")]
pub async fn subscribe_events(addr: &str, mut on_event: impl FnMut(ServiceEvent)) -> Result<()> {
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

    #[cfg(unix)]
    let mut stream = tokio::net::UnixStream::connect(addr).await?;
    #[cfg(windows)]
    let mut stream = tokio::net::windows::named_pipe::ClientOptions::new().open(addr)?;

    const ID: &str = "service-events";
    let mut request = serde_json::to_vec(&Request {
        version: PROTOCOL_VERSION,
        id: ID.into(),
        method: METHOD_SUBSCRIBE_EVENTS.into(),
        params: Value::Null,
    })?;
    request.push(b'\n');
    stream.write_all(&request).await?;

    let mut reader = BufReader::new(stream);
    let mut line = Vec::new();
    loop {
        line.clear();
        let len = (&mut reader).take(4096).read_until(b'\n', &mut line).await?;
        if len == 0 {
            return Ok(());
        }
        let response: Response = serde_json::from_slice(&line)?;
        if !response.ok {
            bail!("service event subscription: {} {}", response.code, response.error);
        }
        if response.version != PROTOCOL_VERSION || response.id != ID {
            bail!("invalid service event subscription response");
        }
        on_event(serde_json::from_value(response.result)?);
    }
}
