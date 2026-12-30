//! Dual-transport Airhand tunnel for `client-rs`:
//! 1. **Primary**: Independent QUIC UDP 4433 (`quinn`, ALPN `auroraops-airhand-v1`)
//!    with per-frame unidirectional video streams + control uni stream + Ack datagrams.
//! 2. **Automatic fallback**: WSS `/api/v1/client/airhand-tunnel` if UDP 4433 is blocked.

use std::collections::HashMap;
use std::net::{SocketAddr, ToSocketAddrs};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{anyhow, Context, Result};
use futures_util::{SinkExt, StreamExt};
use quinn::crypto::rustls::QuicClientConfig;
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message;

use crate::airhand::proto::{
    decode_ws_mux_frame, encode_quic_session_header, encode_ws_mux_frame, AIRHAND_ALPN,
    DATAGRAM_AUDIO, DATAGRAM_CONTROL, LANE_CONTROL, LANE_VIDEO_START, MEDIA_KIND_AUDIO, QUIC_HEADER_LEN, WS_FRAME_CLOSE,
    WS_FRAME_CONTROL_TEXT, WS_FRAME_DATAGRAM_CTRL, WS_FRAME_DATAGRAM_AUD, WS_FRAME_MEDIA_BINARY, WS_FRAME_OPEN,
};
use crate::state::StateStore;

#[derive(Debug)]
struct SkipServerVerification;

impl rustls::client::danger::ServerCertVerifier for SkipServerVerification {
    fn verify_server_cert(
        &self,
        _end_entity: &rustls::pki_types::CertificateDer<'_>,
        _intermediates: &[rustls::pki_types::CertificateDer<'_>],
        _server_name: &rustls::pki_types::ServerName<'_>,
        _ocsp_response: &[u8],
        _now: rustls::pki_types::UnixTime,
    ) -> std::result::Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        Ok(rustls::client::danger::ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        _message: &[u8],
        _cert: &rustls::pki_types::CertificateDer<'_>,
        _dss: &rustls::DigitallySignedStruct,
    ) -> std::result::Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        Ok(rustls::client::danger::HandshakeSignatureValid::assertion())
    }

    fn verify_tls13_signature(
        &self,
        _message: &[u8],
        _cert: &rustls::pki_types::CertificateDer<'_>,
        _dss: &rustls::DigitallySignedStruct,
    ) -> std::result::Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        Ok(rustls::client::danger::HandshakeSignatureValid::assertion())
    }

    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        rustls::crypto::ring::default_provider()
            .signature_verification_algorithms
            .supported_schemes()
    }
}

fn build_quic_client_config() -> Result<quinn::ClientConfig> {
    let mut tls = rustls::ClientConfig::builder_with_provider(Arc::new(
        rustls::crypto::ring::default_provider(),
    ))
    .with_protocol_versions(&[&rustls::version::TLS13])?
    .dangerous()
    .with_custom_certificate_verifier(Arc::new(SkipServerVerification))
    .with_no_client_auth();
    tls.alpn_protocols = vec![AIRHAND_ALPN.to_vec()];

    let mut transport = quinn::TransportConfig::default();
    transport.keep_alive_interval(Some(Duration::from_secs(15)));
    transport.max_idle_timeout(Some(Duration::from_secs(60).try_into()?));

    let mut cfg = quinn::ClientConfig::new(Arc::new(QuicClientConfig::try_from(tls)?));
    cfg.transport_config(Arc::new(transport));
    Ok(cfg)
}

fn resolve_quic_target(server_url: &str) -> Result<(SocketAddr, String)> {
    let parsed = url::Url::parse(server_url.trim())
        .or_else(|_| url::Url::parse(&format!("https://{}", server_url.trim())))?;
    let host = parsed
        .host_str()
        .ok_or_else(|| anyhow!("missing host in server_url"))?
        .to_string();
    let port: u16 = std::env::var("AURORAOPS_AIRHAND_QUIC_PORT")
        .ok()
        .and_then(|v| v.trim().parse().ok())
        .unwrap_or(4433);
    let addr = (host.as_str(), port)
        .to_socket_addrs()?
        .next()
        .ok_or_else(|| anyhow!("failed to resolve QUIC host {host}:{port}"))?;
    Ok((addr, host))
}

