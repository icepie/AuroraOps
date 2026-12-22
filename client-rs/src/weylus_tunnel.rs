//! Binary multiplexed WebSocket tunnel connecting AuroraOps server's
//! `/api/v1/client/gpu-desktop-tunnel` to the local embedded RDev/Weylus
//! desktop service (`ws://127.0.0.1:<port>/ws`).
//!
//! Wire frame layout: `[1-byte type][8-byte big-endian streamID][payload]`.
//! - `1`: OPEN   (server -> device)
//! - `2`: TEXT   (bidirectional Weylus JSON text message)
//! - `3`: BINARY (bidirectional Weylus fMP4 H.264 binary chunk)
//! - `4`: CLOSE  (bidirectional)

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;
use futures_util::{SinkExt, StreamExt};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message;

use crate::state::StateStore;

pub const FRAME_OPEN: u8 = 1;
pub const FRAME_TEXT: u8 = 2;
pub const FRAME_BINARY: u8 = 3;
pub const FRAME_CLOSE: u8 = 4;

pub fn encode_frame(frame_type: u8, stream_id: u64, payload: &[u8]) -> Vec<u8> {
    let mut buf = Vec::with_capacity(9 + payload.len());
    buf.push(frame_type);
    buf.extend_from_slice(&stream_id.to_be_bytes());
    buf.extend_from_slice(payload);
    buf
}

pub fn decode_frame(data: &[u8]) -> Option<(u8, u64, &[u8])> {
    if data.len() < 9 {
        return None;
    }
    let frame_type = data[0];
    let stream_id = u64::from_be_bytes([
        data[1], data[2], data[3], data[4], data[5], data[6], data[7], data[8],
    ]);
    Some((frame_type, stream_id, &data[9..]))
}

pub fn build_tunnel_ws_url(server_url: &str) -> Result<String> {
    let trimmed = server_url.trim().trim_end_matches('/');
    let ws = if let Some(rest) = trimmed.strip_prefix("https://") {
        format!("wss://{rest}/api/v1/client/gpu-desktop-tunnel")
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("ws://{rest}/api/v1/client/gpu-desktop-tunnel")
    } else if trimmed.starts_with("wss://") || trimmed.starts_with("ws://") {
        format!("{trimmed}/api/v1/client/gpu-desktop-tunnel")
    } else {
        format!("ws://{trimmed}/api/v1/client/gpu-desktop-tunnel")
    };
    Ok(ws)
}

