mod diagnostics;

use std::path::PathBuf;
use std::sync::Arc;

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sysinfo::System;

use crate::enroll_client::{EnrollClient, RegisterRequest, UpdateProfileRequest};
use crate::ipc::{self, AccessPolicy, Capabilities, Request, Response};
use crate::state::{DiagnosticEvent, StateStore};

#[derive(Debug, Clone)]
pub struct ServiceConfig {
    pub state_dir: PathBuf,
    pub ipc_addr: String,
    pub ca_cert_path: String,
    pub version: String,
    pub core_name: String,
    pub gui_name: String,
    pub access_policy: AccessPolicy,
    pub machine_origin: Option<String>,
    pub disable_discovery: bool,
    /// When set (e.g. Windows SCM Session 0 service supervising an interactive-session
    /// `desktop-helper`), connect the Weylus GPU tunnel to this loopback address instead
    /// of launching Weylus directly inside Session 0.
    pub external_weylus_addr: Option<std::net::SocketAddr>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NearbyServer {
    pub id: String,
    pub name: String,
    pub server_url: String,
    #[serde(default)]
    pub org_name: String,
    pub verified: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NearbyServersResult {
    pub status: String,
    #[serde(default)]
    pub reason: String,
    #[serde(default)]
    pub candidates: Vec<NearbyServer>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeParams {
    pub server_url: String,
    #[serde(default)]
    pub ca_cert_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchSchemaParams {
    pub server_url: String,
    #[serde(default)]
    pub ca_cert_path: String,
    pub enrollment_token: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StageImageParams {
    #[serde(default)]
    pub server_url: String,
    #[serde(default)]
    pub ca_cert_path: String,
    #[serde(default)]
    pub enrollment_token: String,
    #[serde(default)]
    pub device_password: String,
    pub field_key: String,
    pub file_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnrollParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub location_id: Option<u64>,
    pub server_url: String,
    #[serde(default)]
    pub ca_cert_path: String,
    pub enrollment_token: String,
    pub device_name: String,
    #[serde(default)]
    pub location: String,
    pub device_password: String,
    #[serde(default)]
    pub profile_values: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProfileParams {
    pub device_password: String,
    pub device_name: String,
    #[serde(default)]
    pub location: String,
    pub expected_version: i32,
    #[serde(default)]
    pub profile_values: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeDevicePasswordParams {
    pub old_password: String,
    pub new_password: String,
    pub confirm_password: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsSnapshot {
    pub last_error: String,
    pub last_diag_upload_at: String,
    pub pending_count: usize,
    pub pending_events: Vec<DiagnosticEvent>,
}

pub struct Daemon {
    cfg: ServiceConfig,
    store: Arc<StateStore>,
    channel: Arc<crate::channel::AgentChannel>,
    enrollment_lock: tokio::sync::Mutex<()>,
}

impl Daemon {
    pub fn new(mut cfg: ServiceConfig) -> Result<Self> {
        if let Some(origin) = cfg.machine_origin.as_mut() {
            if !cfg.ca_cert_path.is_empty() {
                anyhow::bail!("machine service uses the OS trust store");
            }
            if !origin.is_empty() {
                *origin = machine_origin(origin)?;
            }
        }
        let store = Arc::new(StateStore::open(&cfg.state_dir)?);
        let channel = crate::channel::AgentChannel::new(
            Arc::clone(&store),
            cfg.core_name.clone(),
            cfg.gui_name.clone(),
            cfg.version.clone(),
            cfg.external_weylus_addr,
        );
        Ok(Self {
            cfg,
            store,
            channel,
            enrollment_lock: tokio::sync::Mutex::new(()),
        })
    }

    pub fn device_uuid(&self) -> String {
        self.store.snapshot().device_uuid
    }

    fn resolve_ca(&self, override_path: &str) -> Option<String> {
        let trimmed = override_path.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
        let cfg_ca = self.cfg.ca_cert_path.trim();
        if !cfg_ca.is_empty() {
            return Some(cfg_ca.to_string());
        }
        None
    }

    fn endpoint_client(&self, origin: &str, ca_path: &str) -> Result<EnrollClient> {
        self.endpoint_client_with_policy(origin, ca_path, false)
    }

    fn endpoint_client_with_policy(
        &self,
        origin: &str,
        ca_path: &str,
        diagnostics: bool,
    ) -> Result<EnrollClient> {
        if let Some(approved) = &self.cfg.machine_origin {
            if !ca_path.is_empty() {
                anyhow::bail!("machine service cannot open a desktop-supplied certificate file");
            }
            if approved.is_empty()
                || machine_origin(origin).as_deref().ok() != Some(approved.as_str())
            {
                anyhow::bail!("server is not the machine administrator's approved HTTPS origin");
            }
            return EnrollClient::new_machine(approved);
        }
        if diagnostics {
            EnrollClient::new_for_diagnostics(origin, self.resolve_ca(ca_path).as_deref())
        } else {
            EnrollClient::new(origin, self.resolve_ca(ca_path).as_deref())
        }
    }

    async fn handle_list_nearby_servers(&self, id: String) -> Response {
        if self.cfg.disable_discovery {
            return ipc::ok_response(
                id,
                NearbyServersResult {
                    status: "unavailable".into(),
                    reason: "当前环境已禁用局域网发现，可直接手动输入服务端地址。".into(),
                    candidates: vec![],
                },
            );
        }
        match crate::discovery::discover_servers(
            crate::discovery::DEFAULT_SERVER_PORT,
            crate::discovery::DEFAULT_PROBE_TIMEOUT,
        )
        .await
        {
            Ok(candidates) => {
                let reason = if candidates.is_empty() {
                    "暂未在当前局域网发现 AuroraOps 服务端，请确认同网段服务端已运行或手动输入地址。".into()
                } else {
                    String::new()
                };
                ipc::ok_response(
                    id,
                    NearbyServersResult {
                        status: "ready".into(),
                        reason,
                        candidates,
                    },
                )
            }
            Err(e) => ipc::ok_response(
                id,
                NearbyServersResult {
                    status: "error".into(),
                    reason: format!("局域网探测失败：{e}"),
                    candidates: vec![],
                },
            ),
        }
    }

    async fn stream_events(
        &self,
        id: String,
        include_chat: bool,
        mut reader: impl tokio::io::AsyncRead + Unpin,
        mut writer: impl tokio::io::AsyncWrite + Unpin,
    ) -> Result<()> {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let mut chat = self.store.subscribe_chat();
        let mut state = self.store.subscribe_state();
        let mut event = ipc::ServiceEvent::Snapshot;
        let mut extra = [0];
        loop {
            let mut frame = serde_json::to_vec(&ipc::ok_response(id.clone(), event))?;
            frame.push(b'\n');
            tokio::time::timeout(std::time::Duration::from_secs(5), writer.write_all(&frame)).await??;
            event = tokio::select! {
                result = chat.changed(), if include_chat => {
                    result?;
                    ipc::ServiceEvent::Chat
                }
                result = state.changed() => {
                    result?;
                    ipc::ServiceEvent::State
                }
                _ = reader.read(&mut extra) => return Ok(()),
            };
        }
    }

    pub async fn handle_request(&self, req: Request) -> Response {
        let id = req.id.clone();
        match req.method.as_str() {
            ipc::METHOD_GET_CAPABILITIES => ipc::ok_response(
                id,
                Capabilities {
                    protocol_version: ipc::PROTOCOL_VERSION,
                    core: self.cfg.core_name.clone(),
                    gui: self.cfg.gui_name.clone(),
                    version: self.cfg.version.clone(),
                    transport: ipc::TRANSPORT_NAME.to_string(),
                    read_methods: vec![
                        ipc::METHOD_GET_CAPABILITIES.into(),
                        ipc::METHOD_GET_STATUS.into(),
                        ipc::METHOD_GET_DIAGNOSTICS.into(),
                        ipc::METHOD_LIST_NEARBY_SERVERS.into(),
                        ipc::METHOD_SUBSCRIBE_EVENTS.into(),
                    ],
                    write_methods: vec![
                        ipc::METHOD_PROBE_SERVER.into(),
                        ipc::METHOD_FETCH_SCHEMA.into(),
                        ipc::METHOD_STAGE_IMAGE.into(),
                        ipc::METHOD_ENROLL.into(),
                        ipc::METHOD_FETCH_PROFILE.into(),
                        ipc::METHOD_UPDATE_PROFILE.into(),
                        ipc::METHOD_CHANGE_DEVICE_PASSWORD.into(),
                        ipc::METHOD_FLUSH_DIAGNOSTICS.into(),
                        ipc::METHOD_REPORT_INVENTORY.into(),
                        ipc::METHOD_CHAT_HISTORY.into(),
                        ipc::METHOD_CHAT_SEND.into(),
                        ipc::METHOD_CHAT_UPLOAD.into(),
                        ipc::METHOD_CHAT_DOWNLOAD.into(),
                        ipc::METHOD_CHAT_ACK.into(),
                        ipc::METHOD_CHAT_CLEAR_LOCAL.into(),
                        ipc::METHOD_SUPPORT_REQUEST.into(),
                        ipc::METHOD_SUPPORT_CANCEL.into(),
                    ]
                    .into_iter()
                    .filter(|m: &String| {
                        m != ipc::METHOD_STAGE_IMAGE || self.cfg.machine_origin.is_none()
                    })
                    .collect(),
                },
            ),

            ipc::METHOD_GET_STATUS => {
                let mut st = self
                    .store
                    .public_status(&self.cfg.core_name, &self.cfg.gui_name);
                let connected = self.channel.is_connected();
                st.online = connected;
                st.management_connected = connected;
                ipc::ok_response(id, st)
            }

            ipc::METHOD_GET_DIAGNOSTICS => {
                let st = self.store.snapshot();
                ipc::ok_response(
                    id,
                    DiagnosticsSnapshot {
                        last_error: st.last_error,
                        last_diag_upload_at: st.last_diag_upload_at,
                        pending_count: st.pending_diagnostics.len(),
                        pending_events: st.pending_diagnostics,
                    },
                )
            }

            ipc::METHOD_LIST_NEARBY_SERVERS => self.handle_list_nearby_servers(id).await,

            ipc::METHOD_PROBE_SERVER => {
                let p: ProbeParams = match serde_json::from_value(req.params) {
                    Ok(v) => v,
                    Err(e) => return ipc::err_response(id, "bad_params", e.to_string()),
                };
                let client = match self.endpoint_client(&p.server_url, &p.ca_cert_path) {
                    Ok(c) => c,
                    Err(e) => return ipc::err_response(id, "invalid_server", e.to_string()),
                };
                match client.probe_server().await {
                    Ok(info) => ipc::ok_response(id, info),
                    Err(e) => {
                        let msg = format!("{e:#}");
                        let _ = self.store.record_error(&msg);
                        let _ = self.store.enqueue_diagnostic(
                            "warn",
                            "connect",
                            &format!("server probe failed: {msg}"),
                            None,
                        );
                        ipc::err_response(id, classify_connect_error(&msg), msg)
                    }
                }
            }

            ipc::METHOD_FETCH_SCHEMA => {
                let p: FetchSchemaParams = match serde_json::from_value(req.params) {
                    Ok(v) => v,
                    Err(e) => return ipc::err_response(id, "bad_params", e.to_string()),
                };
                let client = match self.endpoint_client(&p.server_url, &p.ca_cert_path) {
                    Ok(c) => c,
                    Err(e) => return ipc::err_response(id, "invalid_server", e.to_string()),
                };
                match client.fetch_schema(&p.enrollment_token).await {
                    Ok(schema) => ipc::ok_response(id, schema),
                    Err(e) => {
                        let msg = format!("{e:#}");
                        let _ = self.store.record_error(&msg);
                        ipc::err_response(id, classify_schema_error(&msg), msg)
                    }
                }
            }

            ipc::METHOD_STAGE_IMAGE => {
                if self.cfg.machine_origin.is_some() {
                    return ipc::err_response(
                        id,
                        "image_staging_unavailable",
                        "machine service cannot open desktop-selected local files",
                    );
                }

                let p: StageImageParams = match serde_json::from_value(req.params) {
                    Ok(v) => v,
                    Err(e) => return ipc::err_response(id, "bad_params", e.to_string()),
                };
                let st = self.store.snapshot();
                let server_url = if p.server_url.trim().is_empty() {
                    st.server_url.clone()
                } else {
                    p.server_url.clone()
                };
                let ca = self
                    .resolve_ca(&p.ca_cert_path)
                    .or_else(|| (!st.ca_cert_path.is_empty()).then(|| st.ca_cert_path.clone()));
                let client = match EnrollClient::new(&server_url, ca.as_deref()) {
                    Ok(c) => c,
                    Err(e) => return ipc::err_response(id, "invalid_server", e.to_string()),
                };
                let token_opt = (!p.enrollment_token.trim().is_empty())
                    .then(|| p.enrollment_token.trim().to_string());
                if token_opt.is_none() {
                    if !st.enrolled {
                        return ipc::err_response(id, "not_enrolled", "device is not enrolled");
                    }
                    if let Err(e) = self.store.verify_device_password(&p.device_password) {
                        return ipc::err_response(id, "device_password_invalid", e.to_string());
                    }
                }
                match client
                    .stage_image(
                        token_opt.as_deref(),
                        &st.device_uuid,
                        &st.device_credential,
                        &p.field_key,
                        std::path::Path::new(&p.file_path),
                    )
                    .await
                {
                    Ok(res) => ipc::ok_response(id, res),
                    Err(e) => ipc::err_response(id, "image_stage_failed", e.to_string()),
                }
            }

            ipc::METHOD_ENROLL => {
                let _guard = self.enrollment_lock.lock().await;
                if self.cfg.machine_origin.is_some() && self.store.snapshot().enrolled {
                    return ipc::err_response(
                        id,
                        "already_enrolled",
                        "machine service must be reprovisioned by its administrator",
                    );
                }

                let p: EnrollParams = match serde_json::from_value(req.params) {
                    Ok(v) => v,
                    Err(e) => return ipc::err_response(id, "bad_params", e.to_string()),
                };
                if p.device_password.trim().len() < 6 {
                    return ipc::err_response(
                        id,
                        "weak_password",
                        "device password must be at least 6 characters",
                    );
                }
                let ca = self.resolve_ca(&p.ca_cert_path);
                let client = match self.endpoint_client(&p.server_url, &p.ca_cert_path) {
                    Ok(c) => c,
                    Err(e) => return ipc::err_response(id, "invalid_server", e.to_string()),
                };
                let st = self.store.snapshot();
                let (os_name, kernel_version) = if self.cfg.machine_origin.is_some() {
                    let snapshot = crate::inventory::collect(crate::inventory::CollectOptions {
                        snapshot_id: String::new(),
                        trigger: "manual".into(),
                        client_core: "rust".into(),
                        client_gui: "cpui".into(),
                        client_version: self.cfg.version.clone(),
                        include_serials: false,
                    });
                    snapshot
                        .sections
                        .os
                        .value
                        .map(|v| (v.os_name, v.kernel_version))
                        .unwrap_or_default()
                } else {
                    (
                        System::long_os_version().unwrap_or_else(|| std::env::consts::OS.into()),
                        System::kernel_version().unwrap_or_default(),
                    )
                };
                let reg_req = RegisterRequest {
                    location_id: p.location_id.filter(|id| *id != 0),
                    enrollment_token: p.enrollment_token.clone(),
                    device_uuid: st.device_uuid.clone(),
                    device_name: p.device_name.trim().to_string(),
                    location: p.location.trim().to_string(),
                    hostname: System::host_name().unwrap_or_default(),
                    ip: String::new(),
                    mac_address: String::new(),
                    os_name,
                    architecture: std::env::consts::ARCH.to_string(),
                    kernel_version,
                    client_version: self.cfg.version.clone(),
                    client_core: self.cfg.core_name.clone(),
                    client_gui: self.cfg.gui_name.clone(),
                    profile_values: p.profile_values,
                };
                let reg_res = match client.register(&reg_req).await {
                    Ok(r) => r,
                    Err(e) => {
                        let _ = self.store.record_error(&e.to_string());
                        let _ = self.store.enqueue_diagnostic(
                            "error",
                            "enroll",
                            &format!("enrollment failed: {e}"),
                            None,
                        );
                        return ipc::err_response(id, "enroll_failed", e.to_string());
                    }
                };
                if let Err(e) = self.store.save_enrollment(
                    &p.server_url,
                    ca.as_deref().unwrap_or(""),
                    reg_res.device_id,
                    &p.device_name,
                    reg_res.location.as_deref().unwrap_or(&p.location),
                    &reg_res.binding_state,
                    reg_res.profile_version,
                    reg_res.profile_values,
                    &reg_res.device_credential,
                    &p.device_password,
                ) {
                    return ipc::err_response(id, "state_save_failed", e.to_string());
                }
                let _ = self.store.enqueue_diagnostic(
                    "info",
                    "enroll",
                    &format!("device enrolled as #{}", reg_res.device_id),
                    None,
                );
                self.channel.notify_state_changed();
                let mut out_status = self
                    .store
                    .public_status(&self.cfg.core_name, &self.cfg.gui_name);
                let connected = self.channel.is_connected();
                out_status.online = connected;
                out_status.management_connected = connected;
                ipc::ok_response(id, out_status)
            }

            ipc::METHOD_FETCH_PROFILE => {
                let st = self.store.snapshot();
                if !st.enrolled {
                    return ipc::err_response(id, "not_enrolled", "device is not enrolled");
                }
                let client = match self.endpoint_client(&st.server_url, &st.ca_cert_path) {
                    Ok(c) => c,
                    Err(e) => return ipc::err_response(id, "invalid_server", e.to_string()),
                };
                match client
                    .get_profile(&st.device_uuid, &st.device_credential)
                    .await
                {
                    Ok(prof) => {
                        let _ = self.store.update_profile(
                            &prof.device_name,
                            &prof.location,
                            &prof.binding_state,
                            prof.profile_version,
                            prof.profile_values.clone(),
                        );
                        ipc::ok_response(id, prof)
                    }
                    Err(e) => ipc::err_response(id, "profile_fetch_failed", e.to_string()),
                }
            }

            ipc::METHOD_UPDATE_PROFILE => {
                let p: UpdateProfileParams = match serde_json::from_value(req.params) {
                    Ok(v) => v,
                    Err(e) => return ipc::err_response(id, "bad_params", e.to_string()),
                };
                let st = self.store.snapshot();
                if !st.enrolled {
                    return ipc::err_response(id, "not_enrolled", "device is not enrolled");
                }
                if let Err(e) = self.store.verify_device_password(&p.device_password) {
                    return ipc::err_response(id, "device_password_invalid", e.to_string());
                }
                let client = match self.endpoint_client(&st.server_url, &st.ca_cert_path) {
                    Ok(c) => c,
                    Err(e) => return ipc::err_response(id, "invalid_server", e.to_string()),
                };
                match client
                    .update_profile(
                        &st.device_uuid,
                        &st.device_credential,
                        &UpdateProfileRequest {
                            device_name: p.device_name.trim().to_string(),
                            location: p.location.trim().to_string(),
                            expected_version: p.expected_version,
                            profile_values: p.profile_values,
                        },
                    )
                    .await
                {
                    Ok(prof) => {
                        let _ = self.store.update_profile(
                            &prof.device_name,
                            &prof.location,
                            &prof.binding_state,
                            prof.profile_version,
                            prof.profile_values.clone(),
                        );
                        ipc::ok_response(id, prof)
                    }
                    Err(e) => ipc::err_response(id, "profile_update_failed", e.to_string()),
                }
            }

            ipc::METHOD_CHANGE_DEVICE_PASSWORD => {
                let p: ChangeDevicePasswordParams = match serde_json::from_value(req.params) {
                    Ok(v) => v,
                    Err(e) => return ipc::err_response(id, "bad_params", e.to_string()),
                };
                let st = self.store.snapshot();
                if !st.enrolled {
                    return ipc::err_response(id, "not_enrolled", "device is not enrolled");
                }
                if let Err(e) = self.store.change_device_password(
                    &p.old_password,
                    &p.new_password,
                    &p.confirm_password,
                ) {
                    let _ = self.store.enqueue_diagnostic(
                        "warn",
                        "auth",
                        "local device password change rejected",
                        None,
                    );
                    return ipc::err_response(id, "password_change_failed", e.to_string());
                }
                let _ = self.store.enqueue_diagnostic(
                    "info",
                    "auth",
                    "local device password changed",
                    None,
                );
                ipc::ok_response(id, serde_json::json!({ "changed": true }))
            }

            ipc::METHOD_FLUSH_DIAGNOSTICS => {
                let _guard = self.enrollment_lock.lock().await;
                let st = self.store.snapshot();
                if !st.enrolled {
                    return ipc::err_response(id, "not_enrolled", "device is not enrolled");
                }
                if st.pending_diagnostics.is_empty() {
                    return ipc::ok_response(id, diagnostics::empty_result());
                }
                let client = match self.endpoint_client_with_policy(
                    &st.server_url,
                    &st.ca_cert_path,
                    true,
                ) {
                    Ok(c) => c,
                    Err(_) => {
                        return ipc::err_response(
                            id,
                            "invalid_server",
                            "diagnostic server settings are invalid",
                        )
                    }
                };
                match diagnostics::flush(
                    &st.pending_diagnostics,
                    |events| {
                        let client = &client;
                        let device = &st.device_uuid;
                        let credential = &st.device_credential;
                        async move { client.upload_diagnostics(device, credential, &events).await }
                    },
                    |ids| self.store.ack_diagnostics(ids),
                )
                .await
                {
                    Ok(res) => ipc::ok_response(id, res),
                    Err(message) => ipc::err_response(id, "diagnostics_upload_failed", message),
                }
            }

            ipc::METHOD_REPORT_INVENTORY => {
                #[derive(Deserialize, Default)]
                #[serde(rename_all = "camelCase")]
                struct ReportInvParams {
                    #[serde(default)]
                    trigger: String,
                    #[serde(default)]
                    snapshot_id: String,
                    #[serde(default)]
                    include_serials: bool,
                }
                let p: ReportInvParams = serde_json::from_value(req.params).unwrap_or_default();
                let st = self.store.snapshot();
                if !st.enrolled {
                    return ipc::err_response(id, "not_enrolled", "device is not enrolled");
                }
                let client = match self.endpoint_client(&st.server_url, &st.ca_cert_path) {
                    Ok(c) => c,
                    Err(e) => return ipc::err_response(id, "invalid_server", e.to_string()),
                };
                let snap = crate::inventory::collect(crate::inventory::CollectOptions {
                    snapshot_id: p.snapshot_id,
                    trigger: p.trigger,
                    client_core: self.cfg.core_name.clone(),
                    client_gui: self.cfg.gui_name.clone(),
                    client_version: self.cfg.version.clone(),
                    include_serials: p.include_serials,
                });
                match client
                    .upload_inventory(&st.device_uuid, &st.device_credential, &snap)
                    .await
                {
                    Ok(res) => {
                        let _ = self.store.enqueue_diagnostic(
                            "info",
                            "inventory",
                            &format!(
                                "inventory snapshot {} reported (completeness={})",
                                snap.snapshot_id, snap.completeness
                            ),
                            None,
                        );
                        ipc::ok_response(id, res)
                    }
                    Err(e) => {
                        let _ = self.store.record_error(&e.to_string());
                        let _ = self.store.enqueue_diagnostic(
                            "warn",
                            "inventory",
                            &format!("inventory report failed: {e}"),
                            None,
                        );
                        ipc::err_response(id, "inventory_upload_failed", e.to_string())
                    }
                }
            }

            ipc::METHOD_CHAT_HISTORY => {
                let (messages, unread_count) = self.store.chat_snapshot();
                ipc::ok_response(
                    id,
                    serde_json::json!({
                        "messages": messages,
                        "unreadCount": unread_count,
                    }),
                )
            }

            ipc::METHOD_CHAT_CLEAR_LOCAL => {
                let _ = self.store.clear_local_chat();
                ipc::ok_response(id, serde_json::json!({ "cleared": true }))
            }

            ipc::METHOD_CHAT_ACK => {
                let msg_id = req.params.get("messageId").and_then(|v| v.as_u64()).unwrap_or(0);
                let _ = self.store.mark_chat_acked(msg_id);
                if msg_id > 0 {
                    let _ = self
                        .channel
                        .send_frame(crate::channel::AgentFrame {
                            frame_type: "chat_ack".into(),
                            payload: Some(serde_json::json!({ "messageId": msg_id, "state": "acked" })),
                            ..Default::default()
                        })
                        .await;
                }
                ipc::ok_response(id, serde_json::json!({ "acked": true }))
            }

            ipc::METHOD_CHAT_UPLOAD => {
                #[derive(Deserialize, Default)]
                #[serde(rename_all = "camelCase")]
                struct UploadParams {
                    #[serde(default)]
                    file_path: String,
                    #[serde(default)]
                    file_name: String,
                    #[serde(default)]
                    bytes_base64: String,
                }
                let p: UploadParams = serde_json::from_value(req.params).unwrap_or_default();
                let st = self.store.snapshot();
                if !st.enrolled {
                    return ipc::err_response(id, "not_enrolled", "device is not enrolled");
                }
                let (filename, raw_bytes) = if !p.bytes_base64.trim().is_empty() {
                    use base64::Engine;
                    match base64::engine::general_purpose::STANDARD.decode(p.bytes_base64.trim()) {
                        Ok(b) => (
                            if p.file_name.trim().is_empty() {
                                "clipboard.png".to_string()
                            } else {
                                p.file_name.trim().to_string()
                            },
                            b,
                        ),
                        Err(e) => return ipc::err_response(id, "invalid_params", e.to_string()),
                    }
                } else {
                    let path = PathBuf::from(p.file_path.trim());
                    match std::fs::read(&path) {
                        Ok(b) => (
                            path.file_name()
                                .and_then(|n| n.to_str())
                                .unwrap_or("file.bin")
                                .to_string(),
                            b,
                        ),
                        Err(e) => return ipc::err_response(id, "read_failed", e.to_string()),
                    }
                };
                let client = match self.endpoint_client(&st.server_url, &st.ca_cert_path) {
                    Ok(c) => c,
                    Err(e) => return ipc::err_response(id, "invalid_server", e.to_string()),
                };
                match client
                    .upload_chat_bytes(&st.device_uuid, &st.device_credential, &filename, &raw_bytes)
                    .await
                {
                    Ok(att) => ipc::ok_response(id, att),
                    Err(e) => ipc::err_response(id, "upload_failed", e.to_string()),
                }
            }

            ipc::METHOD_CHAT_DOWNLOAD => {
                #[derive(Deserialize, Default)]
                #[serde(rename_all = "camelCase")]
                struct DownloadParams {
                    attachment_id: u64,
                    #[serde(default)]
                    file_name: String,
                }
                let p: DownloadParams = serde_json::from_value(req.params).unwrap_or_default();
                let st = self.store.snapshot();
                if !st.enrolled || p.attachment_id == 0 {
                    return ipc::err_response(id, "invalid_params", "attachmentId required");
                }
                let client = match self.endpoint_client(&st.server_url, &st.ca_cert_path) {
                    Ok(c) => c,
                    Err(e) => return ipc::err_response(id, "invalid_server", e.to_string()),
                };
                let safe_name = PathBuf::from(&p.file_name)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("attachment.bin")
                    .to_string();
                let dest = self
                    .cfg
                    .state_dir
                    .join("chat-downloads")
                    .join(format!("{}-{safe_name}", p.attachment_id));
                match client
                    .download_chat_attachment(
                        &st.device_uuid,
                        &st.device_credential,
                        p.attachment_id,
                        &dest,
                    )
                    .await
                {
                    Ok(size) => ipc::ok_response(
                        id,
                        serde_json::json!({
                            "path": dest.to_string_lossy(),
                            "sizeBytes": size,
                        }),
                    ),
                    Err(e) => ipc::err_response(id, "download_failed", e.to_string()),
                }
            }

            ipc::METHOD_CHAT_SEND => {
                #[derive(Deserialize, Default)]
                #[serde(rename_all = "camelCase")]
                struct SendParams {
                    #[serde(default)]
                    content: String,
                    #[serde(default)]
                    attachment_id: u64,
                    #[serde(default)]
                    attachment: Option<crate::state::ChatAttachmentRecord>,
                    #[serde(default)]
                    level: String,
                }
                let p: SendParams = serde_json::from_value(req.params).unwrap_or_default();
                if p.content.trim().is_empty() && p.attachment_id == 0 {
                    return ipc::err_response(id, "invalid_params", "内容与附件不能同时为空");
                }
                if let Err(e) = self
                    .channel
                    .send_frame(crate::channel::AgentFrame {
                        frame_type: "chat_send".into(),
                        payload: Some(serde_json::json!({
                            "content": p.content.trim(),
                            "attachmentId": p.attachment_id,
                            "level": if p.level.is_empty() { "info" } else { p.level.as_str() },
                        })),
                        ..Default::default()
                    })
                    .await
                {
                    return ipc::err_response(id, "channel_offline", e.to_string());
                }
                let msg = crate::state::ChatMessageRecord {
                    id: 0,
                    direction: "c2s".into(),
                    msg_type: if p.attachment_id > 0 {
                        if p.attachment.as_ref().map(|a| a.is_image).unwrap_or(false) {
                            "image".into()
                        } else {
                            "file".into()
                        }
                    } else {
                        "text".into()
                    },
                    sender_type: "client".into(),
                    sender_name: self.store.snapshot().device_name,
                    content: p.content.trim().to_string(),
                    level: if p.level.is_empty() { "info".into() } else { p.level },
                    require_ack: false,
                    delivery_state: "delivered".into(),
                    attachment: p.attachment,
                    support_status: String::new(),
                    support_kind: String::new(),
                    handler_name: String::new(),
                    reject_reason: String::new(),
                    created_at: chrono::Utc::now().to_rfc3339(),
                };
                let _ = self.store.append_chat_message(msg.clone(), false);
                ipc::ok_response(id, msg)
            }

            ipc::METHOD_SUPPORT_REQUEST => {
                #[derive(Deserialize, Default)]
                #[serde(rename_all = "camelCase")]
                struct SupportParams {
                    #[serde(default)]
                    kind: String,
                    #[serde(default)]
                    urgency: String,
                    #[serde(default)]
                    note: String,
                }
                let p: SupportParams = serde_json::from_value(req.params).unwrap_or_default();
                let kind = if p.kind == "terminal" { "terminal" } else { "desktop" };
                let urgency = if p.urgency == "urgent" { "urgent" } else { "normal" };
                if let Err(e) = self
                    .channel
                    .send_frame(crate::channel::AgentFrame {
                        frame_type: "support_request".into(),
                        payload: Some(serde_json::json!({
                            "kind": kind,
                            "urgency": urgency,
                            "note": p.note.trim(),
                        })),
                        ..Default::default()
                    })
                    .await
                {
                    return ipc::err_response(id, "channel_offline", e.to_string());
                }
                let msg = crate::state::ChatMessageRecord {
                    id: 0,
                    direction: "c2s".into(),
                    msg_type: "support_request".into(),
                    sender_type: "client".into(),
                    sender_name: self.store.snapshot().device_name,
                    content: p.note.trim().to_string(),
                    level: if urgency == "urgent" { "urgent".into() } else { "info".into() },
                    require_ack: false,
                    delivery_state: "delivered".into(),
                    attachment: None,
                    support_status: "pending".into(),
                    support_kind: kind.into(),
                    handler_name: String::new(),
                    reject_reason: String::new(),
                    created_at: chrono::Utc::now().to_rfc3339(),
                };
                let _ = self.store.append_chat_message(msg.clone(), false);
                ipc::ok_response(id, msg)
            }

            ipc::METHOD_SUPPORT_CANCEL => {
                let msg_id = req.params.get("messageId").and_then(|v| v.as_u64()).unwrap_or(0);
                let _ = self
                    .channel
                    .send_frame(crate::channel::AgentFrame {
                        frame_type: "support_cancel".into(),
                        payload: Some(serde_json::json!({ "messageId": msg_id })),
                        ..Default::default()
                    })
                    .await;
                let _ = self.store.update_support_status(msg_id, "cancelled", "", "");
                ipc::ok_response(id, serde_json::json!({ "cancelled": true }))
            }

            other => ipc::err_response(id, "unknown_method", format!("unknown method {other}")),
        }
    }

    #[cfg(unix)]
    pub async fn serve(self: Arc<Self>) -> Result<()> {
        use std::os::unix::fs::PermissionsExt;
        use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
        use tokio::net::UnixListener;

        let addr = PathBuf::from(&self.cfg.ipc_addr);
        if let Some(parent) = addr.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let _ = std::fs::remove_file(&addr);
        let listener = UnixListener::bind(&addr)
            .with_context(|| format!("bind unix IPC socket {}", addr.display()))?;
        // When running as root system service, allow local desktop GUI users to connect to the IPC socket.
        let sock_mode = if unsafe { libc::geteuid() } == 0 {
            0o666
        } else {
            0o660
        };
        std::fs::set_permissions(&addr, std::fs::Permissions::from_mode(sock_mode))?;

        let channel = Arc::clone(&self.channel);
        tokio::spawn(async move {
            channel.run().await;
        });

        let _weylus_guard = crate::weylus_service::start();
        if let Some(ref svc) = _weylus_guard {
            let store_for_gpu = Arc::clone(&self.store);
            let local_addr = svc.bind_addr();
            tokio::spawn(async move {
                crate::weylus_tunnel::run(store_for_gpu, local_addr).await;
            });
        }
        let _airhand_guard = crate::airhand::service::start();
        if let Some(ref svc) = _airhand_guard {
            let store_for_airhand = Arc::clone(&self.store);
            let local_addr = svc.bind_addr();
            tokio::spawn(async move {
                crate::airhand::tunnel::run(store_for_airhand, local_addr).await;
            });
        }

        if !self.cfg.disable_discovery {
            let store = Arc::clone(&self.store);
            let version = self.cfg.version.clone();
            tokio::spawn(async move {
                crate::discovery::serve_client_responder(
                    crate::discovery::DEFAULT_CLIENT_PORT,
                    move || {
                        let st = store.snapshot();
                        let cred_hash = if st.device_credential.is_empty() {
                            String::new()
                        } else {
                            crate::network::sha256_hex(&st.device_credential)
                        };
                        crate::discovery::ClientMeta {
                            device_uuid: st.device_uuid,
                            device_name: st.device_name,
                            enrolled: st.enrolled,
                            server_url: st.server_url,
                            client_version: version.clone(),
                            credential_hash: cred_hash,
                        }
                    },
                )
                .await;
            });
        }

        let slots = Arc::new(tokio::sync::Semaphore::new(32));
        loop {
            let (stream, _) = listener.accept().await?;
            let Ok(slot) = Arc::clone(&slots).try_acquire_owned() else {
                continue;
            };
            let daemon = Arc::clone(&self);
            tokio::spawn(async move {
                let _slot = slot;
                let caller = match ipc::inspect_unix_peer(&stream, &daemon.cfg.access_policy) {
                    Ok(c) => c,
                    Err(e) => {
                        let mut s = stream;
                        let resp =
                            ipc::err_response(String::new(), "unauthorized_peer", e.to_string());
                        if let Ok(mut b) = serde_json::to_vec(&resp) {
                            b.push(b'\n');
                            let _ = s.write_all(&b).await;
                        }
                        return;
                    }
                };
                let (read_half, mut write_half) = stream.into_split();
                const FRAME: u64 = 1 << 20;
                let mut reader = BufReader::new(read_half.take(FRAME + 1));
                let mut line = Vec::new();
                let deadline = std::time::Duration::from_secs(15);
                if !matches!(
                    tokio::time::timeout(deadline, reader.read_until(b'\n', &mut line)).await,
                    Ok(Ok(_))
                ) || line.len() as u64 > FRAME
                    || !line.ends_with(b"\n")
                {
                    return;
                }
                let resp = match serde_json::from_slice::<Request>(&line) {
                    Ok(req) => {
                        if req.version != ipc::PROTOCOL_VERSION {
                            ipc::err_response(
                                req.id,
                                "unsupported_version",
                                format!("unsupported IPC version {}", req.version),
                            )
                        } else if ipc::is_write_method(&req.method) && !caller.is_writer {
                            ipc::err_response(
                                req.id,
                                "forbidden_caller",
                                "caller identity is not authorized for write operations",
                            )
                        } else if req.method == ipc::METHOD_SUBSCRIBE_EVENTS {
                            let _ = daemon.stream_events(req.id, caller.is_writer, reader, write_half).await;
                            return;
                        } else {
                            daemon.handle_request(req).await
                        }
                    }
                    Err(_) => ipc::err_response(
                        String::new(),
                        "invalid_request",
                        "malformed IPC request JSON",
                    ),
                };
                if let Ok(mut b) = serde_json::to_vec(&resp) {
                    b.push(b'\n');
                    let _ = tokio::time::timeout(deadline, write_half.write_all(&b)).await;
                }
            });
        }
    }

    #[cfg(windows)]
    fn create_windows_pipe(
        addr: &str,
        first: bool,
    ) -> std::io::Result<tokio::net::windows::named_pipe::NamedPipeServer> {
        use std::ffi::c_void;
        use std::os::windows::ffi::OsStrExt;
        use std::ptr::null_mut;
        use tokio::net::windows::named_pipe::ServerOptions;
        use windows_sys::Win32::Foundation::LocalFree;
        use windows_sys::Win32::Security::Authorization::{
            ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
        };
        use windows_sys::Win32::Security::SECURITY_ATTRIBUTES;

        let mut opts = ServerOptions::new();
        opts.reject_remote_clients(true);
        if first {
            opts.first_pipe_instance(true);
        }

        // Allow SYSTEM & Built-in Administrators full control, and local Authenticated Users
        // read/write so the non-elevated tray GUI in the desktop session can talk to the
        // LocalSystem Windows Service without UAC prompts.
        let sddl: Vec<u16> = std::ffi::OsStr::new("D:(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGW;;;AU)")
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut sd: *mut c_void = null_mut();
        let converted = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                SDDL_REVISION_1,
                &mut sd,
                null_mut(),
            )
        };
        if converted != 0 && !sd.is_null() {
            let mut sa = SECURITY_ATTRIBUTES {
                nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: sd,
                bInheritHandle: 0,
            };
            let res = unsafe {
                opts.create_with_security_attributes_raw(addr, &mut sa as *mut _ as *mut c_void)
            };
            unsafe {
                LocalFree(sd);
            }
            return res;
        }
        opts.create(addr)
    }

    #[cfg(windows)]
    pub async fn serve(self: Arc<Self>) -> Result<()> {
        let (_tx, rx) = tokio::sync::watch::channel(false);
        self.serve_until(rx).await
    }

    #[cfg(windows)]
    pub async fn serve_until(
        self: Arc<Self>,
        mut shutdown: tokio::sync::watch::Receiver<bool>,
    ) -> Result<()> {
        use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

        let addr = self.cfg.ipc_addr.clone();
        let mut server = Self::create_windows_pipe(&addr, true)
            .with_context(|| format!("create Windows Named Pipe {addr}"))?;

        let channel = Arc::clone(&self.channel);
        tokio::spawn(async move {
            channel.run().await;
        });

        let (_weylus_guard, _airhand_guard) = if let Some(external_addr) = self.cfg.external_weylus_addr {
            let store_for_gpu = Arc::clone(&self.store);
            tokio::spawn(async move {
                crate::weylus_tunnel::run(store_for_gpu, external_addr).await;
            });
            let store_for_airhand = Arc::clone(&self.store);
            let airhand_addr = crate::airhand::helper_airhand_addr(external_addr);
            tokio::spawn(async move {
                crate::airhand::tunnel::run(store_for_airhand, airhand_addr).await;
            });
            (None, None)
        } else {
            let weylus = crate::weylus_service::start();
            if let Some(ref svc) = weylus {
                let store_for_gpu = Arc::clone(&self.store);
                let local_addr = svc.bind_addr();
                tokio::spawn(async move {
                    crate::weylus_tunnel::run(store_for_gpu, local_addr).await;
                });
            }
            let airhand = crate::airhand::service::start();
            if let Some(ref svc) = airhand {
                let store_for_airhand = Arc::clone(&self.store);
                let local_addr = svc.bind_addr();
                tokio::spawn(async move {
                    crate::airhand::tunnel::run(store_for_airhand, local_addr).await;
                });
            }
            (weylus, airhand)
        };

        if !self.cfg.disable_discovery {
            let store = Arc::clone(&self.store);
            let version = self.cfg.version.clone();
            tokio::spawn(async move {
                crate::discovery::serve_client_responder(
                    crate::discovery::DEFAULT_CLIENT_PORT,
                    move || {
                        let st = store.snapshot();
                        let cred_hash = if st.device_credential.is_empty() {
                            String::new()
                        } else {
                            crate::network::sha256_hex(&st.device_credential)
                        };
                        crate::discovery::ClientMeta {
                            device_uuid: st.device_uuid,
                            device_name: st.device_name,
                            enrolled: st.enrolled,
                            server_url: st.server_url,
                            client_version: version.clone(),
                            credential_hash: cred_hash,
                        }
                    },
                )
                .await;
            });
        }

        let slots = Arc::new(tokio::sync::Semaphore::new(32));
        loop {
            tokio::select! {
                _ = shutdown.changed() => {
                    if *shutdown.borrow() {
                        break Ok(());
                    }
                    continue;
                }
                res = server.connect() => {
                    res?;
                }
            }
            let connected = server;
            server = Self::create_windows_pipe(&addr, false)
                .with_context(|| format!("create next Windows Named Pipe instance {addr}"))?;

            let Ok(slot) = Arc::clone(&slots).try_acquire_owned() else {
                continue;
            };
            let daemon = Arc::clone(&self);
            tokio::spawn(async move {
                let _slot = slot;
                let (read_half, mut write_half) = tokio::io::split(connected);
                const FRAME: u64 = 1 << 20;
                let mut reader = BufReader::new(read_half.take(FRAME + 1));
                let mut line = Vec::new();
                let deadline = std::time::Duration::from_secs(15);
                if !matches!(
                    tokio::time::timeout(deadline, reader.read_until(b'\n', &mut line)).await,
                    Ok(Ok(_))
                ) || line.len() as u64 > FRAME
                    || !line.ends_with(b"\n")
                {
                    return;
                }
                let resp = match serde_json::from_slice::<Request>(&line) {
                    Ok(req) => {
                        if req.version != ipc::PROTOCOL_VERSION {
                            ipc::err_response(
                                req.id,
                                "unsupported_version",
                                format!("unsupported IPC version {}", req.version),
                            )
                        } else if req.method == ipc::METHOD_SUBSCRIBE_EVENTS {
                            let _ = daemon.stream_events(req.id, true, reader, write_half).await;
                            return;
                        } else {
                            daemon.handle_request(req).await
                        }
                    }
                    Err(_) => ipc::err_response(
                        String::new(),
                        "invalid_request",
                        "malformed IPC request JSON",
                    ),
                };
                if let Ok(mut b) = serde_json::to_vec(&resp) {
                    b.push(b'\n');
                    let _ = tokio::time::timeout(deadline, write_half.write_all(&b)).await;
                    let _ = tokio::time::timeout(deadline, write_half.flush()).await;
                }
            });
        }
    }
}

pub fn machine_origin(input: &str) -> Result<String> {
    let url = url::Url::parse(input.trim()).context("invalid HTTPS origin")?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || url.cannot_be_a_base()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || input.contains('@')
        || input.contains('\\')
        || !input.trim().to_ascii_lowercase().starts_with("https://")
    {
        anyhow::bail!("machine service requires a single HTTPS origin without credentials, path, query or fragment");
    }
    Ok(url.origin().ascii_serialization())
}

fn classify_connect_error(msg: &str) -> &'static str {
    let lower = msg.to_ascii_lowercase();
    if lower.contains("certificate")
        || lower.contains("unknown issuer")
        || lower.contains("unknown certificate authority")
        || lower.contains("x509")
        || lower.contains("invalidpeer")
        || lower.contains("tls")
    {
        return "cert_untrusted";
    }
    "connect_failed"
}

fn classify_schema_error(msg: &str) -> &'static str {
    let lower = msg.to_ascii_lowercase();
    if lower.contains("certificate") || lower.contains("unknown issuer") || lower.contains("tls") {
        return "cert_untrusted";
    }
    if lower.contains("token") || lower.contains("http=401") || lower.contains("http=409") {
        return "token_invalid";
    }
    "connect_failed"
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::state::PublicStatus;

    #[tokio::test]
    async fn linux_system_guard_blocks_unapproved_peer_inputs() {
        let dir = tempfile::tempdir().unwrap();
        let config = |origin: &str| ServiceConfig {
            state_dir: dir.path().join(if origin == "" {
                "unconfigured"
            } else {
                "configured"
            }),
            ipc_addr: String::new(),
            ca_cert_path: String::new(),
            version: "test".into(),
            core_name: "rust".into(),
            gui_name: "cpui".into(),
            access_policy: AccessPolicy::default(),
            machine_origin: Some(origin.to_string()),
            disable_discovery: true,
            external_weylus_addr: None,
        };
        let unset = Daemon::new(config("")).unwrap();
        let trusted = Daemon::new(config("https://example.invalid:443/")).unwrap();
        let call = |method: &str, params| Request {
            version: ipc::PROTOCOL_VERSION,
            id: "fixture".into(),
            method: method.into(),
            params,
        };
        for daemon in [&unset, &trusted] {
            for method in [
                ipc::METHOD_PROBE_SERVER,
                ipc::METHOD_FETCH_SCHEMA,
                ipc::METHOD_ENROLL,
            ] {
                let result = daemon
                    .handle_request(call(
                        method,
                        serde_json::json!({
                            "serverUrl":"https://unlisted.invalid","caCertPath":"/invalid-fixture",
                            "enrollmentToken":"synthetic-fixture","deviceName":"fixture",
                            "devicePassword":"fixture-password","location":""
                        }),
                    ))
                    .await;
                assert_eq!(result.code, "invalid_server", "{method} {result:?}");
            }
            let denied = daemon
                .handle_request(call(
                    ipc::METHOD_STAGE_IMAGE,
                    serde_json::json!({"filePath":"/unread-fixture"}),
                ))
                .await;
            assert_eq!(denied.code, "image_staging_unavailable");
            let capabilities = daemon
                .handle_request(call(ipc::METHOD_GET_CAPABILITIES, Value::Null))
                .await;
            assert!(!capabilities.result["writeMethods"]
                .as_array()
                .unwrap()
                .iter()
                .any(|m| m == ipc::METHOD_STAGE_IMAGE));
        }
        assert!(trusted
            .endpoint_client("https://example.invalid", "/unread-fixture")
            .is_err());
        assert!(trusted
            .endpoint_client("https://example.invalid", "")
            .is_ok());
        assert!(trusted
            .endpoint_client("http://example.invalid", "")
            .is_err());
        assert!(trusted
            .endpoint_client("https://example.invalid:4843", "")
            .is_err());
        assert!(trusted
            .endpoint_client("https://example.invalid/path", "")
            .is_err());
    }

    #[tokio::test]
    async fn unix_ipc_roundtrip_and_write_isolation() {
        let tmp = tempfile::tempdir().unwrap();
        let sock = tmp.path().join("rs.sock");
        let daemon = Arc::new(
            Daemon::new(ServiceConfig {
                state_dir: tmp.path().join("state"),
                ipc_addr: sock.to_string_lossy().to_string(),
                ca_cert_path: String::new(),
                version: "0.1.0-test".into(),
                core_name: "rust".into(),
                gui_name: "cpui".into(),
                machine_origin: None,
                disable_discovery: true,
                external_weylus_addr: None,
                access_policy: AccessPolicy {
                    allowed_read_uids: vec![],
                    allowed_write_uids: vec![999_999], // block write from current UID
                    require_same_uid: false,
                    ..Default::default()
                },
            })
            .unwrap(),
        );
        let srv = Arc::clone(&daemon);
        let handle = tokio::spawn(async move {
            let _ = srv.serve().await;
        });
        tokio::time::sleep(std::time::Duration::from_millis(60)).await;

        let addr = sock.to_string_lossy().to_string();
        let st: PublicStatus = tokio::task::spawn_blocking({
            let addr = addr.clone();
            move || ipc::call_sync::<(), PublicStatus>(&addr, ipc::METHOD_GET_STATUS, None)
        })
        .await
        .unwrap()
        .unwrap();
        assert_eq!(st.core, "rust");
        assert_eq!(st.gui, "cpui");
        assert!(!st.online);
        assert!(!st.enrolled);

        let nearby: NearbyServersResult = tokio::task::spawn_blocking({
            let addr = addr.clone();
            move || {
                ipc::call_sync::<(), NearbyServersResult>(
                    &addr,
                    ipc::METHOD_LIST_NEARBY_SERVERS,
                    None,
                )
            }
        })
        .await
        .unwrap()
        .unwrap();
        assert_eq!(nearby.status, "unavailable");
        assert!(nearby.candidates.is_empty());
        assert_eq!(
            classify_connect_error("invalid peer certificate: UnknownIssuer"),
            "cert_untrusted"
        );
        assert_eq!(
            classify_schema_error("HTTP=401 invalid enrollment token"),
            "token_invalid"
        );

        let write_err = tokio::task::spawn_blocking({
            let addr = addr.clone();
            move || {
                ipc::call_sync::<ProbeParams, Value>(
                    &addr,
                    ipc::METHOD_PROBE_SERVER,
                    Some(&ProbeParams {
                        server_url: "https://127.0.0.1:1".into(),
                        ca_cert_path: String::new(),
                    }),
                )
            }
        })
        .await
        .unwrap();
        assert!(write_err
            .unwrap_err()
            .to_string()
            .contains("forbidden_caller"));

        let inv_write_err = tokio::task::spawn_blocking({
            let addr = addr.clone();
            move || {
                ipc::call_sync::<Value, Value>(
                    &addr,
                    ipc::METHOD_REPORT_INVENTORY,
                    Some(&serde_json::json!({ "snapshotId": "blocked" })),
                )
            }
        })
        .await
        .unwrap();
        assert!(inv_write_err
            .unwrap_err()
            .to_string()
            .contains("forbidden_caller"));

        handle.abort();
    }

    #[tokio::test]
    async fn report_inventory_ipc_and_loopback_tls_flow() {
        use std::collections::HashMap;
        use std::sync::Mutex;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let _ = rustls::crypto::ring::default_provider().install_default();

        // Generate synthetic enterprise CA + leaf cert for 127.0.0.1 using rcgen 0.14.
        let mut ca_params = rcgen::CertificateParams::default();
        ca_params.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Unconstrained);
        let ca_key = rcgen::KeyPair::generate().unwrap();
        let ca_cert = ca_params.self_signed(&ca_key).unwrap();

        let leaf_params = rcgen::CertificateParams::new(vec!["127.0.0.1".into()]).unwrap();
        let leaf_key = rcgen::KeyPair::generate().unwrap();
        let ca_issuer = rcgen::Issuer::new(ca_params, &ca_key);
        let leaf_cert = leaf_params.signed_by(&leaf_key, &ca_issuer).unwrap();

        let certs = vec![leaf_cert.der().clone(), ca_cert.der().clone()];
        let priv_key =
            rustls::pki_types::PrivateKeyDer::try_from(leaf_key.serialize_der()).unwrap();
        let tls_cfg = rustls::ServerConfig::builder()
            .with_no_client_auth()
            .with_single_cert(certs, priv_key)
            .unwrap();
        let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(tls_cfg));

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server_url = format!("https://127.0.0.1:{port}");

        let seen_snaps: Arc<Mutex<HashMap<String, Value>>> = Arc::new(Mutex::new(HashMap::new()));
        let received_snaps: Arc<Mutex<Vec<crate::inventory::Snapshot>>> =
            Arc::new(Mutex::new(Vec::new()));
        let seen_clone = Arc::clone(&seen_snaps);
        let recv_clone = Arc::clone(&received_snaps);

        let srv_task = tokio::spawn(async move {
            while let Ok((tcp, _)) = listener.accept().await {
                let acc = acceptor.clone();
                let seen = Arc::clone(&seen_clone);
                let recv = Arc::clone(&recv_clone);
                tokio::spawn(async move {
                    let Ok(mut tls) = acc.accept(tcp).await else {
                        return;
                    };
                    let mut buf = Vec::new();
                    let mut tmp = [0u8; 4096];
                    let header_end = loop {
                        let Ok(n) = tls.read(&mut tmp).await else {
                            return;
                        };
                        if n == 0 {
                            return;
                        }
                        buf.extend_from_slice(&tmp[..n]);
                        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            break pos + 4;
                        }
                    };
                    let head_str = String::from_utf8_lossy(&buf[..header_end]).to_string();
                    let mut lines = head_str.lines();
                    let req_line = lines.next().unwrap_or("");
                    let path = req_line.split_whitespace().nth(1).unwrap_or("");
                    let mut headers = HashMap::new();
                    for line in lines {
                        if let Some((k, v)) = line.split_once(':') {
                            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
                        }
                    }
                    let content_len: usize = headers
                        .get("content-length")
                        .and_then(|v| v.parse().ok())
                        .unwrap_or(0);
                    while buf.len() < header_end + content_len {
                        let Ok(n) = tls.read(&mut tmp).await else {
                            return;
                        };
                        if n == 0 {
                            break;
                        }
                        buf.extend_from_slice(&tmp[..n]);
                    }
                    let body = &buf[header_end..buf.len().min(header_end + content_len)];

                    let (status, resp_json) = match path {
                        "/api/v1/client/enrollment/register" => {
                            let req_val: Value =
                                serde_json::from_slice(body).unwrap_or(Value::Null);
                            (
                                "200 OK",
                                serde_json::json!({
                                    "code": 0,
                                    "data": {
                                        "deviceId": 88,
                                        "deviceUuid": req_val["deviceUuid"].as_str().unwrap_or(""),
                                        "bindingState": "enrolled",
                                        "online": false,
                                        "profileVersion": 1,
                                        "profileValues": {},
                                        "deviceCredential": "rs_inv_cred_001",
                                        "enrolledAt": "2026-12-20T00:00:00Z"
                                    }
                                }),
                            )
                        }
                        "/api/v1/client/inventory/snapshots" => {
                            let cred_ok = headers
                                .get("x-device-credential")
                                .is_some_and(|v| v == "rs_inv_cred_001");
                            let uuid_ok =
                                headers.get("x-device-uuid").is_some_and(|v| !v.is_empty());
                            if !cred_ok || !uuid_ok {
                                (
                                    "401 Unauthorized",
                                    serde_json::json!({ "code": 401, "message": "auth failed" }),
                                )
                            } else if let Ok(snap) =
                                serde_json::from_slice::<crate::inventory::Snapshot>(body)
                            {
                                let idem_ok = headers
                                    .get("idempotency-key")
                                    .is_some_and(|v| v == &snap.snapshot_id);
                                if !idem_ok {
                                    (
                                        "400 Bad Request",
                                        serde_json::json!({ "code": 400, "message": "bad idempotency key" }),
                                    )
                                } else {
                                    let mut map = seen.lock().unwrap();
                                    if let Some(prev) = map.get(&snap.snapshot_id).cloned() {
                                        let mut dup = prev;
                                        dup["deduplicated"] = Value::Bool(true);
                                        ("200 OK", serde_json::json!({ "code": 0, "data": dup }))
                                    } else {
                                        let is_baseline = map.is_empty();
                                        let res = serde_json::json!({
                                            "snapshotId": snap.snapshot_id,
                                            "deduplicated": false,
                                            "isBaseline": is_baseline,
                                            "hasChanges": false,
                                            "changeSummary": if is_baseline { "首次采集建立资产基线" } else { "" },
                                            "addedCount": 0,
                                            "removedCount": 0,
                                            "modifiedCount": 0
                                        });
                                        map.insert(snap.snapshot_id.clone(), res.clone());
                                        recv.lock().unwrap().push(snap);
                                        ("200 OK", serde_json::json!({ "code": 0, "data": res }))
                                    }
                                }
                            } else {
                                (
                                    "400 Bad Request",
                                    serde_json::json!({ "code": 400, "message": "invalid snapshot json" }),
                                )
                            }
                        }
                        _ => (
                            "404 Not Found",
                            serde_json::json!({ "code": 404, "message": "not found" }),
                        ),
                    };

                    let payload = serde_json::to_vec(&resp_json).unwrap();
                    let raw_resp = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        payload.len()
                    );
                    let _ = tls.write_all(raw_resp.as_bytes()).await;
                    let _ = tls.write_all(&payload).await;
                    let _ = tls.shutdown().await;
                });
            }
        });

        let tmp = tempfile::tempdir().unwrap();
        let ca_path = tmp.path().join("ca.pem");
        std::fs::write(&ca_path, ca_cert.pem()).unwrap();
        let sock = tmp.path().join("rs-inv.sock");

        let daemon = Arc::new(
            Daemon::new(ServiceConfig {
                state_dir: tmp.path().join("state"),
                ipc_addr: sock.to_string_lossy().to_string(),
                ca_cert_path: String::new(),
                version: "0.1.0-qa".into(),
                core_name: "rust".into(),
                gui_name: "cpui".into(),
                access_policy: AccessPolicy::default(),
                machine_origin: None,
                disable_discovery: true,
                external_weylus_addr: None,
            })
            .unwrap(),
        );
        let srv = Arc::clone(&daemon);
        let ipc_task = tokio::spawn(async move {
            let _ = srv.serve().await;
        });
        tokio::time::sleep(std::time::Duration::from_millis(60)).await;

        let addr = sock.to_string_lossy().to_string();

        // 1. Pre-enrollment report_inventory MUST fail with not_enrolled.
        let pre_err = tokio::task::spawn_blocking({
            let addr = addr.clone();
            move || {
                ipc::call_sync::<Value, crate::enroll_client::InventoryIngestResponse>(
                    &addr,
                    ipc::METHOD_REPORT_INVENTORY,
                    Some(&serde_json::json!({ "snapshotId": "rs-pre" })),
                )
            }
        })
        .await
        .unwrap();
        assert!(pre_err.unwrap_err().to_string().contains("not_enrolled"));

        // 2. Enroll via IPC over verified TLS.
        let enroll_status: PublicStatus = tokio::task::spawn_blocking({
            let addr = addr.clone();
            let server_url = server_url.clone();
            let ca_str = ca_path.to_string_lossy().to_string();
            move || {
                ipc::call_sync::<Value, PublicStatus>(
                    &addr,
                    ipc::METHOD_ENROLL,
                    Some(&serde_json::json!({
                        "serverUrl": server_url,
                        "caCertPath": ca_str,
                        "enrollmentToken": "tok-rs-inv",
                        "deviceName": "rs-inv-node",
                        "devicePassword": "RsQaPass#2026"
                    })),
                )
            }
        })
        .await
        .unwrap()
        .unwrap();
        assert!(enroll_status.enrolled);
        assert_eq!(enroll_status.device_id, 88);

        // 3. Report inventory baseline via IPC.
        let res1: crate::enroll_client::InventoryIngestResponse = tokio::task::spawn_blocking({
            let addr = addr.clone();
            move || {
                ipc::call_sync::<Value, crate::enroll_client::InventoryIngestResponse>(
                    &addr,
                    ipc::METHOD_REPORT_INVENTORY,
                    Some(
                        &serde_json::json!({ "snapshotId": "rs-ipc-snap-01", "trigger": "manual" }),
                    ),
                )
            }
        })
        .await
        .unwrap()
        .unwrap();
        assert!(res1.is_baseline);
        assert!(!res1.deduplicated);
        assert_eq!(res1.snapshot_id, "rs-ipc-snap-01");

        // 4. Retry same snapshotId -> deduplicated=true.
        let res_dup: crate::enroll_client::InventoryIngestResponse = tokio::task::spawn_blocking({
            let addr = addr.clone();
            move || {
                ipc::call_sync::<Value, crate::enroll_client::InventoryIngestResponse>(
                    &addr,
                    ipc::METHOD_REPORT_INVENTORY,
                    Some(
                        &serde_json::json!({ "snapshotId": "rs-ipc-snap-01", "trigger": "manual" }),
                    ),
                )
            }
        })
        .await
        .unwrap()
        .unwrap();
        assert!(res_dup.deduplicated);
        assert!(res_dup.is_baseline);

        // 5. Verify uploaded snapshot payload metadata & schema.
        let snaps = received_snaps.lock().unwrap();
        assert_eq!(snaps.len(), 1);
        assert_eq!(snaps[0].schema_version, crate::inventory::SCHEMA_VERSION);
        assert_eq!(snaps[0].client_core, "rust");
        assert_eq!(snaps[0].client_gui, "cpui");
        assert_eq!(snaps[0].client_version, "0.1.0-qa");

        ipc_task.abort();
        srv_task.abort();
    }
}