fn build_airhand_ws_url(server_url: &str) -> Result<String> {
    let trimmed = server_url.trim().trim_end_matches('/');
    let ws = if let Some(rest) = trimmed.strip_prefix("https://") {
        format!("wss://{rest}/api/v1/client/airhand-tunnel")
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("ws://{rest}/api/v1/client/airhand-tunnel")
    } else if trimmed.starts_with("wss://") || trimmed.starts_with("ws://") {
        format!("{trimmed}/api/v1/client/airhand-tunnel")
    } else {
        format!("ws://{trimmed}/api/v1/client/airhand-tunnel")
    };
    Ok(ws)
}

async fn write_len_prefixed<W: AsyncWriteExt + Unpin>(w: &mut W, payload: &[u8]) -> Result<()> {
    let len = (payload.len() as u32).to_le_bytes();
    w.write_all(&len).await?;
    if !payload.is_empty() {
        w.write_all(payload).await?;
    }
    Ok(())
}

async fn read_len_prefixed<R: AsyncReadExt + Unpin>(r: &mut R, max_len: usize) -> Result<Vec<u8>> {
    let mut hdr = [0u8; 4];
    r.read_exact(&mut hdr).await?;
    let len = u32::from_le_bytes(hdr) as usize;
    if len > max_len {
        return Err(anyhow!("frame too large: {len}"));
    }
    let mut buf = vec![0u8; len];
    if len > 0 {
        r.read_exact(&mut buf).await?;
    }
    Ok(buf)
}

pub async fn run(store: Arc<StateStore>, local_airhand_addr: SocketAddr) {
    let mut backoff_secs = 2u64;
    loop {
        let st = store.snapshot();
        if !st.enrolled
            || st.server_url.trim().is_empty()
            || st.device_credential.trim().is_empty()
        {
            tokio::time::sleep(Duration::from_secs(3)).await;
            backoff_secs = 2;
            continue;
        }
        let started = std::time::Instant::now();

        // 1. Prefer independent QUIC UDP 4433
        match connect_quic_once(
            &st.server_url,
            &st.device_uuid,
            &st.device_credential,
            local_airhand_addr,
        )
        .await
        {
            Ok(()) => {
                backoff_secs = 2;
            }
            Err(quic_err) => {
                eprintln!(
                    "auroraops-client-rs airhand QUIC UDP 4433 unavailable ({quic_err}); trying WS fallback"
                );
                // 2. Fallback to WSS /api/v1/client/airhand-tunnel if UDP 4433 is blocked
                if let Err(ws_err) = connect_ws_fallback_once(
                    &st.server_url,
                    &st.ca_cert_path,
                    &st.device_uuid,
                    &st.device_credential,
                    local_airhand_addr,
                )
                .await
                {
                    eprintln!("auroraops-client-rs airhand WS fallback disconnected: {ws_err}");
                }
                if started.elapsed() > Duration::from_secs(20) {
                    backoff_secs = 2;
                } else {
                    backoff_secs = (backoff_secs * 2).min(30);
                }
            }
        }
        tokio::time::sleep(Duration::from_secs(backoff_secs)).await;
    }
}

