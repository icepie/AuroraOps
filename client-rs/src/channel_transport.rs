//! Multi-transport device channel connector supporting WebSocket, framed TCP (:8099),
//! and framed KCP over UDP (:8098) fallback when TCP/WebSocket is unavailable.
//!
//! Wire format matches `server/internal/pkg/agentproto/framing.go`:
//! `[kind: u8][length: u32 big-endian][payload: length bytes]`.

use std::net::SocketAddr;
use std::time::Duration;

use anyhow::{anyhow, bail, Context, Result};
use futures_util::{SinkExt, StreamExt};
use serde_json::json;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio_kcp::{KcpConfig, KcpNoDelayConfig, KcpStream};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message;

use crate::channel::{build_ws_connector, AgentFrame};

pub const WIRE_KIND_JSON: u8 = 1;
pub const WIRE_KIND_PING: u8 = 3;
pub const WIRE_KIND_PONG: u8 = 4;
pub const WIRE_KIND_CLOSE: u8 = 5;
pub const MAX_WIRE_PAYLOAD: usize = 16 * 1024 * 1024;

pub const DEFAULT_TCP_CHANNEL_PORT: u16 = 8099;
pub const DEFAULT_KCP_CHANNEL_PORT: u16 = 8098;

pub struct ConnectedChannel {
    pub transport_kind: &'static str, // "ws" | "tcp" | "kcp"
    pub endpoint: String,
    pub out_tx: mpsc::Sender<AgentFrame>,
    pub in_rx: mpsc::Receiver<Result<AgentFrame>>,
    tasks: Vec<tokio::task::JoinHandle<()>>,
}

impl ConnectedChannel {
    pub fn abort_tasks(&self) {
        for t in &self.tasks {
            t.abort();
        }
    }
}

impl Drop for ConnectedChannel {
    fn drop(&mut self) {
        self.abort_tasks();
    }
}

pub fn build_ws_url(server_url: &str) -> Result<String> {
    let mut u = url::Url::parse(server_url.trim().trim_end_matches('/'))?;
    match u.scheme() {
        "https" => {
            let _ = u.set_scheme("wss");
        }
        "http" => {
            let _ = u.set_scheme("ws");
        }
        "ws" | "wss" => {}
        other => bail!("unsupported scheme {other}"),
    }
    let base_path = u.path().trim_end_matches('/');
    u.set_path(&format!("{base_path}/api/v1/client/channel/ws"));
    u.set_query(None);
    Ok(u.to_string())
}

/// Derives fallback framed TCP (`:8099`) and KCP/UDP (`:8098`) socket addresses from `server_url`.
pub fn derive_stream_fallback_addrs(server_url: &str) -> (Option<String>, Option<String>) {
    let trimmed = server_url.trim();
    if let Some(rest) = trimmed
        .strip_prefix("kcp://")
        .or_else(|| trimmed.strip_prefix("udp://"))
    {
        let host_port = rest.split('/').next().unwrap_or("").trim();
        if !host_port.is_empty() {
            return (None, Some(host_port.to_string()));
        }
    }
    if let Some(rest) = trimmed.strip_prefix("tcp://") {
        let host_port = rest.split('/').next().unwrap_or("").trim();
        if !host_port.is_empty() {
            let kcp = host_port
                .rsplit_once(':')
                .map(|(h, _)| format!("{h}:{DEFAULT_KCP_CHANNEL_PORT}"));
            return (Some(host_port.to_string()), kcp);
        }
    }
    let Ok(u) = url::Url::parse(trimmed) else {
        return (None, None);
    };
    let Some(host) = u.host_str() else {
        return (None, None);
    };
    let host_fmt = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]")
    } else {
        host.to_string()
    };
    (
        Some(format!("{host_fmt}:{DEFAULT_TCP_CHANNEL_PORT}")),
        Some(format!("{host_fmt}:{DEFAULT_KCP_CHANNEL_PORT}")),
    )
}

fn is_auth_rejection_error(err: &anyhow::Error) -> bool {
    let msg = err.to_string().to_ascii_lowercase();
    msg.contains("401") || msg.contains("403") || msg.contains("invalid device credentials")
}

