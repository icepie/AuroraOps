use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sysinfo::System;
use tokio::sync::{mpsc, Notify};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message;

use crate::enroll_client::EnrollClient;
use crate::inventory;
use crate::state::StateStore;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct AgentFrame {
    #[serde(rename = "type")]
    frame_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    request_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    action: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    payload: Option<Value>,
}

pub struct AgentChannel {
    store: Arc<StateStore>,
    core_name: String,
    gui_name: String,
    version: String,
    connected: Arc<AtomicBool>,
    wake: Arc<Notify>,
}

impl AgentChannel {
    pub fn new(
        store: Arc<StateStore>,
        core_name: String,
        gui_name: String,
        version: String,
    ) -> Arc<Self> {
        Arc::new(Self {
            store,
            core_name,
            gui_name,
            version,
            connected: Arc::new(AtomicBool::new(false)),
            wake: Arc::new(Notify::new()),
        })
    }

    pub fn is_connected(&self) -> bool {
        self.connected.load(Ordering::Relaxed)
    }

    pub fn notify_state_changed(&self) {
        self.wake.notify_one();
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
                self.connected.store(false, Ordering::Relaxed);
                tokio::select! {
                    _ = self.wake.notified() => {
                        backoff = Duration::from_secs(2);
                    }
                    _ = tokio::time::sleep(Duration::from_secs(4)) => {}
                }
                continue;
            }

            let started = Instant::now();
            match self
                .connect_and_serve(
                    &st.server_url,
                    &st.ca_cert_path,
                    &st.device_uuid,
                    &st.device_credential,
                )
                .await
            {
                Ok(()) => {}
                Err(err) => {
                    eprintln!("auroraops-client-rs channel disconnected: {err}");
                }
            }
            self.connected.store(false, Ordering::Relaxed);
            if started.elapsed() > Duration::from_secs(20) {
                backoff = Duration::from_secs(2);
            }
            tokio::select! {
                _ = self.wake.notified() => {
                    backoff = Duration::from_secs(2);
                }
                _ = tokio::time::sleep(backoff) => {
                    backoff = (backoff * 2).min(Duration::from_secs(20));
                }
            }
        }
    }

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
        let _ = rustls::crypto::ring::default_provider().install_default();
        let ws_url = Self::build_ws_url(server_url)?;
        let mut req = ws_url.into_client_request()?;
        req.headers_mut()
            .insert("X-Device-UUID", HeaderValue::from_str(device_uuid)?);
        req.headers_mut().insert(
            "Authorization",
            HeaderValue::from_str(&format!("Bearer {device_credential}"))?,
        );

        let (ws_stream, _) =
            tokio::time::timeout(Duration::from_secs(12), tokio_tungstenite::connect_async(req))
                .await
                .map_err(|_| anyhow::anyhow!("websocket connect timed out"))??;

        self.connected.store(true, Ordering::Relaxed);
        eprintln!(
            "auroraops-client-rs channel connected url={} uuid={}",
            server_url, device_uuid
        );

        // Background hardware inventory upload on connect.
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
                    let snap = inventory::collect(inventory::CollectOptions {
                        snapshot_id: String::new(),
                        trigger: "connect".into(),
                        client_core: core_name,
                        client_gui: gui_name,
                        client_version: version,
                        include_serials: false,
                    });
                    let _ = cli.upload_inventory(&du, &dc, &snap).await;
                }
            });
        }

        let (mut write, mut read) = ws_stream.split();
        let (tx, mut rx) = mpsc::channel::<AgentFrame>(64);

        let writer = tokio::spawn(async move {
            while let Some(frame) = rx.recv().await {
                if let Ok(text) = serde_json::to_string(&frame) {
                    if write.send(Message::Text(text.into())).await.is_err() {
                        break;
                    }
                }
            }
        });

        let mut sys = System::new();
        sys.refresh_memory();
        sys.refresh_cpu_all();

        let _ = tx.send(build_profile_frame(&sys)).await;
        let _ = tx.send(build_metrics_frame(&mut sys)).await;

        let mut ping_tick = tokio::time::interval(Duration::from_secs(20));
        let mut telemetry_tick = tokio::time::interval(Duration::from_secs(5));
        ping_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        telemetry_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

        loop {
            tokio::select! {
                _ = ping_tick.tick() => {
                    if tx.send(AgentFrame { frame_type: "ping".into(), ..Default::default() }).await.is_err() {
                        break;
                    }
                }
                _ = telemetry_tick.tick() => {
                    if tx.send(build_metrics_frame(&mut sys)).await.is_err() {
                        break;
                    }
                }
                msg = read.next() => {
                    match msg {
                        Some(Ok(Message::Text(text))) => {
                            if let Ok(frame) = serde_json::from_str::<AgentFrame>(&text) {
                                match frame.frame_type.as_str() {
                                    "ping" => {
                                        let _ = tx.send(AgentFrame { frame_type: "pong".into(), ..Default::default() }).await;
                                    }
                                    "exec_command" => {
                                        let tx_clone = tx.clone();
                                        tokio::spawn(async move {
                                            let res = handle_exec_command(frame).await;
                                            let _ = tx_clone.send(res).await;
                                        });
                                    }
                                    "telemetry_inspect" => {
                                        let req_id = frame.request_id.clone();
                                        let action = frame.action.clone().unwrap_or_default();
                                        if action == "profile" {
                                            let prof = build_profile_value(&sys);
                                            let _ = tx.send(AgentFrame {
                                                frame_type: "telemetry_inspect_res".into(),
                                                request_id: req_id,
                                                payload: Some(json!({ "action": "profile", "profile": prof })),
                                                ..Default::default()
                                            }).await;
                                        }
                                    }
                                    _ => {}
                                }
                            }
                        }
                        Some(Ok(Message::Ping(_))) => {
                            let _ = tx.send(AgentFrame { frame_type: "pong".into(), ..Default::default() }).await;
                        }
                        Some(Ok(Message::Close(_))) | None => break,
                        Some(Err(e)) => {
                            writer.abort();
                            return Err(e.into());
                        }
                        _ => {}
                    }
                }
            }
        }
        writer.abort();
        Ok(())
    }
}