async fn connect_quic_once(
    server_url: &str,
    device_uuid: &str,
    device_credential: &str,
    local_airhand_addr: SocketAddr,
) -> Result<()> {
    let (target_addr, server_name) = resolve_quic_target(server_url)?;
    let bind_addr: SocketAddr = if target_addr.is_ipv6() {
        "[::]:0".parse()?
    } else {
        "0.0.0.0:0".parse()?
    };
    let mut endpoint = quinn::Endpoint::client(bind_addr)?;
    endpoint.set_default_client_config(build_quic_client_config()?);

    let conn = tokio::time::timeout(
        Duration::from_secs(5),
        endpoint.connect(target_addr, &server_name)?,
    )
    .await
    .context("QUIC UDP 4433 connect timeout")??;

    // Open signaling bidirectional stream & authenticate
    let (mut sig_tx, mut sig_rx) = conn.open_bi().await?;
    let auth_payload = json!({
        "type": "auth",
        "deviceUuid": device_uuid,
        "credential": device_credential,
        "codecs": ["h264"],
        "audio": super::audio::supported(),
        "version": env!("CARGO_PKG_VERSION"),
    })
    .to_string();
    write_len_prefixed(&mut sig_tx, auth_payload.as_bytes()).await?;
    let ack_raw = tokio::time::timeout(
        Duration::from_secs(5),
        read_len_prefixed(&mut sig_rx, 64 * 1024),
    )
    .await
    .context("QUIC auth ack timeout")??;
    let ack_val: serde_json::Value = serde_json::from_slice(&ack_raw)?;
    if ack_val.get("type").and_then(|v| v.as_str()) != Some("auth_ok") {
        return Err(anyhow!("QUIC auth rejected: {}", String::from_utf8_lossy(&ack_raw)));
    }
    eprintln!(
        "auroraops-client-rs Airhand QUIC connected to {target_addr} (local={local_airhand_addr})"
    );

    let sessions: Arc<tokio::sync::Mutex<HashMap<u64, mpsc::Sender<Message>>>> =
        Arc::new(tokio::sync::Mutex::new(HashMap::new()));

    // Task A: Accept incoming server->host control uni streams
    let conn_uni = conn.clone();
    let sessions_uni = Arc::clone(&sessions);
    let uni_task = tokio::spawn(async move {
        while let Ok(mut recv) = conn_uni.accept_uni().await {
            let sessions_map = Arc::clone(&sessions_uni);
            tokio::spawn(async move {
                let mut hdr = [0u8; QUIC_HEADER_LEN];
                if recv.read_exact(&mut hdr).await.is_err() {
                    return;
                }
                let sid = u64::from_le_bytes(hdr[..8].try_into().unwrap());
                let lane = hdr[8];
                if lane != LANE_CONTROL {
                    return;
                }
                while let Ok(payload) = read_len_prefixed(&mut recv, 2 * 1024 * 1024).await {
                    let tx_opt = sessions_map.lock().await.get(&sid).cloned();
                    if let Some(tx) = tx_opt {
                        if let Ok(text) = String::from_utf8(payload) {
                            let _ = tx.send(Message::Text(text.into())).await;
                        }
                    } else {
                        break;
                    }
                }
            });
        }
    });

    // Task B: Receive incoming QUIC datagrams (browser Acks / Pings)
    let conn_dg = conn.clone();
    let sessions_dg = Arc::clone(&sessions);
    let dg_task = tokio::spawn(async move {
        while let Ok(dg) = conn_dg.read_datagram().await {
            if dg.len() <= QUIC_HEADER_LEN {
                continue;
            }
            let sid = u64::from_le_bytes(dg[..8].try_into().unwrap());
            let kind = dg[8];
            if kind == DATAGRAM_CONTROL {
                let tx_opt = sessions_dg.lock().await.get(&sid).cloned();
                if let Some(tx) = tx_opt {
                    let _ = tx.try_send(Message::Binary(dg[QUIC_HEADER_LEN..].to_vec().into()));
                }
            }
        }
    });

    // Signaling loop: handle open/close from server
    loop {
        let raw = match read_len_prefixed(&mut sig_rx, 64 * 1024).await {
            Ok(b) => b,
            Err(_) => break,
        };
        let msg: serde_json::Value = match serde_json::from_slice(&raw) {
            Ok(v) => v,
            Err(_) => continue,
        };
        let mtype = msg.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let sid = msg.get("sessionId").and_then(|v| v.as_u64()).unwrap_or(0);
        if sid == 0 {
            continue;
        }
        match mtype {
            "open" => {
                let (to_local_tx, to_local_rx) = mpsc::channel::<Message>(128);
                sessions.lock().await.insert(sid, to_local_tx);
                let conn_s = conn.clone();
                let sessions_s = Arc::clone(&sessions);
                tokio::spawn(async move {
                    let _ = bridge_quic_session(sid, conn_s, local_airhand_addr, to_local_rx).await;
                    sessions_s.lock().await.remove(&sid);
                });
            }
            "close" => {
                sessions.lock().await.remove(&sid);
            }
            _ => {}
        }
    }

    uni_task.abort();
    dg_task.abort();
    sessions.lock().await.clear();
    conn.close(0u32.into(), b"bye");
    Ok(())
}

// Both transports own the local capture socket for exactly one remote session.
// Dropping only a split sink leaves the reader (and the capture thread) alive.
async fn next_local_message<S>(
    socket: &mut tokio_tungstenite::WebSocketStream<S>,
    commands: &mut mpsc::Receiver<Message>,
) -> Option<Message>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    loop {
        tokio::select! {
            command = commands.recv() => {
                let message = command?;
                socket.send(message).await.ok()?;
            }
            message = socket.next() => return message?.ok(),
        }
    }
}