/// Connects to the AuroraOps server channel with automatic fallback:
/// 1. WebSocket (`ws://` / `wss://`)
/// 2. Framed TCP (`:8099`)
/// 3. Framed KCP over UDP (`:8098`) — UDP fallback when TCP is blocked or unusable.
pub async fn connect_channel_with_fallback(
    server_url: &str,
    ca_cert_path: &str,
    device_uuid: &str,
    device_credential: &str,
) -> Result<ConnectedChannel> {
    let trimmed = server_url.trim();
    let (tcp_addr, kcp_addr) = derive_stream_fallback_addrs(trimmed);

    // Direct KCP/UDP endpoint configured explicitly.
    if trimmed.starts_with("kcp://") || trimmed.starts_with("udp://") {
        let addr = kcp_addr.ok_or_else(|| anyhow!("invalid kcp/udp endpoint: {trimmed}"))?;
        return connect_kcp_channel(&addr, device_uuid, device_credential).await;
    }

    // 1. Primary: WebSocket (HTTP/HTTPS)
    let mut errors = Vec::new();
    if !trimmed.starts_with("tcp://") {
        match connect_ws_channel(trimmed, ca_cert_path, device_uuid, device_credential).await {
            Ok(ch) => return Ok(ch),
            Err(err) => {
                if is_auth_rejection_error(&err) {
                    return Err(err);
                }
                errors.push(format!("ws: {err}"));
            }
        }
    }

    // 2. Fallback 1: Framed TCP (:8099)
    if let Some(addr) = tcp_addr {
        match connect_tcp_channel(&addr, device_uuid, device_credential).await {
            Ok(ch) => return Ok(ch),
            Err(err) => {
                if is_auth_rejection_error(&err) {
                    return Err(err);
                }
                errors.push(format!("tcp({addr}): {err}"));
            }
        }
    }

    // 3. Fallback 2: Framed KCP over UDP (:8098)
    if let Some(addr) = kcp_addr {
        match connect_kcp_channel(&addr, device_uuid, device_credential).await {
            Ok(ch) => return Ok(ch),
            Err(err) => {
                if is_auth_rejection_error(&err) {
                    return Err(err);
                }
                errors.push(format!("kcp/udp({addr}): {err}"));
            }
        }
    }

    // 4. Fallback 3: LAN UDP discovery (UDP 18097) -> same-LAN KCP/UDP (:8098), TCP (:8099), or WS.
    // Enables same-LAN devices (e.g. when enrolled via public domain and internet/TCP drops)
    // to seamlessly reconnect to the local AuroraOps server over LAN UDP/KCP.
    let primary_host = url::Url::parse(trimmed)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()));
    if let Ok(nearby) = crate::discovery::discover_servers(
        crate::discovery::DEFAULT_SERVER_PORT,
        crate::discovery::DEFAULT_PROBE_TIMEOUT,
    )
    .await
    {
        for srv in nearby {
            let Ok(u) = url::Url::parse(&srv.server_url) else {
                continue;
            };
            let Some(host) = u.host_str() else {
                continue;
            };
            if primary_host
                .as_deref()
                .is_some_and(|ph| ph.eq_ignore_ascii_case(host))
            {
                continue;
            }
            let lan_kcp = format!("{host}:{DEFAULT_KCP_CHANNEL_PORT}");
            match connect_kcp_channel(&lan_kcp, device_uuid, device_credential).await {
                Ok(ch) => return Ok(ch),
                Err(err) => {
                    if is_auth_rejection_error(&err) {
                        return Err(err);
                    }
                    errors.push(format!("lan-kcp({lan_kcp}): {err}"));
                }
            }
            let lan_tcp = format!("{host}:{DEFAULT_TCP_CHANNEL_PORT}");
            match connect_tcp_channel(&lan_tcp, device_uuid, device_credential).await {
                Ok(ch) => return Ok(ch),
                Err(err) => {
                    if is_auth_rejection_error(&err) {
                        return Err(err);
                    }
                    errors.push(format!("lan-tcp({lan_tcp}): {err}"));
                }
            }
            match connect_ws_channel(&srv.server_url, ca_cert_path, device_uuid, device_credential)
                .await
            {
                Ok(ch) => return Ok(ch),
                Err(err) => {
                    if is_auth_rejection_error(&err) {
                        return Err(err);
                    }
                    errors.push(format!("lan-ws({}): {err}", srv.server_url));
                }
            }
        }
    }

    bail!("all channel transports failed ({})", errors.join("; "))
}

