use std::collections::HashMap;
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4};
use std::time::{Duration, Instant};

use anyhow::Result;
use serde::{Deserialize, Serialize};
use tokio::net::UdpSocket;

use crate::service::NearbyServer;

pub const PROTOCOL_MAGIC: &str = "auroraops-discover-v1";
pub const DEFAULT_SERVER_PORT: u16 = 18097;
pub const DEFAULT_CLIENT_PORT: u16 = 18098;
pub const DEFAULT_PROBE_TIMEOUT: Duration = Duration::from_millis(1200);

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WirePacket {
    pub magic: String,
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nonce: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scheme: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub http_port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_uuid: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hostname: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub os_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arch: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub local_ips: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mac_addresses: Vec<String>,
    #[serde(default)]
    pub enrolled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_mac: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timestamp: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hmac: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub net_config: Option<crate::network::NetworkApplyRequest>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ok: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

pub async fn discover_servers(server_port: u16, timeout: Duration) -> Result<Vec<NearbyServer>> {
    let sock = UdpSocket::bind(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 0)).await?;
    sock.set_broadcast(true)?;

    let nonce = uuid::Uuid::new_v4().simple().to_string();
    let probe = WirePacket {
        magic: PROTOCOL_MAGIC.into(),
        kind: "discover_server".into(),
        nonce: Some(nonce.clone()),
        ..Default::default()
    };
    let raw = serde_json::to_vec(&probe)?;

    let targets = [
        SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::BROADCAST, server_port)),
        SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::LOCALHOST, server_port)),
    ];
    for dst in targets {
        let _ = sock.send_to(&raw, dst).await;
    }

    let deadline = Instant::now() + timeout;
    let mut found: HashMap<String, NearbyServer> = HashMap::new();
    let mut buf = [0u8; 4096];

    loop {
        let rem = deadline.saturating_duration_since(Instant::now());
        if rem.is_zero() {
            break;
        }
        match tokio::time::timeout(rem, sock.recv_from(&mut buf)).await {
            Ok(Ok((n, src))) => {
                let Ok(pkt) = serde_json::from_slice::<WirePacket>(&buf[..n]) else {
                    continue;
                };
                if pkt.magic != PROTOCOL_MAGIC || pkt.kind != "server_announce" {
                    continue;
                }
                if let Some(ref pn) = pkt.nonce {
                    if !pn.is_empty() && pn != &nonce {
                        continue;
                    }
                }
                let scheme = pkt.scheme.unwrap_or_else(|| "http".into());
                let port = pkt.http_port.unwrap_or(8000);
                let host = src.ip().to_string();
                let url = format!("{scheme}://{host}:{port}");
                let id = pkt
                    .server_id
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| url.clone());
                let name = pkt
                    .server_name
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "AuroraOps".into());
                found.entry(id.clone()).or_insert(NearbyServer {
                    id,
                    name,
                    server_url: url,
                    org_name: "局域网发现".into(),
                    verified: true,
                });
            }
            _ => break,
        }
    }

    let mut list: Vec<NearbyServer> = found.into_values().collect();
    list.sort_by(|a, b| a.server_url.cmp(&b.server_url));
    Ok(list)
}

#[derive(Debug, Clone)]
pub struct ClientMeta {
    pub device_uuid: String,
    pub device_name: String,
    pub enrolled: bool,
    pub server_url: String,
    pub client_version: String,
    pub credential_hash: String,
}

pub async fn serve_client_responder<F>(client_port: u16, get_meta: F)
where
    F: Fn() -> ClientMeta + Send + Sync + 'static,
{
    let Ok(sock) = UdpSocket::bind(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, client_port)).await
    else {
        return;
    };
    let mut buf = [0u8; 4096];
    loop {
        let Ok((n, src)) = sock.recv_from(&mut buf).await else {
            continue;
        };
        let Ok(req) = serde_json::from_slice::<WirePacket>(&buf[..n]) else {
            continue;
        };
        if req.magic != PROTOCOL_MAGIC {
            continue;
        }
        let meta = get_meta();
        if req.kind == "discover_client" {
            let hostname = sysinfo::System::host_name().unwrap_or_default();
            let reply = WirePacket {
                magic: PROTOCOL_MAGIC.into(),
                kind: "client_announce".into(),
                nonce: req.nonce,
                device_uuid: Some(meta.device_uuid),
                device_name: Some(meta.device_name),
                hostname: Some(hostname),
                os_name: Some(std::env::consts::OS.into()),
                arch: Some(std::env::consts::ARCH.into()),
                enrolled: meta.enrolled,
                server_url: Some(meta.server_url),
                client_version: Some(meta.client_version),
                ..Default::default()
            };
            if let Ok(raw) = serde_json::to_vec(&reply) {
                let _ = sock.send_to(&raw, src).await;
            }
            continue;
        }

        if req.kind == "net_config" {
            if !meta.enrolled || meta.credential_hash.is_empty() {
                continue;
            }
            // Match device by UUID and/or MAC so broadcast packets only affect the intended host.
            if let Some(ref want_uuid) = req.device_uuid {
                if !want_uuid.is_empty() && want_uuid != &meta.device_uuid {
                    continue;
                }
            }
            let target_mac = req.target_mac.clone().unwrap_or_default();
            if !target_mac.is_empty() {
                let want_mac = crate::network::normalize_mac(&target_mac);
                let local_ifaces = crate::network::list_interfaces().unwrap_or_default();
                let mac_matched = local_ifaces
                    .iter()
                    .any(|i| crate::network::normalize_mac(&i.mac) == want_mac);
                if !mac_matched {
                    continue;
                }
            }
            let Some(cfg) = req.net_config.clone() else {
                continue;
            };
            let nonce = req.nonce.clone().unwrap_or_default();
            let ts = req.timestamp.unwrap_or(0);
            let provided_hmac = req.hmac.clone().unwrap_or_default();
            let verify_res = crate::network::verify_udp_net_config(
                &meta.credential_hash,
                &nonce,
                ts,
                &meta.device_uuid,
                &target_mac,
                &cfg,
                &provided_hmac,
            );
            let (ok, msg) = match verify_res {
                Err(err) => (false, format!("UDP 签名校验失败: {err}")),
                Ok(()) => match tokio::task::spawn_blocking(move || {
                    crate::network::apply_network_config(cfg)
                })
                .await
                {
                    Ok(Ok(resp)) => (true, resp.message),
                    Ok(Err(err)) => (false, err.to_string()),
                    Err(err) => (false, err.to_string()),
                },
            };
            let ack = WirePacket {
                magic: PROTOCOL_MAGIC.into(),
                kind: "net_config_ack".into(),
                nonce: req.nonce,
                device_uuid: Some(meta.device_uuid),
                ok: Some(ok),
                message: Some(msg),
                ..Default::default()
            };
            if let Ok(raw) = serde_json::to_vec(&ack) {
                let _ = sock.send_to(&raw, src).await;
            }
        }
    }
}