async fn bridge_quic_session(
    sid: u64,
    conn: quinn::Connection,
    local_airhand_addr: SocketAddr,
    mut from_server_rx: mpsc::Receiver<Message>,
) -> Result<()> {
    let url = format!("ws://{local_airhand_addr}");
    let (mut local_ws, _) = tokio_tungstenite::connect_async(&url).await?;


    // Open persistent host->server control uni stream (lane=0)
    let mut ctrl_uni = conn.open_uni().await?;
    ctrl_uni
        .write_all(&encode_quic_session_header(sid, LANE_CONTROL))
        .await?;

    while let Some(msg) = next_local_message(&mut local_ws, &mut from_server_rx).await {
        match msg {
            Message::Text(txt) => {
                if write_len_prefixed(&mut ctrl_uni, txt.as_bytes()).await.is_err() {
                    break;
                }
            }
            Message::Binary(bin) if bin.first() == Some(&MEDIA_KIND_AUDIO) => {
                let mut datagram = Vec::with_capacity(QUIC_HEADER_LEN + bin.len());
                datagram.extend_from_slice(&encode_quic_session_header(sid, DATAGRAM_AUDIO));
                datagram.extend_from_slice(&bin);
                let _ = conn.send_datagram(datagram.into());
            }
            Message::Binary(bin) => {
                let conn_f = conn.clone();
                tokio::spawn(async move {
                    if let Ok(mut uni) = conn_f.open_uni().await {
                        let stream_idx = if bin.len() >= 13 && bin[0] == 1 {
                            bin[12].min(3)
                        } else {
                            0
                        };
                        let hdr = encode_quic_session_header(sid, LANE_VIDEO_START + stream_idx);
                        if uni.write_all(&hdr).await.is_ok()
                            && write_len_prefixed(&mut uni, &bin).await.is_ok()
                        {
                            let _ = uni.finish();
                        }
                    }
                });
            }
            Message::Close(_) => break,
            _ => {}
        }
    }

    let _ = ctrl_uni.finish();
    Ok(())
}

const WS_PING_INTERVAL: Duration = Duration::from_secs(20);
const WS_READ_TIMEOUT: Duration = Duration::from_secs(60);
const WS_WRITE_TIMEOUT: Duration = Duration::from_secs(15);

async fn connect_ws_fallback_once(
    server_url: &str,
    ca_cert_path: &str,
    device_uuid: &str,
    device_credential: &str,
    local_airhand_addr: SocketAddr,
) -> Result<()> {
    let ws_url = build_airhand_ws_url(server_url)?;
    let mut req = ws_url.into_client_request()?;
    req.headers_mut()
        .insert("X-Device-UUID", HeaderValue::from_str(device_uuid)?);
    req.headers_mut().insert(
        "Authorization",
        HeaderValue::from_str(&format!("Bearer {device_credential}"))?,
    );
    req.headers_mut()
        .insert("X-Airhand-Codecs", HeaderValue::from_static("h264"));
    req.headers_mut().insert(
        "X-Airhand-Audio",
        HeaderValue::from_static(if super::audio::supported() { "true" } else { "false" }),
    );

    let connector = crate::channel::build_ws_connector(ca_cert_path)?;
    let (ws_stream, _) = tokio::time::timeout(
        Duration::from_secs(12),
        tokio_tungstenite::connect_async_tls_with_config(req, None, false, connector),
    )
    .await
    .context("airhand WS fallback connect timeout")??;

    serve_ws_fallback_stream(ws_stream, local_airhand_addr, WS_PING_INTERVAL, WS_READ_TIMEOUT).await
}