async fn connect_ws_channel(
    server_url: &str,
    ca_cert_path: &str,
    device_uuid: &str,
    device_credential: &str,
) -> Result<ConnectedChannel> {
    let ws_url = build_ws_url(server_url)?;
    let mut req = ws_url.clone().into_client_request()?;
    req.headers_mut()
        .insert("X-Device-UUID", HeaderValue::from_str(device_uuid)?);
    req.headers_mut().insert(
        "Authorization",
        HeaderValue::from_str(&format!("Bearer {device_credential}"))?,
    );

    let connector = build_ws_connector(ca_cert_path)?;
    let (ws_stream, _) = tokio::time::timeout(
        Duration::from_secs(10),
        tokio_tungstenite::connect_async_tls_with_config(req, None, false, connector),
    )
    .await
    .map_err(|_| anyhow!("websocket connect timeout"))??;

    let (mut write, mut read) = ws_stream.split();
    let (out_tx, mut out_rx) = mpsc::channel::<AgentFrame>(128);
    let (in_tx, in_rx) = mpsc::channel::<Result<AgentFrame>>(128);

    let writer = tokio::spawn(async move {
        while let Some(frame) = out_rx.recv().await {
            if let Ok(text) = serde_json::to_string(&frame) {
                if write.send(Message::Text(text.into())).await.is_err() {
                    break;
                }
            }
        }
    });

    let out_tx_pong = out_tx.clone();
    let reader = tokio::spawn(async move {
        loop {
            match tokio::time::timeout(Duration::from_secs(90), read.next()).await {
                Err(_) => {
                    let _ = in_tx.send(Err(anyhow!("websocket read timed out (90s)"))).await;
                    break;
                }
                Ok(Some(Ok(Message::Text(text)))) => {
                    if let Ok(frame) = serde_json::from_str::<AgentFrame>(&text) {
                        if in_tx.send(Ok(frame)).await.is_err() {
                            break;
                        }
                    }
                }
                Ok(Some(Ok(Message::Ping(_)))) => {
                    let _ = out_tx_pong
                        .send(AgentFrame {
                            frame_type: "pong".into(),
                            ..Default::default()
                        })
                        .await;
                }
                Ok(Some(Ok(Message::Close(_)))) | Ok(None) => break,
                Ok(Some(Err(e))) => {
                    let _ = in_tx.send(Err(e.into())).await;
                    break;
                }
                Ok(Some(Ok(_))) => {}
            }
        }
    });

    Ok(ConnectedChannel {
        transport_kind: "ws",
        endpoint: ws_url,
        out_tx,
        in_rx,
        tasks: vec![writer, reader],
    })
}

async fn connect_tcp_channel(
    addr: &str,
    device_uuid: &str,
    device_credential: &str,
) -> Result<ConnectedChannel> {
    let stream = tokio::time::timeout(Duration::from_secs(5), TcpStream::connect(addr))
        .await
        .map_err(|_| anyhow!("tcp connect timeout"))??;
    let _ = stream.set_nodelay(true);
    let (mut reader, mut writer) = stream.into_split();
    perform_stream_auth(&mut reader, &mut writer, device_uuid, device_credential).await?;
    Ok(spawn_wire_channel("tcp", addr.to_string(), reader, writer))
}

fn kcp_channel_config() -> KcpConfig {
    KcpConfig {
        mtu: 1400,
        nodelay: KcpNoDelayConfig {
            nodelay: true,
            interval: 10,
            resend: 2,
            nc: true,
        },
        wnd_size: (128, 128),
        flush_write: true,
        flush_acks_input: true,
        stream: true,
        ..Default::default()
    }
}