pub async fn run(store: Arc<StateStore>, local_weylus_addr: SocketAddr) {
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
        match connect_once(
            &st.server_url,
            &st.ca_cert_path,
            &st.device_uuid,
            &st.device_credential,
            local_weylus_addr,
        )
        .await
        {
            Ok(()) => {
                backoff_secs = 2;
            }
            Err(e) => {
                eprintln!("auroraops-client-rs weylus tunnel disconnected: {e}");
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

async fn connect_once(
    server_url: &str,
    ca_cert_path: &str,
    device_uuid: &str,
    device_credential: &str,
    local_weylus_addr: SocketAddr,
) -> Result<()> {
    let ws_url = build_tunnel_ws_url(server_url)?;
    let mut req = ws_url.into_client_request()?;
    req.headers_mut()
        .insert("X-Device-UUID", HeaderValue::from_str(device_uuid)?);
    req.headers_mut().insert(
        "Authorization",
        HeaderValue::from_str(&format!("Bearer {device_credential}"))?,
    );

    let connector = crate::channel::build_ws_connector(ca_cert_path)?;
    let (ws_stream, _) = tokio::time::timeout(
        Duration::from_secs(12),
        tokio_tungstenite::connect_async_tls_with_config(req, None, false, connector),
    )
    .await
    .map_err(|_| anyhow::anyhow!("weylus tunnel connect timed out"))??;

    eprintln!(
        "auroraops-client-rs weylus GPU tunnel connected url={} local={}",
        server_url, local_weylus_addr
    );

    let (mut write, mut read) = ws_stream.split();
    let (out_tx, mut out_rx) = mpsc::channel::<Vec<u8>>(256);

    let writer = tokio::spawn(async move {
        let mut ping_tick = tokio::time::interval(Duration::from_secs(25));
        ping_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        ping_tick.tick().await;
        loop {
            tokio::select! {
                maybe = out_rx.recv() => {
                    let Some(pkt) = maybe else { break; };
                    if write.send(Message::Binary(pkt.into())).await.is_err() {
                        break;
                    }
                }
                _ = ping_tick.tick() => {
                    if write.send(Message::Ping(b"gpu".to_vec().into())).await.is_err() {
                        break;
                    }
                }
            }
        }
    });

    // Active local Weylus /ws streams keyed by stream_id.
    let mut streams: HashMap<u64, mpsc::Sender<Message>> = HashMap::new();

    let result: Result<()> = loop {
        let next_item = match tokio::time::timeout(Duration::from_secs(90), read.next()).await {
            Ok(item) => item,
            Err(_) => break Err(anyhow::anyhow!("weylus tunnel read timed out (90s)")),
        };
        match next_item {
            Some(Ok(Message::Binary(data))) => {
                let Some((frame_type, stream_id, payload)) = decode_frame(&data) else {
                    continue;
                };
                match frame_type {
                    FRAME_OPEN => {
                        let (in_tx, in_rx) = mpsc::channel::<Message>(128);
                        streams.insert(stream_id, in_tx);
                        let out_clone = out_tx.clone();
                        tokio::spawn(async move {
                            pump_local_weylus_session(
                                stream_id,
                                local_weylus_addr,
                                in_rx,
                                out_clone,
                            )
                            .await;
                        });
                    }
                    FRAME_TEXT => {
                        if let Some(tx) = streams.get(&stream_id) {
                            if let Ok(text) = std::str::from_utf8(payload) {
                                let msg = Message::Text(text.to_string().into());
                                if let Err(tokio::sync::mpsc::error::TrySendError::Full(m)) =
                                    tx.try_send(msg)
                                {
                                    let tx_clone = tx.clone();
                                    tokio::spawn(async move {
                                        let _ = tokio::time::timeout(
                                            Duration::from_millis(500),
                                            tx_clone.send(m),
                                        )
                                        .await;
                                    });
                                }
                            }
                        }
                    }
                    FRAME_BINARY => {
                        if let Some(tx) = streams.get(&stream_id) {
                            let _ = tx.try_send(Message::Binary(payload.to_vec().into()));
                        }
                    }
                    FRAME_CLOSE => {
                        streams.remove(&stream_id);
                    }
                    _ => {}
                }
            }
            Some(Ok(Message::Ping(_))) | Some(Ok(Message::Pong(_))) => {}
            Some(Ok(Message::Close(_))) | None => break Ok(()),
            Some(Err(e)) => break Err(e.into()),
            _ => {}
        }
    };

    streams.clear();
    writer.abort();
    result
}

#[allow(dead_code)]
async fn pump_local_weylus_session(
    stream_id: u64,
    local_addr: SocketAddr,
    mut from_browser: mpsc::Receiver<Message>,
    to_tunnel: mpsc::Sender<Vec<u8>>,
) {
    let local_url = format!("ws://{local_addr}/ws");
    let ws = match tokio::time::timeout(
        Duration::from_secs(5),
        tokio_tungstenite::connect_async(&local_url),
    )
    .await
    {
        Ok(Ok((ws, _))) => ws,
        Ok(Err(e)) => {
            eprintln!("auroraops-client-rs local weylus connect failed ({local_url}): {e}");
            let _ = to_tunnel.send(encode_frame(FRAME_CLOSE, stream_id, &[])).await;
            return;
        }
        Err(_) => {
            eprintln!("auroraops-client-rs local weylus connect timed out ({local_url})");
            let _ = to_tunnel.send(encode_frame(FRAME_CLOSE, stream_id, &[])).await;
            return;
        }
    };

    let (mut local_write, mut local_read) = ws.split();

    let to_local = tokio::spawn(async move {
        while let Some(msg) = from_browser.recv().await {
            if local_write.send(msg).await.is_err() {
                break;
            }
        }
        let _ = local_write.close().await;
    });

    while let Some(item) = local_read.next().await {
        match item {
            Ok(Message::Text(txt)) => {
                if to_tunnel
                    .send(encode_frame(FRAME_TEXT, stream_id, txt.as_bytes()))
                    .await
                    .is_err()
                {
                    break;
                }
            }
            Ok(Message::Binary(bin)) => {
                // Use try_send for binary video chunks if queue is near full to bound latency,
                // falling back to blocking send when not saturated.
                let pkt = encode_frame(FRAME_BINARY, stream_id, &bin);
                if to_tunnel.send(pkt).await.is_err() {
                    break;
                }
            }
            Ok(Message::Close(_)) | Err(_) => break,
            _ => {}
        }
    }

    to_local.abort();
    let _ = to_tunnel.send(encode_frame(FRAME_CLOSE, stream_id, &[])).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_roundtrip_and_url_building() {
        let pkt = encode_frame(FRAME_TEXT, 42, b"\"GetCapturableList\"");
        let (ft, sid, body) = decode_frame(&pkt).expect("decode");
        assert_eq!(ft, FRAME_TEXT);
        assert_eq!(sid, 42);
        assert_eq!(body, b"\"GetCapturableList\"");
        assert!(decode_frame(&[1, 2, 3]).is_none());

        assert_eq!(
            build_tunnel_ws_url("https://mt.niceaigc.cn:18443/").unwrap(),
            "wss://mt.niceaigc.cn:18443/api/v1/client/gpu-desktop-tunnel"
        );
        assert_eq!(
            build_tunnel_ws_url("http://192.168.200.197:8000").unwrap(),
            "ws://192.168.200.197:8000/api/v1/client/gpu-desktop-tunnel"
        );
    }
}
