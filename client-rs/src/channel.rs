use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::{mpsc, Notify};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message;

use crate::desktop::DesktopManager;
use crate::enroll_client::EnrollClient;
use crate::files;
use crate::inventory;
use crate::peripheral_control::{EffectivePeripheralPolicy, PeripheralController};
use crate::ssh_gateway::SshGatewayManager;
use crate::state::StateStore;
use crate::telemetry::{TelemetryCleanup, TelemetryRunner};
use crate::terminal::TerminalManager;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AgentFrame {
    #[serde(rename = "type")]
    pub frame_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interval_ms: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pid: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cols: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rows: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub payload: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub struct AgentChannel {
    store: Arc<StateStore>,
    core_name: String,
    gui_name: String,
    version: String,
    external_weylus_addr: Option<std::net::SocketAddr>,
    connected: Arc<AtomicBool>,
    wake: Arc<Notify>,
    out_tx: std::sync::Mutex<Option<mpsc::Sender<AgentFrame>>>,
}

impl AgentChannel {
    pub fn new(
        store: Arc<StateStore>,
        core_name: String,
        gui_name: String,
        version: String,
        external_weylus_addr: Option<std::net::SocketAddr>,
    ) -> Arc<Self> {
        Arc::new(Self {
            store,
            core_name,
            gui_name,
            version,
            external_weylus_addr,
            connected: Arc::new(AtomicBool::new(false)),
            wake: Arc::new(Notify::new()),
            out_tx: std::sync::Mutex::new(None),
        })
    }

    pub async fn send_frame(&self, frame: AgentFrame) -> anyhow::Result<()> {
        let tx = self.out_tx.lock().unwrap().clone();
        let Some(tx) = tx else {
            anyhow::bail!("设备未连接服务端");
        };
        tx.send(frame)
            .await
            .map_err(|_| anyhow::anyhow!("设备通道已断开"))
    }

    pub fn is_connected(&self) -> bool {
        self.connected.load(Ordering::Relaxed)
    }

    pub fn notify_state_changed(&self) {
        self.wake.notify_one();
    }

    fn set_disconnected(&self) {
        if self.connected.swap(false, Ordering::Relaxed) {
            self.store.notify_state_changed();
        }
    }

    pub async fn run(self: Arc<Self>) {
        let mut backoff = Duration::from_secs(2);
        loop {
            let st = self.store.snapshot();
            if !st.enrolled
                || st.server_url.trim().is_empty()
                || st.device_uuid.trim().is_empty()
                || st.device_credential.trim().is_empty()
            {
                self.set_disconnected();
                tokio::select! {
                    _ = self.wake.notified() => {
                        backoff = Duration::from_secs(2);
                    }
                    _ = tokio::time::sleep(Duration::from_secs(4)) => {}
                }
                continue;
            }

            let started = Instant::now();
            let mut auth_revoked = false;
            match self
                .connect_and_serve(
                    &st.server_url,
                    &st.ca_cert_path,
                    &st.device_uuid,
                    &st.device_credential,
                )
                .await
            {
                Ok(()) => {
                    let _ = self.store.record_error("");
                }
                Err(err) => {
                    let msg = format!("{err:#}");
                    if msg.contains("401") || msg.contains("403") {
                        auth_revoked = true;
                    }
                    eprintln!("auroraops-client-rs channel disconnected: {msg}");
                    let _ = self.store.record_error(&format!("设备通道断开: {msg}"));
                }
            }
            self.set_disconnected();
            if auth_revoked {
                backoff = Duration::from_secs(60);
            } else if started.elapsed() > Duration::from_secs(20) {
                backoff = Duration::from_secs(2);
            }
            tokio::select! {
                _ = self.wake.notified() => {
                    backoff = Duration::from_secs(2);
                }
                _ = tokio::time::sleep(backoff) => {
                    if !auth_revoked {
                        backoff = (backoff * 2).min(Duration::from_secs(20));
                    }
                }
            }
        }
    }
}

static RUSTLS_INIT: std::sync::Once = std::sync::Once::new();

pub(crate) fn ensure_rustls_provider() {
    RUSTLS_INIT.call_once(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

fn parse_pem_certificates(pem: &str) -> anyhow::Result<Vec<rustls::pki_types::CertificateDer<'static>>> {
    use base64::Engine;
    let mut certs = Vec::new();
    let mut in_cert = false;
    let mut b64 = String::new();
    for line in pem.lines() {
        let trimmed = line.trim();
        if trimmed == "-----BEGIN CERTIFICATE-----" {
            in_cert = true;
            b64.clear();
        } else if trimmed == "-----END CERTIFICATE-----" {
            if in_cert {
                let der = base64::engine::general_purpose::STANDARD.decode(b64.trim())?;
                certs.push(rustls::pki_types::CertificateDer::from(der));
                in_cert = false;
            }
        } else if in_cert {
            b64.push_str(trimmed);
        }
    }
    Ok(certs)
}

pub(crate) fn build_ws_connector(ca_cert_path: &str) -> anyhow::Result<Option<tokio_tungstenite::Connector>> {
    ensure_rustls_provider();
    let trimmed = ca_cert_path.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let pem = std::fs::read_to_string(trimmed)
        .map_err(|e| anyhow::anyhow!("read CA bundle {trimmed}: {e}"))?;
    let certs = parse_pem_certificates(&pem)?;
    if certs.is_empty() {
        anyhow::bail!("no PEM certificates found in {trimmed}");
    }
    let mut roots = rustls::RootCertStore::empty();
    for cert in certs {
        roots.add(cert)?;
    }
    let cfg = rustls::ClientConfig::builder()
        .with_root_certificates(roots)
        .with_no_client_auth();
    Ok(Some(tokio_tungstenite::Connector::Rustls(Arc::new(cfg))))
}

impl AgentChannel {
    fn build_ws_url(server_url: &str) -> anyhow::Result<String> {
        let mut u = url::Url::parse(server_url.trim().trim_end_matches('/'))?;
        match u.scheme() {
            "https" => {
                let _ = u.set_scheme("wss");
            }
            "http" => {
                let _ = u.set_scheme("ws");
            }
            "ws" | "wss" => {}
            other => anyhow::bail!("unsupported scheme {other}"),
        }
        let base_path = u.path().trim_end_matches('/');
        u.set_path(&format!("{base_path}/api/v1/client/channel/ws"));
        u.set_query(None);
        Ok(u.to_string())
    }

    async fn connect_and_serve(
        &self,
        server_url: &str,
        ca_cert_path: &str,
        device_uuid: &str,
        device_credential: &str,
    ) -> anyhow::Result<()> {
        let ws_url = Self::build_ws_url(server_url)?;
        let mut req = ws_url.into_client_request()?;
        req.headers_mut()
            .insert("X-Device-UUID", HeaderValue::from_str(device_uuid)?);
        req.headers_mut().insert(
            "Authorization",
            HeaderValue::from_str(&format!("Bearer {device_credential}"))?,
        );

        let connector = build_ws_connector(ca_cert_path)?;
        let (ws_stream, _) = tokio::time::timeout(
            Duration::from_secs(12),
            tokio_tungstenite::connect_async_tls_with_config(req, None, false, connector),
        )
        .await
        .map_err(|_| anyhow::anyhow!("websocket connect timed out"))??;

        self.connected.store(true, Ordering::Relaxed);
        self.store.notify_state_changed();
        eprintln!(
            "auroraops-client-rs channel connected url={} uuid={}",
            server_url, device_uuid
        );

        // Background hardware & peripheral inventory upload on connect.
        {
            let srv = server_url.to_string();
            let ca = ca_cert_path.to_string();
            let du = device_uuid.to_string();
            let dc = device_credential.to_string();
            let core_name = self.core_name.clone();
            let gui_name = self.gui_name.clone();
            let version = self.version.clone();
            tokio::spawn(async move {
                let ca_opt = if ca.trim().is_empty() {
                    None
                } else {
                    Some(ca.as_str())
                };
                if let Ok(cli) = EnrollClient::new(&srv, ca_opt) {
                    let snap = tokio::task::spawn_blocking(move || {
                        inventory::collect(inventory::CollectOptions {
                            snapshot_id: String::new(),
                            trigger: "connect".into(),
                            client_core: core_name,
                            client_gui: gui_name,
                            client_version: version,
                            include_serials: true,
                        })
                    })
                    .await;
                    if let Ok(snap) = snap {
                        let _ = cli.upload_inventory(&du, &dc, &snap).await;
                    }
                }
            });
        }

        let (mut write, mut read) = ws_stream.split();
        let (tx, mut rx) = mpsc::channel::<AgentFrame>(128);
        *self.out_tx.lock().unwrap() = Some(tx.clone());

        let writer = tokio::spawn(async move {
            while let Some(frame) = rx.recv().await {
                if let Ok(text) = serde_json::to_string(&frame) {
                    if write.send(Message::Text(text.into())).await.is_err() {
                        break;
                    }
                }
            }
        });

        let telemetry = TelemetryRunner::new();
        telemetry.start(tx.clone());
        let _telemetry_guard = TelemetryCleanup(telemetry.clone());
        let desktop_mgr = DesktopManager::with_external_capture(
            self.external_weylus_addr
                .map(crate::desktop::helper_capture_addr),
        );
        let term_mgr = TerminalManager::new();
        let ssh_mgr = SshGatewayManager::new();

        let mut ping_tick = tokio::time::interval(Duration::from_secs(20));
        ping_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut inventory_tick = tokio::time::interval(Duration::from_secs(30 * 60));
        inventory_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        inventory_tick.tick().await; // skip immediate first tick (connect already uploaded)

        let mut hotplug_rx = inventory::hotplug::spawn_hotplug_watcher();
        let mut hotplug_deadline: Option<tokio::time::Instant> = None;
        let peripheral_ctrl = PeripheralController::new();

        let result: anyhow::Result<()> = loop {
            tokio::select! {
                _ = ping_tick.tick() => {
                    if tx.send(AgentFrame { frame_type: "ping".into(), ..Default::default() }).await.is_err() {
                        break Ok(());
                    }
                }
                maybe_sig = hotplug_rx.recv() => {
                    if let Some(sig) = maybe_sig {
                        // Debounce 2.5s so USB + SCSI + block uevents settle before collecting.
                        hotplug_deadline = Some(tokio::time::Instant::now() + Duration::from_millis(2500));
                        // Immediately evaluate & enforce peripheral access policy on USB add events.
                        if sig.subsystem == "usb" && (sig.action == "add" || sig.action == "bind") {
                            let ctrl_clone = peripheral_ctrl.clone();
                            let tx_clone = tx.clone();
                            let action = sig.action.clone();
                            let bus_path = sig.bus_path.clone();
                            tokio::spawn(async move {
                                if let Ok(reports) = tokio::task::spawn_blocking(move || {
                                    ctrl_clone.enforce_on_hotplug(&action, &bus_path)
                                }).await {
                                    for ev in reports {
                                        if let Ok(val) = serde_json::to_value(&ev) {
                                            let _ = tx_clone.send(AgentFrame {
                                                frame_type: "peripheral_event".into(),
                                                payload: Some(val),
                                                ..Default::default()
                                            }).await;
                                        }
                                    }
                                }
                            });
                        }
                    }
                }
                _ = async {
                    if let Some(dl) = hotplug_deadline {
                        tokio::time::sleep_until(dl).await;
                    } else {
                        std::future::pending::<()>().await;
                    }
                } => {
                    hotplug_deadline = None;
                    let srv = server_url.to_string();
                    let ca = ca_cert_path.to_string();
                    let du = device_uuid.to_string();
                    let dc = device_credential.to_string();
                    let core_name = self.core_name.clone();
                    let gui_name = self.gui_name.clone();
                    let version = self.version.clone();
                    tokio::spawn(async move {
                        let ca_opt = if ca.trim().is_empty() { None } else { Some(ca.as_str()) };
                        if let Ok(cli) = EnrollClient::new(&srv, ca_opt) {
                            if let Ok(snap) = tokio::task::spawn_blocking(move || {
                                inventory::collect(inventory::CollectOptions {
                                    snapshot_id: String::new(),
                                    trigger: "hotplug".into(),
                                    client_core: core_name,
                                    client_gui: gui_name,
                                    client_version: version,
                                    include_serials: true,
                                })
                            }).await {
                                let _ = cli.upload_inventory(&du, &dc, &snap).await;
                            }
                        }
                    });
                }
                _ = inventory_tick.tick() => {
                    let srv = server_url.to_string();
                    let ca = ca_cert_path.to_string();
                    let du = device_uuid.to_string();
                    let dc = device_credential.to_string();
                    let core_name = self.core_name.clone();
                    let gui_name = self.gui_name.clone();
                    let version = self.version.clone();
                    tokio::spawn(async move {
                        let ca_opt = if ca.trim().is_empty() { None } else { Some(ca.as_str()) };
                        if let Ok(cli) = EnrollClient::new(&srv, ca_opt) {
                            if let Ok(snap) = tokio::task::spawn_blocking(move || {
                                inventory::collect(inventory::CollectOptions {
                                    snapshot_id: String::new(),
                                    trigger: "scheduled".into(),
                                    client_core: core_name,
                                    client_gui: gui_name,
                                    client_version: version,
                                    include_serials: true,
                                })
                            }).await {
                                let _ = cli.upload_inventory(&du, &dc, &snap).await;
                            }
                        }
                    });
                }
                msg_res = tokio::time::timeout(Duration::from_secs(90), read.next()) => {
                    let msg = match msg_res {
                        Ok(m) => m,
                        Err(_) => break Err(anyhow::anyhow!("websocket read timed out (90s)")),
                    };
                    match msg {
                        Some(Ok(Message::Text(text))) => {
                            if let Ok(frame) = serde_json::from_str::<AgentFrame>(&text) {
                                match frame.frame_type.as_str() {
                                    "ping" => {
                                        let _ = tx.send(AgentFrame { frame_type: "pong".into(), ..Default::default() }).await;
                                    }
                                    "pong" => {}
                                    "telemetry_subscribe" => {
                                        let ms = frame.interval_ms.unwrap_or(0);
                                        telemetry.subscribe(ms, ms > 0);
                                    }
                                    "telemetry_inspect" => {
                                        let req_id = frame.request_id.clone().unwrap_or_default();
                                        let action = frame.action.clone().unwrap_or_default();
                                        let pid = frame.pid.unwrap_or(0);
                                        telemetry.handle_inspect(req_id, action, pid, tx.clone());
                                    }
                                    "exec_command" => {
                                        let tx_clone = tx.clone();
                                        tokio::spawn(async move {
                                            let res = handle_exec_command(frame).await;
                                            let _ = tx_clone.send(res).await;
                                        });
                                    }
                                    "set_wallpaper" => {
                                        let tx_clone = tx.clone();
                                        let srv = server_url.to_string();
                                        tokio::spawn(async move {
                                            let mut res = AgentFrame {
                                                frame_type: "set_wallpaper_res".into(),
                                                request_id: frame.request_id,
                                                ..Default::default()
                                            };
                                            match frame.payload.and_then(|v| {
                                                serde_json::from_value::<crate::wallpaper::SetWallpaperRequest>(v).ok()
                                            }) {
                                                None => {
                                                    res.error = Some("壁纸参数无效".into());
                                                }
                                                Some(req) => match crate::wallpaper::apply_wallpaper_from_request(req, &srv).await {
                                                    Ok(msg) => {
                                                        res.payload = Some(serde_json::json!({
                                                            "ok": true,
                                                            "message": msg,
                                                        }));
                                                    }
                                                    Err(err) => {
                                                        res.error = Some(err);
                                                    }
                                                },
                                            }
                                            let _ = tx_clone.send(res).await;
                                        });
                                    }
                                    "get_wallpaper" => {
                                        let tx_clone = tx.clone();
                                        tokio::spawn(async move {
                                            let mut res = AgentFrame {
                                                frame_type: "get_wallpaper_res".into(),
                                                request_id: frame.request_id,
                                                ..Default::default()
                                            };
                                            match crate::wallpaper::inspect_current_wallpaper().await {
                                                Ok(info) => {
                                                    res.payload = serde_json::to_value(&info).ok();
                                                }
                                                Err(err) => {
                                                    res.error = Some(err);
                                                }
                                            }
                                            let _ = tx_clone.send(res).await;
                                        });
                                    }
                                    "power_command" => {
                                        let tx_clone = tx.clone();
                                        tokio::spawn(async move {
                                            let res = handle_power_command(frame);
                                            let _ = tx_clone.send(res).await;
                                        });
                                    }
                                    "peripheral_policy" => {
                                        let tx_clone = tx.clone();
                                        let ctrl_clone = peripheral_ctrl.clone();
                                        let payload = frame.payload.clone();
                                        tokio::spawn(async move {
                                            let Some(raw) = payload else { return; };
                                            let Ok(pol) = serde_json::from_value::<EffectivePeripheralPolicy>(raw) else { return; };
                                            if let Ok((receipt, events)) = tokio::task::spawn_blocking(move || {
                                                ctrl_clone.apply_policy(pol)
                                            }).await {
                                                if let Ok(val) = serde_json::to_value(&receipt) {
                                                    let _ = tx_clone.send(AgentFrame {
                                                        frame_type: "peripheral_policy_ack".into(),
                                                        payload: Some(val),
                                                        ..Default::default()
                                                    }).await;
                                                }
                                                for ev in events {
                                                    if let Ok(val) = serde_json::to_value(&ev) {
                                                        let _ = tx_clone.send(AgentFrame {
                                                            frame_type: "peripheral_event".into(),
                                                            payload: Some(val),
                                                            ..Default::default()
                                                        }).await;
                                                    }
                                                }
                                            }
                                        });
                                    }
                                    "collect_inventory" => {
                                        let tx_clone = tx.clone();
                                        let srv = server_url.to_string();
                                        let ca = ca_cert_path.to_string();
                                        let du = device_uuid.to_string();
                                        let dc = device_credential.to_string();
                                        let core_name = self.core_name.clone();
                                        let gui_name = self.gui_name.clone();
                                        let version = self.version.clone();
                                        tokio::spawn(async move {
                                            let trigger = frame
                                                .action
                                                .clone()
                                                .filter(|s| !s.trim().is_empty())
                                                .unwrap_or_else(|| "admin_refresh".into());
                                            let mut res = AgentFrame {
                                                frame_type: "collect_inventory_res".into(),
                                                request_id: frame.request_id,
                                                ..Default::default()
                                            };
                                            let ca_opt = if ca.trim().is_empty() { None } else { Some(ca.as_str()) };
                                            match EnrollClient::new(&srv, ca_opt) {
                                                Err(e) => {
                                                    res.error = Some(format!("init client: {e}"));
                                                }
                                                Ok(cli) => {
                                                    let snap_res = tokio::task::spawn_blocking(move || {
                                                        inventory::collect(inventory::CollectOptions {
                                                            snapshot_id: String::new(),
                                                            trigger,
                                                            client_core: core_name,
                                                            client_gui: gui_name,
                                                            client_version: version,
                                                            include_serials: true,
                                                        })
                                                    })
                                                    .await;
                                                    match snap_res {
                                                        Err(e) => {
                                                            res.error = Some(format!("collect task failed: {e}"));
                                                        }
                                                        Ok(snap) => {
                                                            let completeness = snap.completeness.clone();
                                                            match cli.upload_inventory(&du, &dc, &snap).await {
                                                                Ok(ing) => {
                                                                    res.payload = Some(json!({
                                                                        "snapshotId": ing.snapshot_id,
                                                                        "completeness": completeness,
                                                                        "hasChanges": ing.has_changes,
                                                                        "changeSummary": ing.change_summary,
                                                                        "addedCount": ing.added_count,
                                                                        "removedCount": ing.removed_count,
                                                                        "modifiedCount": ing.modified_count,
                                                                    }));
                                                                }
                                                                Err(e) => {
                                                                    res.error = Some(format!("upload inventory: {e}"));
                                                                }
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                            let _ = tx_clone.send(res).await;
                                        });
                                    }
                                    "file_req" => {
                                        let tx_clone = tx.clone();
                                        tokio::spawn(async move {
                                            let res = tokio::task::spawn_blocking(move || {
                                                files::handle_file_rpc(frame)
                                            })
                                            .await
                                            .unwrap_or_else(|e| AgentFrame {
                                                frame_type: "file_res".into(),
                                                error: Some(e.to_string()),
                                                ..Default::default()
                                            });
                                            let _ = tx_clone.send(res).await;
                                        });
                                    }
                                    "network_req" => {
                                        let tx_clone = tx.clone();
                                        tokio::spawn(async move {
                                            let req_id = frame.request_id.clone();
                                            let payload = frame.payload.clone().unwrap_or(serde_json::Value::Null);
                                            let res = tokio::task::spawn_blocking(move || {
                                                let action = payload
                                                    .get("action")
                                                    .and_then(|v| v.as_str())
                                                    .unwrap_or("list");
                                                match action {
                                                    "list" => match crate::network::list_interfaces() {
                                                        Ok(ifaces) => AgentFrame {
                                                            frame_type: "network_res".into(),
                                                            request_id: req_id,
                                                            payload: Some(serde_json::json!({
                                                                "interfaces": ifaces,
                                                                "pendingRollback": crate::network::pending_rollback_info(),
                                                            })),
                                                            ..Default::default()
                                                        },
                                                        Err(err) => AgentFrame {
                                                            frame_type: "network_res".into(),
                                                            request_id: req_id,
                                                            error: Some(err.to_string()),
                                                            ..Default::default()
                                                        },
                                                    },
                                                    "wifi_scan" => {
                                                        let iface = payload
                                                            .get("iface")
                                                            .and_then(|value| value.as_str())
                                                            .unwrap_or_default()
                                                            .to_string();
                                                        match crate::network::scan_wifi(&iface) {
                                                            Ok(networks) => AgentFrame {
                                                                frame_type: "network_res".into(),
                                                                request_id: req_id,
                                                                payload: Some(serde_json::json!({
                                                                    "networks": networks
                                                                })),
                                                                ..Default::default()
                                                            },
                                                            Err(err) => AgentFrame {
                                                                frame_type: "network_res".into(),
                                                                request_id: req_id,
                                                                error: Some(err.to_string()),
                                                                ..Default::default()
                                                            },
                                                        }
                                                    }
                                                    "wifi_connect" => {
                                                        let iface = payload
                                                            .get("iface")
                                                            .and_then(|value| value.as_str())
                                                            .unwrap_or_default();
                                                        let ssid = payload
                                                            .get("ssid")
                                                            .and_then(|value| value.as_str())
                                                            .unwrap_or_default();
                                                        let password = payload
                                                            .get("password")
                                                            .and_then(|value| value.as_str())
                                                            .unwrap_or_default();
                                                        match crate::network::connect_wifi(iface, ssid, password) {
                                                            Ok(message) => AgentFrame {
                                                                frame_type: "network_res".into(),
                                                                request_id: req_id,
                                                                payload: Some(serde_json::json!({
                                                                    "ok": true,
                                                                    "message": message
                                                                })),
                                                                ..Default::default()
                                                            },
                                                            Err(err) => AgentFrame {
                                                                frame_type: "network_res".into(),
                                                                request_id: req_id,
                                                                error: Some(err.to_string()),
                                                                ..Default::default()
                                                            },
                                                        }
                                                    }
                                                    "apply" => {
                                                        match serde_json::from_value::<crate::network::NetworkApplyRequest>(
                                                            payload.get("config").cloned().unwrap_or(payload),
                                                        ) {
                                                            Ok(cfg) => match crate::network::apply_network_config(cfg) {
                                                                Ok(resp) => AgentFrame {
                                                                    frame_type: "network_res".into(),
                                                                    request_id: req_id,
                                                                    payload: serde_json::to_value(resp).ok(),
                                                                    ..Default::default()
                                                                },
                                                                Err(err) => AgentFrame {
                                                                    frame_type: "network_res".into(),
                                                                    request_id: req_id,
                                                                    error: Some(err.to_string()),
                                                                    ..Default::default()
                                                                },
                                                            },
                                                            Err(err) => AgentFrame {
                                                                frame_type: "network_res".into(),
                                                                request_id: req_id,
                                                                error: Some(format!("无效的网络配置参数: {err}")),
                                                                ..Default::default()
                                                            },
                                                        }
                                                    }
                                                    "confirm" => match crate::network::confirm_pending_network() {
                                                        Ok(msg) => AgentFrame {
                                                            frame_type: "network_res".into(),
                                                            request_id: req_id,
                                                            payload: Some(serde_json::json!({ "ok": true, "message": msg })),
                                                            ..Default::default()
                                                        },
                                                        Err(err) => AgentFrame {
                                                            frame_type: "network_res".into(),
                                                            request_id: req_id,
                                                            error: Some(err.to_string()),
                                                            ..Default::default()
                                                        },
                                                    },
                                                    "rollback" => match crate::network::rollback_pending_now() {
                                                        Ok(msg) => AgentFrame {
                                                            frame_type: "network_res".into(),
                                                            request_id: req_id,
                                                            payload: Some(serde_json::json!({ "ok": true, "message": msg })),
                                                            ..Default::default()
                                                        },
                                                        Err(err) => AgentFrame {
                                                            frame_type: "network_res".into(),
                                                            request_id: req_id,
                                                            error: Some(err.to_string()),
                                                            ..Default::default()
                                                        },
                                                    },
                                                    other => AgentFrame {
                                                        frame_type: "network_res".into(),
                                                        request_id: req_id,
                                                        error: Some(format!("不支持的网络操作: {other}")),
                                                        ..Default::default()
                                                    },
                                                }
                                            })
                                            .await
                                            .unwrap_or_else(|e| AgentFrame {
                                                frame_type: "network_res".into(),
                                                error: Some(e.to_string()),
                                                ..Default::default()
                                            });
                                            let _ = tx_clone.send(res).await;
                                        });
                                    }
                                    "platform_req" => {
                                        let tx_clone = tx.clone();
                                        tokio::spawn(async move {
                                            let req_id = frame.request_id.clone();
                                            let payload = frame.payload.clone().unwrap_or(serde_json::Value::Null);
                                            let res = tokio::task::spawn_blocking(move || {
                                                match crate::platform_ops::handle_platform_rpc(&payload) {
                                                    Ok(data) => AgentFrame {
                                                        frame_type: "platform_res".into(),
                                                        request_id: req_id,
                                                        payload: Some(data),
                                                        ..Default::default()
                                                    },
                                                    Err(err) => AgentFrame {
                                                        frame_type: "platform_res".into(),
                                                        request_id: req_id,
                                                        error: Some(err.to_string()),
                                                        ..Default::default()
                                                    },
                                                }
                                            })
                                            .await
                                            .unwrap_or_else(|e| AgentFrame {
                                                frame_type: "platform_res".into(),
                                                error: Some(e.to_string()),
                                                ..Default::default()
                                            });
                                            let _ = tx_clone.send(res).await;
                                        });
                                    }
                                    "term_open" | "term_input" | "term_resize" | "term_close" => {
                                        term_mgr.handle_frame(tx.clone(), frame);
                                    }
                                    "ssh_open" | "ssh_data" | "ssh_resize" | "ssh_stdin_close"
                                    | "ssh_close" | "tcp_connect" | "tcp_data" | "tcp_close"
                                    | "tcp_listen" | "tcp_listen_close" => {
                                        ssh_mgr.handle_frame(tx.clone(), frame);
                                    }
                                    "desktop_open" | "desktop_config" | "desktop_input" | "desktop_clipboard" | "desktop_close" => {
                                        desktop_mgr.handle_frame(tx.clone(), frame);
                                    }
                                    "chat_push" => {
                                        if let Some(payload) = frame.payload.as_ref() {
                                            if let Ok(msg) = serde_json::from_value::<crate::state::ChatMessageRecord>(payload.clone()) {
                                                let msg_id = msg.id;
                                                let incoming = msg.direction == "s2c";
                                                if self.store.append_chat_message(msg, incoming).is_ok() && incoming && msg_id > 0 {
                                                    let _ = tx.send(AgentFrame {
                                                        frame_type: "chat_ack".into(),
                                                        payload: Some(json!({ "messageId": msg_id, "state": "delivered" })),
                                                        ..Default::default()
                                                    }).await;
                                                }
                                            }
                                        }
                                    }
                                    "support_status" => {
                                        if let Some(payload) = frame.payload.as_ref() {
                                            let msg_id = payload.get("messageId").and_then(|v| v.as_u64()).unwrap_or(0);
                                            let status = payload.get("status").and_then(|v| v.as_str()).unwrap_or("");
                                            let handler = payload.get("handlerName").and_then(|v| v.as_str()).unwrap_or("");
                                            let reason = payload
                                                .get("rejectReason")
                                                .or_else(|| payload.get("reason"))
                                                .and_then(|v| v.as_str())
                                                .unwrap_or("");
                                            if !status.is_empty() {
                                                let _ = self.store.update_support_status(msg_id, status, handler, reason);
                                            }
                                        }
                                    }
                                    "chat_cleared" => {
                                        let _ = self.store.clear_local_chat();
                                    }
                                    "client_update" => {
                                        if let Some(payload) = frame.payload.clone() {
                                            let store = Arc::clone(&self.store);
                                            let tx_upd = tx.clone();
                                            tokio::spawn(async move {
                                                handle_client_update(store, tx_upd, payload).await;
                                            });
                                        }
                                    }
                                    "tamper_policy" => {
                                        if let Some(payload) = frame.payload.as_ref() {
                                            if let Ok(pol) = serde_json::from_value::<crate::tamper::TamperPolicy>(payload.clone()) {
                                                let dir = crate::tamper::default_state_dir();
                                                let _ = crate::tamper::save_policy(&dir, &pol);
                                                if pol.enabled && pol.immutable_files {
                                                    crate::tamper::apply_all_immutable(&dir);
                                                } else {
                                                    crate::tamper::release_all_immutable(&dir);
                                                }
                                            }
                                        }
                                    }
                                    "tamper_lease" => {
                                        if let Some(payload) = frame.payload.as_ref() {
                                            if let Ok(lease) = serde_json::from_value::<crate::tamper::TamperLease>(payload.clone()) {
                                                let dir = crate::tamper::default_state_dir();
                                                let _ = crate::tamper::write_lease(&dir, &lease);
                                                crate::tamper::release_all_immutable(&dir);
                                            }
                                        }
                                    }
                                    "client_uninstall" => {
                                        let tx_un = tx.clone();
                                        let req_id = frame.request_id.clone();
                                        let payload = frame.payload.clone();
                                        tokio::spawn(async move {
                                            let lease_opt = payload
                                                .as_ref()
                                                .and_then(|v| v.get("uninstallLease"))
                                                .and_then(|v| serde_json::from_value::<crate::tamper::TamperLease>(v.clone()).ok());
                                            let purge_data = payload
                                                .as_ref()
                                                .and_then(|v| v.get("purgeData"))
                                                .and_then(|v| v.as_bool())
                                                .unwrap_or(false);
                                            let Some(lease) = lease_opt else {
                                                let _ = tx_un.send(AgentFrame {
                                                    frame_type: "client_uninstall_res".into(),
                                                    request_id: req_id,
                                                    error: Some("missing uninstall lease".into()),
                                                    ..Default::default()
                                                }).await;
                                                return;
                                            };
                                            if lease.expires_at <= crate::tamper::now_unix() {
                                                let _ = tx_un.send(AgentFrame {
                                                    frame_type: "client_uninstall_res".into(),
                                                    request_id: req_id,
                                                    error: Some("expired uninstall lease".into()),
                                                    ..Default::default()
                                                }).await;
                                                return;
                                            }
                                            let dir = crate::tamper::default_state_dir();
                                            let _ = crate::tamper::write_lease(&dir, &lease);
                                            let _ = tx_un.send(AgentFrame {
                                                frame_type: "client_uninstall_res".into(),
                                                request_id: req_id,
                                                payload: Some(json!({ "accepted": true, "status": "scheduled" })),
                                                ..Default::default()
                                            }).await;
                                            let _ = crate::tamper::launch_detached_self_uninstall(&dir, purge_data);
                                        });
                                    }
                                    "cua_req" => {
                                        let tx_cua = tx.clone();
                                        let req_id = frame.request_id.clone();
                                        let payload = frame.payload.clone();
                                        tokio::spawn(async move {
                                            let res = handle_cua_req(req_id, payload).await;
                                            let _ = tx_cua.send(res).await;
                                        });
                                    }
                                    _ => {}
                                }
                            }
                        }
                        Some(Ok(Message::Ping(_))) => {
                            let _ = tx.send(AgentFrame { frame_type: "pong".into(), ..Default::default() }).await;
                        }
                        Some(Ok(Message::Close(_))) | None => break Ok(()),
                        Some(Err(e)) => break Err(e.into()),
                        _ => {}
                    }
                }
            }
        };

        *self.out_tx.lock().unwrap() = None;
        desktop_mgr.close_all();
        term_mgr.close_all();
        ssh_mgr.close_all();
        writer.abort();
        result
    }
}

fn handle_power_command(req: AgentFrame) -> AgentFrame {
    let action = req
        .action
        .as_deref()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let mut res = AgentFrame {
        frame_type: "power_command_res".into(),
        request_id: req.request_id,
        action: req.action,
        ..Default::default()
    };
    match schedule_power_action(&action) {
        Ok(()) => {
            res.payload = Some(json!({ "accepted": true }));
        }
        Err(e) => {
            res.error = Some(e);
        }
    }
    res
}

fn schedule_power_action(action: &str) -> Result<(), String> {
    if action != "reboot" && action != "shutdown" {
        return Err("unsupported power action".into());
    }
    let (prog, args): (&str, Vec<&str>) = {
        #[cfg(target_os = "windows")]
        {
            if action == "reboot" {
                ("shutdown", vec!["/r", "/f", "/t", "3"])
            } else {
                ("shutdown", vec!["/s", "/f", "/t", "3"])
            }
        }
        #[cfg(target_os = "macos")]
        {
            if action == "reboot" {
                ("shutdown", vec!["-r", "+0"])
            } else {
                ("shutdown", vec!["-h", "+0"])
            }
        }
        #[cfg(not(any(target_os = "windows", target_os = "macos")))]
        {
            if std::path::Path::new("/bin/systemctl").exists()
                || std::path::Path::new("/usr/bin/systemctl").exists()
            {
                if action == "reboot" {
                    ("systemctl", vec!["reboot"])
                } else {
                    ("systemctl", vec!["poweroff"])
                }
            } else if action == "reboot" {
                ("shutdown", vec!["-r", "now"])
            } else {
                ("shutdown", vec!["-h", "now"])
            }
        }
    };
    let prog = prog.to_string();
    let args: Vec<String> = args.into_iter().map(String::from).collect();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(500));
        let _ = std::process::Command::new(prog).args(args).status();
    });
    Ok(())
}

#[cfg(all(feature = "cua-driver", not(target_os = "linux")))]
pub const CUA_LOCAL_BRIDGE_ADDR: &str = "127.0.0.1:18799";

/// Starts a localhost-only CUA JSON-line bridge inside the interactive GUI process
/// (Windows Session 1 / desktop user session) so the background service (Session 0)
/// can proxy CUA Driver calls seamlessly into the signed-in desktop session.
pub fn spawn_cua_local_bridge() {
    #[cfg(all(feature = "cua-driver", not(target_os = "linux")))]
    {
        std::thread::spawn(|| {
            let Ok(rt) = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
            else {
                return;
            };
            rt.block_on(async {
                use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
                use tokio::sync::Mutex;

                let Ok(listener) = tokio::net::TcpListener::bind(CUA_LOCAL_BRIDGE_ADDR).await
                else {
                    return;
                };
                let session = std::sync::Arc::new(Mutex::new(rdev_cua_bridge::Session::new()));
                loop {
                    let Ok((stream, _)) = listener.accept().await else {
                        continue;
                    };
                    let sess_arc = session.clone();
                    tokio::spawn(async move {
                        let (reader, mut writer) = stream.into_split();
                        let mut lines = BufReader::new(reader);
                        let mut line = String::new();
                        if lines.read_line(&mut line).await.unwrap_or(0) == 0 {
                            return;
                        }
                        let resp_val = match serde_json::from_str::<rdev_cua_bridge::Request>(
                            line.trim(),
                        ) {
                            Ok(req) => {
                                let mut sess = sess_arc.lock().await;
                                match sess.request(req).await {
                                    Ok(out) => json!({ "ok": true, "payload": out }),
                                    Err(e) => json!({ "ok": false, "error": format!("{e:#}") }),
                                }
                            }
                            Err(e) => json!({ "ok": false, "error": format!("invalid cua request: {e}") }),
                        };
                        if let Ok(mut raw) = serde_json::to_string(&resp_val) {
                            raw.push('\n');
                            let _ = writer.write_all(raw.as_bytes()).await;
                            let _ = writer.flush().await;
                        }
                    });
                }
            });
        });
    }
}

#[cfg(all(feature = "cua-driver", not(target_os = "linux")))]
async fn try_proxy_cua_local_bridge(val: &serde_json::Value) -> Option<Result<serde_json::Value, String>> {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    let stream = tokio::time::timeout(
        Duration::from_millis(800),
        tokio::net::TcpStream::connect(CUA_LOCAL_BRIDGE_ADDR),
    )
    .await
    .ok()?
    .ok()?;

    let (reader, mut writer) = stream.into_split();
    let mut raw = serde_json::to_string(val).ok()?;
    raw.push('\n');
    if writer.write_all(raw.as_bytes()).await.is_err() || writer.flush().await.is_err() {
        return None;
    }
    let mut buf = String::new();
    let mut lines = BufReader::new(reader);
    match tokio::time::timeout(Duration::from_secs(95), lines.read_line(&mut buf)).await {
        Ok(Ok(n)) if n > 0 => {
            let v: serde_json::Value = serde_json::from_str(buf.trim()).ok()?;
            if v.get("ok").and_then(|b| b.as_bool()) == Some(true) {
                Some(Ok(v.get("payload").cloned().unwrap_or(json!({}))))
            } else {
                Some(Err(v
                    .get("error")
                    .and_then(|s| s.as_str())
                    .unwrap_or("local CUA bridge error")
                    .to_string()))
            }
        }
        _ => Some(Err("local CUA bridge timed out".into())),
    }
}

async fn handle_cua_req(
    request_id: Option<String>,
    payload: Option<serde_json::Value>,
) -> AgentFrame {
    #[cfg(feature = "cua-driver")]
    {
        use tokio::sync::Mutex;
        static CUA_SESSION: std::sync::OnceLock<Mutex<rdev_cua_bridge::Session>> =
            std::sync::OnceLock::new();

        let Some(val) = payload else {
            return AgentFrame {
                frame_type: "cua_res".into(),
                request_id,
                error: Some("missing cua request payload".into()),
                ..Default::default()
            };
        };
        // Prefer interactive desktop session bridge (solves Windows Service Session 0 isolation).
        // Linux uses the same in-process session as capture, without a local TCP bridge.
        #[cfg(not(target_os = "linux"))]
        if let Some(proxied) = try_proxy_cua_local_bridge(&val).await {
            return match proxied {
                Ok(out) => AgentFrame {
                    frame_type: "cua_res".into(),
                    request_id,
                    payload: Some(out),
                    ..Default::default()
                },
                Err(err) => AgentFrame {
                    frame_type: "cua_res".into(),
                    request_id,
                    error: Some(err),
                    ..Default::default()
                },
            };
        }
        let req: rdev_cua_bridge::Request = match serde_json::from_value(val) {
            Ok(r) => r,
            Err(e) => {
                return AgentFrame {
                    frame_type: "cua_res".into(),
                    request_id,
                    error: Some(format!("invalid cua request: {e}")),
                    ..Default::default()
                };
            }
        };
        let sess_mutex = CUA_SESSION.get_or_init(|| Mutex::new(rdev_cua_bridge::Session::new()));
        let mut sess = sess_mutex.lock().await;
        match sess.request(req).await {
            Ok(out) => AgentFrame {
                frame_type: "cua_res".into(),
                request_id,
                payload: Some(out),
                ..Default::default()
            },
            Err(e) => AgentFrame {
                frame_type: "cua_res".into(),
                request_id,
                error: Some(format!("{e:#}")),
                ..Default::default()
            },
        }
    }
    #[cfg(not(feature = "cua-driver"))]
    {
        let _ = payload;
        AgentFrame {
            frame_type: "cua_res".into(),
            request_id,
            error: Some("native CUA driver is not enabled in this client build".into()),
            ..Default::default()
        }
    }
}

async fn handle_exec_command(req: AgentFrame) -> AgentFrame {
    let command = req
        .payload
        .as_ref()
        .and_then(|v| v.get("command"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let timeout_sec = req
        .payload
        .as_ref()
        .and_then(|v| v.get("timeoutSec"))
        .and_then(|v| v.as_u64())
        .unwrap_or(30)
        .clamp(5, 120);

    if command.is_empty() {
        return AgentFrame {
            frame_type: "exec_command_res".into(),
            request_id: req.request_id,
            error: Some("empty command".into()),
            ..Default::default()
        };
    }

    let started = Instant::now();
    #[cfg(windows)]
    let mut cmd = {
        let mut c = tokio::process::Command::new("cmd");
        c.args(["/C", &command]);
        c
    };
    #[cfg(not(windows))]
    let mut cmd = {
        let mut c = tokio::process::Command::new("sh");
        c.args(["-c", &command]);
        c
    };

    let output = tokio::time::timeout(Duration::from_secs(timeout_sec), cmd.output()).await;
    let duration_ms = started.elapsed().as_millis() as i64;
    match output {
        Ok(Ok(out)) => {
            const CAP: usize = 64 * 1024;
            let truncated = out.stdout.len() > CAP || out.stderr.len() > CAP;
            let stdout =
                String::from_utf8_lossy(&out.stdout[..out.stdout.len().min(CAP)]).to_string();
            let stderr =
                String::from_utf8_lossy(&out.stderr[..out.stderr.len().min(CAP)]).to_string();
            AgentFrame {
                frame_type: "exec_command_res".into(),
                request_id: req.request_id,
                payload: Some(json!({
                    "exitCode": out.status.code().unwrap_or(-1),
                    "stdout": stdout,
                    "stderr": stderr,
                    "truncated": truncated,
                    "timedOut": false,
                    "durationMs": duration_ms,
                })),
                ..Default::default()
            }
        }
        Ok(Err(e)) => AgentFrame {
            frame_type: "exec_command_res".into(),
            request_id: req.request_id,
            error: Some(e.to_string()),
            ..Default::default()
        },
        Err(_) => AgentFrame {
            frame_type: "exec_command_res".into(),
            request_id: req.request_id,
            payload: Some(json!({
                "exitCode": -1,
                "stdout": "",
                "stderr": "command timed out",
                "truncated": false,
                "timedOut": true,
                "durationMs": duration_ms,
            })),
            ..Default::default()
        },
    }
}

async fn handle_client_update(
    store: Arc<StateStore>,
    tx: mpsc::Sender<AgentFrame>,
    payload: serde_json::Value,
) {
    let release_id = payload.get("releaseId").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let version = payload.get("version").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let filename = payload.get("filename").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let expected_sha = payload.get("sha256").and_then(|v| v.as_str()).unwrap_or("").to_ascii_lowercase();
    let download_path = payload.get("downloadPath").and_then(|v| v.as_str()).unwrap_or("").to_string();

    let send_status = |status: &str, msg: &str| {
        let tx = tx.clone();
        let release_id = release_id.clone();
        let version = version.clone();
        let status = status.to_string();
        let msg = msg.to_string();
        async move {
            let _ = tx
                .send(AgentFrame {
                    frame_type: "client_update_res".into(),
                    payload: Some(json!({
                        "releaseId": release_id,
                        "version": version,
                        "status": status,
                        "message": msg,
                    })),
                    ..Default::default()
                })
                .await;
        }
    };

    if download_path.is_empty() {
        send_status("failed", "missing downloadPath").await;
        return;
    }
    let vl = version.to_ascii_lowercase();
    let fl = filename.to_ascii_lowercase();
    if vl.contains("-go")
        || fl.contains("-go")
        || fl == "auroraops-client.exe"
        || fl == "auroraops-client"
    {
        send_status("failed", "flavor mismatch: cannot apply Go client package to Rust client").await;
        return;
    }
    if fl.ends_with(".deb") || fl.ends_with(".rpm") || fl.ends_with(".tar.gz") || fl.ends_with(".tgz") {
        send_status("failed", "unsupported direct binary update format (use raw executable)").await;
        return;
    }
    let st = store.snapshot();
    if st.server_url.trim().is_empty() {
        send_status("failed", "missing server_url").await;
        return;
    }
    let ca = (!st.ca_cert_path.trim().is_empty()).then_some(st.ca_cert_path.as_str());
    let client = match crate::enroll_client::EnrollClient::new(&st.server_url, ca) {
        Ok(c) => c,
        Err(e) => {
            send_status("failed", &format!("client init failed: {e}")).await;
            return;
        }
    };

    send_status("downloading", "正在下载更新包").await;

    // Windows installer packages (AuroraOps-Setup-*.exe) upgrade in place by
    // running the NSIS setup silently; it stops the service, replaces files
    // and re-registers the service itself.
    if fl.contains("setup") && fl.ends_with(".exe") {
        #[cfg(not(target_os = "windows"))]
        {
            send_status("failed", "installer package is only supported on Windows").await;
            return;
        }
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const DETACHED_PROCESS: u32 = 0x0000_0008;
            const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
            const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
            let ts = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let setup_path = std::env::temp_dir().join(format!("AuroraOps-Setup-{ts}.exe"));
            let bytes = match client.download_public_to_file(&download_path, &setup_path).await {
                Ok(b) => b,
                Err(e) => {
                    let _ = std::fs::remove_file(&setup_path);
                    send_status("failed", &format!("download failed: {e}")).await;
                    return;
                }
            };
            if !expected_sha.is_empty() {
                let digest = ring::digest::digest(&ring::digest::SHA256, &bytes);
                let actual_sha: String = digest.as_ref().iter().map(|b| format!("{b:02x}")).collect();
                if actual_sha != expected_sha {
                    let _ = std::fs::remove_file(&setup_path);
                    send_status("failed", &format!("sha256 mismatch: {actual_sha} != {expected_sha}")).await;
                    return;
                }
            }
            send_status("applying", "安装包已校验，正在静默升级并重启客户端").await;
            tokio::time::sleep(Duration::from_millis(400)).await;
            let spawn = |flags: u32| {
                std::process::Command::new(&setup_path)
                    .arg("/S")
                    .creation_flags(flags)
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .spawn()
            };
            let base = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP;
            if let Err(e) = spawn(base | CREATE_BREAKAWAY_FROM_JOB).or_else(|_| spawn(base)) {
                send_status("failed", &format!("launch installer failed: {e}")).await;
            }
            return;
        }
    }

    let cur_exe = match std::env::current_exe() {
        Ok(p) => p,
        Err(e) => {
            send_status("failed", &format!("current_exe failed: {e}")).await;
            return;
        }
    };
    let parent = cur_exe.parent().unwrap_or_else(|| std::path::Path::new("."));
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let staged_path = parent.join(format!("auroraops-client-rs.new.{ts}"));
    let backup_path = parent.join(format!("auroraops-client-rs.old.{ts}"));

    let bytes = match client.download_public_to_file(&download_path, &staged_path).await {
        Ok(b) => b,
        Err(e) => {
            let _ = std::fs::remove_file(&staged_path);
            send_status("failed", &format!("download failed: {e}")).await;
            return;
        }
    };
    if !expected_sha.is_empty() {
        let digest = ring::digest::digest(&ring::digest::SHA256, &bytes);
        let actual_sha: String = digest.as_ref().iter().map(|b| format!("{b:02x}")).collect();
        if actual_sha != expected_sha {
            let _ = std::fs::remove_file(&staged_path);
            send_status("failed", &format!("sha256 mismatch: {actual_sha} != {expected_sha}")).await;
            return;
        }
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&staged_path, std::fs::Permissions::from_mode(0o755));
    }

    if let Err(e) = std::fs::rename(&cur_exe, &backup_path) {
        let _ = std::fs::remove_file(&staged_path);
        send_status("failed", &format!("backup rename failed: {e}")).await;
        return;
    }
    if let Err(e) = std::fs::rename(&staged_path, &cur_exe) {
        let _ = std::fs::rename(&backup_path, &cur_exe);
        send_status("failed", &format!("install rename failed: {e}")).await;
        return;
    }

    // On Galaxy Kylin with KySec exectl enabled, mark the replaced binary verified
    // before exiting so systemd can relaunch it without Permission denied by kysec.
    #[cfg(target_os = "linux")]
    {
        for bin in ["/usr/sbin/kysec_set", "/usr/bin/kysec_set", "kysec_set"] {
            if std::path::Path::new(bin).exists() || bin == "kysec_set" {
                if let Ok(status) = std::process::Command::new(bin)
                    .args(["-n", "exectl", "-v", "verified"])
                    .arg(&cur_exe)
                    .status()
                {
                    if status.success() {
                        break;
                    }
                }
            }
        }
    }

    send_status("applying", "更新包已校验并替换，正在重启客户端").await;
    tokio::time::sleep(Duration::from_millis(400)).await;

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
        // The service manager terminates the service's process tree when the
        // service stops, so the restart helper must break away from that job.
        let spawn = |flags: u32| {
            std::process::Command::new("cmd")
                .args([
                    "/C",
                    "timeout /t 2 >nul & net stop AuroraOpsAgent & timeout /t 3 >nul & net start AuroraOpsAgent",
                ])
                .creation_flags(flags)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
        };
        let base = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP;
        let _ = spawn(base | CREATE_BREAKAWAY_FROM_JOB).or_else(|_| spawn(base));
    }
    #[cfg(unix)]
    {
        if std::env::var("INVOCATION_ID").is_err() {
            let args: Vec<String> = std::env::args().skip(1).collect();
            let _ = std::process::Command::new(&cur_exe)
                .args(&args)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn();
        }
        std::process::exit(0);
    }
}