async fn resolve_socket_addr(addr: &str) -> Result<SocketAddr> {
    let mut addrs = tokio::net::lookup_host(addr)
        .await
        .with_context(|| format!("resolve {addr}"))?;
    let mut fallback_v6 = None;
    for sa in addrs.by_ref() {
        if sa.is_ipv4() {
            return Ok(sa);
        }
        if fallback_v6.is_none() {
            fallback_v6 = Some(sa);
        }
    }
    fallback_v6.ok_or_else(|| anyhow!("no socket address resolved for {addr}"))
}

async fn connect_kcp_channel(
    addr: &str,
    device_uuid: &str,
    device_credential: &str,
) -> Result<ConnectedChannel> {
    let socket_addr = tokio::time::timeout(Duration::from_secs(5), resolve_socket_addr(addr))
        .await
        .map_err(|_| anyhow!("dns resolve timeout"))??;
    let cfg = kcp_channel_config();
    let stream = tokio::time::timeout(Duration::from_secs(6), KcpStream::connect(&cfg, socket_addr))
        .await
        .map_err(|_| anyhow!("kcp/udp connect timeout"))??;
    let (mut reader, mut writer) = tokio::io::split(stream);
    perform_stream_auth(&mut reader, &mut writer, device_uuid, device_credential).await?;
    Ok(spawn_wire_channel(
        "kcp",
        format!("kcp://{addr}"),
        reader,
        writer,
    ))
}

pub async fn write_wire_frame<W: AsyncWrite + Unpin>(
    w: &mut W,
    kind: u8,
    payload: &[u8],
) -> Result<()> {
    if payload.len() > MAX_WIRE_PAYLOAD {
        bail!("wire frame payload too large: {}", payload.len());
    }
    let mut hdr = [0u8; 5];
    hdr[0] = kind;
    hdr[1..5].copy_from_slice(&(payload.len() as u32).to_be_bytes());
    w.write_all(&hdr).await?;
    if !payload.is_empty() {
        w.write_all(payload).await?;
    }
    w.flush().await?;
    Ok(())
}

pub async fn read_wire_frame<R: AsyncRead + Unpin>(r: &mut R) -> Result<(u8, Vec<u8>)> {
    let mut hdr = [0u8; 5];
    r.read_exact(&mut hdr).await?;
    let kind = hdr[0];
    let len = u32::from_be_bytes([hdr[1], hdr[2], hdr[3], hdr[4]]) as usize;
    if len > MAX_WIRE_PAYLOAD {
        bail!("wire frame payload too large: {len}");
    }
    let mut payload = vec![0u8; len];
    if len > 0 {
        r.read_exact(&mut payload).await?;
    }
    Ok((kind, payload))
}

async fn perform_stream_auth<R: AsyncRead + Unpin, W: AsyncWrite + Unpin>(
    reader: &mut R,
    writer: &mut W,
    device_uuid: &str,
    device_credential: &str,
) -> Result<()> {
    let auth_frame = AgentFrame {
        frame_type: "auth".into(),
        payload: Some(json!({
            "deviceUuid": device_uuid,
            "deviceCredential": device_credential,
        })),
        ..Default::default()
    };
    let raw = serde_json::to_vec(&auth_frame)?;
    tokio::time::timeout(
        Duration::from_secs(6),
        write_wire_frame(writer, WIRE_KIND_JSON, &raw),
    )
    .await
    .map_err(|_| anyhow!("stream auth write timeout"))??;

    let (kind, payload) = tokio::time::timeout(Duration::from_secs(6), read_wire_frame(reader))
        .await
        .map_err(|_| anyhow!("stream auth response timeout"))??;
    if kind != WIRE_KIND_JSON {
        bail!("unexpected stream auth response kind {kind}");
    }
    let resp: AgentFrame = serde_json::from_slice(&payload)?;
    if resp.frame_type != "auth_res" {
        bail!("expected auth_res, got {}", resp.frame_type);
    }
    if let Some(err) = resp.error.filter(|e| !e.trim().is_empty()) {
        bail!("{err}");
    }
    Ok(())
}