fn canonical_arch() -> &'static str {
    match std::env::consts::ARCH {
        "x86_64" => "amd64",
        "aarch64" => "arm64",
        other => other,
    }
}

fn canonical_os() -> &'static str {
    match std::env::consts::OS {
        "macos" => "darwin",
        other => other,
    }
}

fn detect_os_id() -> String {
    #[cfg(target_os = "linux")]
    if let Ok(raw) = std::fs::read_to_string("/etc/os-release") {
        for line in raw.lines() {
            if let Some(val) = line.strip_prefix("ID=") {
                let cleaned = val.trim().trim_matches('"').trim_matches('\'').to_ascii_lowercase();
                if !cleaned.is_empty() {
                    return cleaned;
                }
            }
        }
    }
    canonical_os().to_string()
}

fn build_profile_value(sys: &System) -> Value {
    let hostname = System::host_name().unwrap_or_default();
    let os_name = System::long_os_version()
        .or_else(System::name)
        .unwrap_or_else(|| std::env::consts::OS.to_string());
    let kernel = System::kernel_version().unwrap_or_default();
    let cpu_brand = sys
        .cpus()
        .first()
        .map(|c| c.brand().trim().to_string())
        .unwrap_or_default();
    let threads = sys.cpus().len();
    let cores = System::physical_core_count().unwrap_or(threads);
    json!({
        "collectedAt": chrono::Utc::now().to_rfc3339(),
        "hostname": hostname,
        "clientFlavor": "rust",
        "os": canonical_os(),
        "osName": os_name,
        "osId": detect_os_id(),
        "kernel": kernel,
        "arch": canonical_arch(),
        "cpuModel": cpu_brand,
        "cpuCores": cores,
        "cpuThreads": threads,
        "memoryTotal": sys.total_memory(),
        "swapTotal": sys.total_swap(),
        "bootTime": System::boot_time(),
    })
}

fn build_profile_frame(sys: &System) -> AgentFrame {
    AgentFrame {
        frame_type: "telemetry_profile".into(),
        payload: Some(build_profile_value(sys)),
        ..Default::default()
    }
}

fn build_metrics_frame(sys: &mut System) -> AgentFrame {
    sys.refresh_memory();
    sys.refresh_cpu_usage();
    let total_mem = sys.total_memory();
    let used_mem = sys.used_memory();
    let mem_pct = if total_mem > 0 {
        (used_mem as f64 / total_mem as f64) * 100.0
    } else {
        0.0
    };
    let load = System::load_average();
    let per_core: Vec<u8> = sys
        .cpus()
        .iter()
        .map(|c| c.cpu_usage().clamp(0.0, 100.0).round() as u8)
        .collect();
    AgentFrame {
        frame_type: "telemetry_metrics".into(),
        payload: Some(json!({
            "ts": chrono::Utc::now().timestamp_millis(),
            "uptimeSec": System::uptime(),
            "cpu": sys.global_cpu_usage(),
            "cpuPerCore": per_core,
            "loadAvg": [load.one, load.five, load.fifteen],
            "hasLoadAvg": true,
            "memTotal": total_mem,
            "memUsed": used_mem,
            "memPct": mem_pct,
            "swapTotal": sys.total_swap(),
            "swapUsed": sys.used_swap(),
        })),
        ..Default::default()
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