async fn serve_ws_fallback_stream<S>(
    ws_stream: tokio_tungstenite::WebSocketStream<S>,
    local_airhand_addr: SocketAddr,
    ping_interval: Duration,
    read_timeout: Duration,
) -> Result<()>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let (mut ws_tx, mut ws_rx) = ws_stream.split();
    let (out_tx, mut out_rx) = mpsc::channel::<Message>(256);

    let mut writer = tokio::spawn(async move {
        while let Some(msg) = out_rx.recv().await {
            match tokio::time::timeout(WS_WRITE_TIMEOUT, ws_tx.send(msg)).await {
                Ok(Ok(())) => {}
                Ok(Err(e)) => return Err(anyhow!("airhand WS write failed: {e}")),
                Err(_) => return Err(anyhow!("airhand WS write timeout")),
            }
        }
        Ok::<(), anyhow::Error>(())
    });

    let mut ping_ticker = tokio::time::interval_at(
        tokio::time::Instant::now() + ping_interval,
        ping_interval,
    );
    ping_ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    let mut last_activity = tokio::time::Instant::now();
    let mut sessions: HashMap<u64, mpsc::Sender<Message>> = HashMap::new();
    let mut exit_result: Result<()> = Ok(());

    loop {
        let deadline = last_activity + read_timeout;
        tokio::select! {
            _ = tokio::time::sleep_until(deadline) => {
                exit_result = Err(anyhow!(
                    "airhand WS fallback read timeout ({}s)",
                    read_timeout.as_secs()
                ));
                break;
            }
            _ = ping_ticker.tick() => {
                if out_tx.try_send(Message::Ping(Vec::new().into())).is_err() {
                    exit_result = Err(anyhow!("airhand WS fallback ping queue stalled"));
                    break;
                }
            }
            writer_res = &mut writer => {
                exit_result = match writer_res {
                    Ok(Err(e)) => Err(e),
                    Ok(Ok(())) => Err(anyhow!("airhand WS fallback writer exited unexpectedly")),
                    Err(e) => Err(anyhow!("airhand WS fallback writer panicked: {e}")),
                };
                break;
            }
            next_msg = ws_rx.next() => {
                let Some(frame_res) = next_msg else {
                    break;
                };
                let msg = match frame_res {
                    Ok(m) => m,
                    Err(e) => {
                        exit_result = Err(anyhow!("airhand WS fallback read error: {e}"));
                        break;
                    }
                };
                last_activity = tokio::time::Instant::now();
                match msg {
                    Message::Binary(bin) => {
                        let Some((ft, sid, payload)) = decode_ws_mux_frame(&bin) else {
                            continue;
                        };
                        match ft {
                            WS_FRAME_OPEN => {
                                let (to_local_tx, mut to_local_rx) = mpsc::channel::<Message>(128);
                                sessions.insert(sid, to_local_tx);
                                let out_s = out_tx.clone();
                                tokio::spawn(async move {
                                    let url = format!("ws://{local_airhand_addr}");
                                    let Ok((mut local_ws, _)) = tokio_tungstenite::connect_async(&url).await
                                    else {
                                        let _ = out_s
                                            .send(Message::Binary(
                                                encode_ws_mux_frame(WS_FRAME_CLOSE, sid, &[]).into(),
                                            ))
                                            .await;
                                        return;
                                    };
                                    while let Some(m) =
                                        next_local_message(&mut local_ws, &mut to_local_rx).await
                                    {
                                        match m {
                                            Message::Text(t) => {
                                                if out_s
                                                    .send(Message::Binary(
                                                        encode_ws_mux_frame(
                                                            WS_FRAME_CONTROL_TEXT,
                                                            sid,
                                                            t.as_bytes(),
                                                        )
                                                        .into(),
                                                    ))
                                                    .await
                                                    .is_err()
                                                {
                                                    break;
                                                }
                                            }
                                            Message::Binary(b) => {
                                                if out_s
                                                    .try_send(Message::Binary(
                                                        encode_ws_mux_frame(
                                                            if b.first() == Some(&MEDIA_KIND_AUDIO) {
                                                                WS_FRAME_DATAGRAM_AUD
                                                            } else {
                                                                WS_FRAME_MEDIA_BINARY
                                                            },
                                                            sid,
                                                            &b,
                                                        )
                                                        .into(),
                                                    ))
                                                    .is_err()
                                                {
                                                    // Drop frame under backpressure
                                                }
                                            }
                                            Message::Close(_) => break,
                                            _ => {}
                                        }
                                    }
                                    let _ = out_s
                                        .send(Message::Binary(
                                            encode_ws_mux_frame(WS_FRAME_CLOSE, sid, &[]).into(),
                                        ))
                                        .await;
                                });
                            }
                            WS_FRAME_CONTROL_TEXT => {
                                if let Some(tx) = sessions.get(&sid) {
                                    if let Ok(text) = String::from_utf8(payload.to_vec()) {
                                        let _ = tx.try_send(Message::Text(text.into()));
                                    }
                                }
                            }
                            WS_FRAME_DATAGRAM_CTRL => {
                                if let Some(tx) = sessions.get(&sid) {
                                    let _ = tx.try_send(Message::Binary(payload.to_vec().into()));
                                }
                            }
                            WS_FRAME_CLOSE => {
                                sessions.remove(&sid);
                            }
                            _ => {}
                        }
                    }
                    Message::Ping(p) => {
                        let _ = out_tx.try_send(Message::Pong(p));
                    }
                    Message::Pong(_) => {}
                    Message::Close(_) => break,
                    _ => {}
                }
            }
        }
    }

    sessions.clear();
    drop(out_tx);
    writer.abort();
    let _ = writer.await;
    exit_result
}