fn spawn_wire_channel<R, W>(
    transport_kind: &'static str,
    endpoint: String,
    mut reader: R,
    mut writer: W,
) -> ConnectedChannel
where
    R: AsyncRead + Unpin + Send + 'static,
    W: AsyncWrite + Unpin + Send + 'static,
{
    let (out_tx, mut out_rx) = mpsc::channel::<AgentFrame>(128);
    let (in_tx, in_rx) = mpsc::channel::<Result<AgentFrame>>(128);

    let write_task = tokio::spawn(async move {
        while let Some(frame) = out_rx.recv().await {
            let Ok(raw) = serde_json::to_vec(&frame) else {
                continue;
            };
            if write_wire_frame(&mut writer, WIRE_KIND_JSON, &raw)
                .await
                .is_err()
            {
                break;
            }
        }
        let _ = write_wire_frame(&mut writer, WIRE_KIND_CLOSE, &[]).await;
    });

    let out_tx_pong = out_tx.clone();
    let read_task = tokio::spawn(async move {
        loop {
            match tokio::time::timeout(Duration::from_secs(90), read_wire_frame(&mut reader)).await
            {
                Err(_) => {
                    let _ = in_tx
                        .send(Err(anyhow!("{transport_kind} read timed out (90s)")))
                        .await;
                    break;
                }
                Ok(Err(e)) => {
                    let _ = in_tx.send(Err(e)).await;
                    break;
                }
                Ok(Ok((WIRE_KIND_JSON, payload))) => {
                    if let Ok(frame) = serde_json::from_slice::<AgentFrame>(&payload) {
                        if in_tx.send(Ok(frame)).await.is_err() {
                            break;
                        }
                    }
                }
                Ok(Ok((WIRE_KIND_PING, _))) => {
                    let _ = out_tx_pong
                        .send(AgentFrame {
                            frame_type: "pong".into(),
                            ..Default::default()
                        })
                        .await;
                }
                Ok(Ok((WIRE_KIND_PONG, _))) => {
                    let _ = in_tx
                        .send(Ok(AgentFrame {
                            frame_type: "pong".into(),
                            ..Default::default()
                        }))
                        .await;
                }
                Ok(Ok((WIRE_KIND_CLOSE, _))) => break,
                Ok(Ok(_)) => {}
            }
        }
    });

    ConnectedChannel {
        transport_kind,
        endpoint,
        out_tx,
        in_rx,
        tasks: vec![write_task, read_task],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn derives_tcp_and_kcp_fallback_addrs_from_server_url() {
        assert_eq!(
            derive_stream_fallback_addrs("https://mt.niceaigc.cn:18443"),
            (
                Some("mt.niceaigc.cn:8099".into()),
                Some("mt.niceaigc.cn:8098".into())
            )
        );
        assert_eq!(
            derive_stream_fallback_addrs("kcp://10.0.0.2:8098"),
            (None, Some("10.0.0.2:8098".into()))
        );
        assert_eq!(
            derive_stream_fallback_addrs("tcp://10.0.0.2:8099"),
            (
                Some("10.0.0.2:8099".into()),
                Some("10.0.0.2:8098".into())
            )
        );
    }

    #[tokio::test]
    async fn wire_frame_roundtrip() {
        let (mut a, mut b) = tokio::io::duplex(4096);
        let msg = br#"{"type":"ping"}"#;
        write_wire_frame(&mut a, WIRE_KIND_JSON, msg).await.unwrap();
        let (kind, got) = read_wire_frame(&mut b).await.unwrap();
        assert_eq!(kind, WIRE_KIND_JSON);
        assert_eq!(got, msg);
    }

    #[tokio::test]
    #[ignore = "requires live KCP endpoint in AURORAOPS_KCP_PROBE_URL"]
    async fn live_kcp_endpoint_auth_roundtrip() {
        let url = std::env::var("AURORAOPS_KCP_PROBE_URL")
            .unwrap_or_else(|_| "kcp://127.0.0.1:8098".to_string());
        let res = connect_channel_with_fallback(&url, "", "probe-rust", "probe-rust").await;
        match res {
            Ok(_) => panic!("expected invalid device credentials, got Ok"),
            Err(err) => {
                let msg = format!("{err:#}");
                println!("RUST_KCP_LIVE_RESULT({url}): {msg}");
                assert!(
                    msg.contains("invalid device credentials"),
                    "unexpected error from live KCP server: {msg}"
                );
            }
        }
    }
}