#[cfg(test)]
mod session_tests {
    use super::*;
    use tokio_tungstenite::{tungstenite::protocol::Role, WebSocketStream};

    #[tokio::test]
    async fn closing_session_releases_idle_capture_socket() {
        let (a, b) = tokio::io::duplex(1024);
        let mut bridge = WebSocketStream::from_raw_socket(a, Role::Client, None).await;
        let mut capture = WebSocketStream::from_raw_socket(b, Role::Server, None).await;
        let (tx, mut rx) = mpsc::channel(1);
        let task = tokio::spawn(async move {
            while next_local_message(&mut bridge, &mut rx).await.is_some() {}
        });
        tokio::time::timeout(Duration::from_secs(2), async {
            tx.send(Message::Text("hello".into())).await.unwrap();
            assert_eq!(capture.next().await.unwrap().unwrap().to_text().unwrap(), "hello");
            drop(tx);
            task.await.unwrap();
            assert!(!matches!(capture.next().await, Some(Ok(_))));
        })
        .await
        .expect("an idle local capture socket must not outlive the session");
    }

    #[tokio::test]
    async fn ws_fallback_sends_keepalive_ping_and_times_out_silent_socket() {
        let (a, b) = tokio::io::duplex(4096);
        let client_ws = WebSocketStream::from_raw_socket(a, Role::Client, None).await;
        let mut server_ws = WebSocketStream::from_raw_socket(b, Role::Server, None).await;
        let dummy_addr: SocketAddr = "127.0.0.1:0".parse().unwrap();

        let client_task = tokio::spawn(serve_ws_fallback_stream(
            client_ws,
            dummy_addr,
            Duration::from_millis(40),
            Duration::from_millis(140),
        ));

        // Peer receives client keepalive Ping but deliberately stays silent (half-open simulation)
        let first = tokio::time::timeout(Duration::from_secs(1), server_ws.next())
            .await
            .expect("client must emit keepalive ping")
            .expect("stream open")
            .expect("valid ws frame");
        assert!(matches!(first, Message::Ping(_)), "expected Ping frame, got {first:?}");

        let res = tokio::time::timeout(Duration::from_secs(1), client_task)
            .await
            .expect("silent socket must time out promptly instead of hanging")
            .expect("task join ok");
        assert!(res.is_err(), "expected read timeout error on silent socket");
    }

    #[tokio::test]
    async fn ws_fallback_stays_alive_when_peer_responds_with_pong() {
        let (a, b) = tokio::io::duplex(4096);
        let client_ws = WebSocketStream::from_raw_socket(a, Role::Client, None).await;
        let mut server_ws = WebSocketStream::from_raw_socket(b, Role::Server, None).await;
        let dummy_addr: SocketAddr = "127.0.0.1:0".parse().unwrap();

        let client_task = tokio::spawn(serve_ws_fallback_stream(
            client_ws,
            dummy_addr,
            Duration::from_millis(35),
            Duration::from_millis(120),
        ));

        // Respond to 4 consecutive keepalive pings (> read_timeout total elapsed) then close cleanly
        for _ in 0..4 {
            let msg = tokio::time::timeout(Duration::from_secs(1), server_ws.next())
                .await
                .expect("expected ping")
                .expect("stream open")
                .expect("valid frame");
            match msg {
                Message::Ping(p) => server_ws.send(Message::Pong(p)).await.unwrap(),
                other => panic!("unexpected frame: {other:?}"),
            }
        }
        server_ws.send(Message::Close(None)).await.unwrap();

        let res = tokio::time::timeout(Duration::from_secs(1), client_task)
            .await
            .expect("client should exit cleanly after Close")
            .expect("task join ok");
        assert!(res.is_ok(), "expected clean Ok(()) after Close, got {res:?}");
    }
}
