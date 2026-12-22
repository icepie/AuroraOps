use std::fs;
use std::path::Path;
use std::time::Duration;

use anyhow::{anyhow, bail, Context, Result};
use reqwest::Certificate;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use url::Url;

use crate::inventory::Snapshot as InventorySnapshot;
use crate::state::DiagnosticEvent;

#[derive(Debug, Clone)]
pub struct EnrollClient {
    base_url: String,
    http: reqwest::Client,
}

#[derive(Debug, Deserialize)]
struct ApiEnvelope {
    code: i32,
    #[serde(default)]
    message: String,
    #[serde(default)]
    data: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerInfo {
    pub protocol_version: String,
    pub server_name: String,
    pub enrollment_required: bool,
    #[serde(default)]
    pub access_password_required: bool,
    pub udp_discovery_supported: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldDefinition {
    pub id: u64,
    pub field_key: String,
    pub label: String,
    #[serde(default)]
    pub description: String,
    pub field_type: String,
    pub required: bool,
    pub enabled: bool,
    #[serde(default)]
    pub sort: i32,
    #[serde(default)]
    pub template_version: i32,
    #[serde(default)]
    pub config_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnrollmentLocation {
    pub id: u64,
    pub label: String,
}

#[cfg(any(feature = "gui", test))]
pub fn enrollment_location_choices(locations: &[EnrollmentLocation]) -> Vec<(u64, String)> {
    use std::collections::{HashMap, HashSet};
    const UNBOUND: &str = "不绑定位置";
    let mut counts = HashMap::new();
    let mut ids = HashSet::new();
    let mut options = vec![(0, UNBOUND.to_string())];
    for location in locations {
        let label = location.label.trim();
        if options.len() >= 17 {
            break;
        }
        if location.id == 0
            || location.id > (1 << 53) - 1
            || label.is_empty()
            || !ids.insert(location.id)
        {
            continue;
        }
        *counts.entry(label).or_insert(0usize) += 1;
        options.push((location.id, label.to_string()));
    }
    for (id, label) in options.iter_mut().skip(1) {
        if label == UNBOUND || counts.get(label.as_str()).copied().unwrap_or(0) > 1 {
            *label = format!("{label}（编号 {id}）");
        }
    }
    options
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SchemaResponse {
    #[serde(default)]
    pub locations: Vec<EnrollmentLocation>,
    pub protocol_version: String,
    pub server_name: String,
    pub template_version: i32,
    #[serde(default)]
    pub location_hint: String,
    #[serde(default)]
    pub fields: Vec<FieldDefinition>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegisterRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub location_id: Option<u64>,
    pub enrollment_token: String,
    pub device_uuid: String,
    pub device_name: String,
    pub location: String,
    pub hostname: String,
    pub ip: String,
    pub mac_address: String,
    pub os_name: String,
    pub architecture: String,
    pub kernel_version: String,
    pub client_version: String,
    pub client_core: String,
    pub client_gui: String,
    pub profile_values: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegisterResponse {
    #[serde(default)]
    pub location: Option<String>,
    pub device_id: u64,
    pub device_uuid: String,
    pub binding_state: String,
    pub online: bool,
    pub profile_version: i32,
    #[serde(default)]
    pub profile_values: Map<String, Value>,
    pub device_credential: String,
    #[serde(default)]
    pub enrolled_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileResponse {
    pub device_id: u64,
    pub device_uuid: String,
    pub device_name: String,
    #[serde(default)]
    pub location: String,
    pub binding_state: String,
    pub online: bool,
    pub profile_version: i32,
    #[serde(default)]
    pub profile_values: Map<String, Value>,
    #[serde(default)]
    pub fields: Vec<FieldDefinition>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProfileRequest {
    pub device_name: String,
    pub location: String,
    pub expected_version: i32,
    pub profile_values: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StageImageResponse {
    pub file_id: String,
    pub content_type: String,
    pub width: i32,
    pub height: i32,
    pub size_bytes: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatAttachmentResponse {
    pub id: u64,
    pub file_name: String,
    pub mime_type: String,
    pub size_bytes: i64,
    pub is_image: bool,
    pub admin_url: String,
    pub client_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticIngestResponse {
    pub acked_ids: Vec<String>,
    pub accepted: i32,
    pub deduplicated: i32,
    pub rejected: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InventoryIngestResponse {
    pub snapshot_id: String,
    pub deduplicated: bool,
    pub is_baseline: bool,
    pub has_changes: bool,
    #[serde(default)]
    pub change_summary: String,
    pub added_count: i32,
    pub removed_count: i32,
    pub modified_count: i32,
}

impl EnrollClient {
    /// Builds a strictly TLS-verified HTTPS client.
    /// Plaintext HTTP and invalid certificate bypasses are strictly forbidden.
    pub fn new(server_url: &str, ca_cert_path: Option<&str>) -> Result<Self> {
        Self::new_with_policy(server_url, ca_cert_path, false, false)
    }

    pub fn new_machine(server_url: &str) -> Result<Self> {
        Self::new_with_policy(server_url, None, true, true)
    }

    pub fn new_for_diagnostics(server_url: &str, ca_cert_path: Option<&str>) -> Result<Self> {
        Self::new_with_policy(server_url, ca_cert_path, false, true)
    }

    fn new_with_policy(
        server_url: &str,
        ca_cert_path: Option<&str>,
        machine: bool,
        no_redirects: bool,
    ) -> Result<Self> {
        let trimmed = server_url.trim().trim_end_matches('/').to_string();
        let parsed = Url::parse(&trimmed).with_context(|| format!("invalid URL {trimmed}"))?;
        let scheme = parsed.scheme();
        if machine {
            if scheme != "https" || parsed.host_str().is_none() {
                bail!("server URL must use https:// with a valid host");
            }
        } else if (scheme != "https" && scheme != "http") || parsed.host_str().is_none() {
            bail!("server URL must use http:// or https:// with a valid host");
        }

        let mut builder = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .min_tls_version(reqwest::tls::Version::TLS_1_2)
            .danger_accept_invalid_certs(false);

        if no_redirects {
            builder = builder.redirect(reqwest::redirect::Policy::none());
        }
        if machine {
            builder = builder.no_proxy();
        }
        if matches!(
            parsed.host_str(),
            Some("127.0.0.1" | "localhost" | "[::1]" | "::1")
        ) {
            builder = builder.no_proxy();
        }

        if let Some(path) = ca_cert_path.map(str::trim).filter(|p| !p.is_empty()) {
            let pem = fs::read(path).with_context(|| format!("read CA bundle {path}"))?;
            let cert = Certificate::from_pem(&pem)
                .with_context(|| format!("parse PEM certificate {path}"))?;
            builder = builder.add_root_certificate(cert);
        }

        let http = builder.build().context("build HTTPS client")?;
        Ok(Self {
            base_url: trimmed,
            http,
        })
    }

    pub async fn probe_server(&self) -> Result<ServerInfo> {
        let resp = self
            .http
            .get(format!("{}/api/v1/client/server-info", self.base_url))
            .send()
            .await?;
        decode_envelope(resp).await
    }

    pub async fn fetch_schema(&self, enrollment_token: &str) -> Result<SchemaResponse> {
        let resp = self
            .http
            .post(format!("{}/api/v1/client/enrollment/schema", self.base_url))
            .json(&serde_json::json!({ "enrollmentToken": enrollment_token.trim() }))
            .send()
            .await?;
        decode_envelope(resp).await
    }

    pub async fn stage_image(
        &self,
        enrollment_token: Option<&str>,
        device_uuid: &str,
        device_credential: &str,
        field_key: &str,
        file_path: &Path,
    ) -> Result<StageImageResponse> {
        let file_bytes =
            fs::read(file_path).with_context(|| format!("read image {}", file_path.display()))?;
        let filename = file_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("upload.png");
        let boundary = format!("----AuroraOpsBoundary{}", uuid::Uuid::new_v4().simple());
        let mut body = Vec::with_capacity(file_bytes.len() + 512);
        body.extend_from_slice(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"fieldKey\"\r\n\r\n{field_key}\r\n"
            )
            .as_bytes(),
        );
        body.extend_from_slice(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{filename}\"\r\nContent-Type: application/octet-stream\r\n\r\n"
            )
            .as_bytes(),
        );
        body.extend_from_slice(&file_bytes);
        body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

        let mut req = self
            .http
            .post(format!("{}/api/v1/client/enrollment/images", self.base_url))
            .header(
                reqwest::header::CONTENT_TYPE,
                format!("multipart/form-data; boundary={boundary}"),
            )
            .body(body);
        if let Some(tok) = enrollment_token.map(str::trim).filter(|s| !s.is_empty()) {
            req = req.header("X-Enrollment-Token", tok);
        } else {
            req = req
                .header("X-Device-UUID", device_uuid)
                .header("X-Device-Credential", device_credential);
        }
        decode_envelope(req.send().await?).await
    }

    pub async fn upload_chat_bytes(
        &self,
        device_uuid: &str,
        device_credential: &str,
        filename: &str,
        bytes: &[u8],
    ) -> Result<ChatAttachmentResponse> {
        let boundary = format!("----AuroraOpsChat{}", uuid::Uuid::new_v4().simple());
        let clean_name = Path::new(filename)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("attachment.bin")
            .replace(['"', '\r', '\n'], "_");
        let mut body = Vec::with_capacity(bytes.len() + 256);
        body.extend_from_slice(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{clean_name}\"\r\nContent-Type: application/octet-stream\r\n\r\n"
            )
            .as_bytes(),
        );
        body.extend_from_slice(bytes);
        body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
        let req = self
            .http
            .post(format!("{}/api/v1/client/chat/upload", self.base_url))
            .header("Content-Type", format!("multipart/form-data; boundary={boundary}"))
            .header("X-Device-UUID", device_uuid)
            .header("Authorization", format!("Bearer {device_credential}"))
            .body(body);
        decode_envelope(req.send().await?).await
    }

    pub async fn download_chat_attachment(
        &self,
        device_uuid: &str,
        device_credential: &str,
        attachment_id: u64,
        dest_path: &Path,
    ) -> Result<usize> {
        let resp = self
            .http
            .get(format!(
                "{}/api/v1/client/chat/attachment/{attachment_id}",
                self.base_url
            ))
            .header("X-Device-UUID", device_uuid)
            .header("Authorization", format!("Bearer {device_credential}"))
            .send()
            .await?;
        if !resp.status().is_success() {
            anyhow::bail!("download failed: HTTP {}", resp.status());
        }
        let bytes = resp.bytes().await?;
        if let Some(parent) = dest_path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(dest_path, &bytes)?;
        Ok(bytes.len())
    }

    pub async fn download_public_to_file(
        &self,
        path_or_url: &str,
        dest_path: &Path,
    ) -> Result<Vec<u8>> {
        let url = if path_or_url.starts_with("http://") || path_or_url.starts_with("https://") {
            path_or_url.to_string()
        } else {
            format!(
                "{}/{}",
                self.base_url.trim_end_matches('/'),
                path_or_url.trim_start_matches('/')
            )
        };
        let resp = self.http.get(url).send().await?;
        if !resp.status().is_success() {
            anyhow::bail!("download failed: HTTP {}", resp.status());
        }
        let bytes = resp.bytes().await?;
        if let Some(parent) = dest_path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(dest_path, &bytes)?;
        Ok(bytes.to_vec())
    }

    pub async fn register(&self, payload: &RegisterRequest) -> Result<RegisterResponse> {
        let resp = self
            .http
            .post(format!(
                "{}/api/v1/client/enrollment/register",
                self.base_url
            ))
            .json(payload)
            .send()
            .await?;
        decode_envelope(resp).await
    }

    pub async fn get_profile(
        &self,
        device_uuid: &str,
        device_credential: &str,
    ) -> Result<ProfileResponse> {
        let resp = self
            .http
            .get(format!("{}/api/v1/client/profile", self.base_url))
            .header("X-Device-UUID", device_uuid)
            .header("X-Device-Credential", device_credential)
            .send()
            .await?;
        decode_envelope(resp).await
    }

    pub async fn update_profile(
        &self,
        device_uuid: &str,
        device_credential: &str,
        payload: &UpdateProfileRequest,
    ) -> Result<ProfileResponse> {
        let resp = self
            .http
            .put(format!("{}/api/v1/client/profile", self.base_url))
            .header("X-Device-UUID", device_uuid)
            .header("X-Device-Credential", device_credential)
            .json(payload)
            .send()
            .await?;
        decode_envelope(resp).await
    }

    pub async fn upload_inventory(
        &self,
        device_uuid: &str,
        device_credential: &str,
        snapshot: &InventorySnapshot,
    ) -> Result<InventoryIngestResponse> {
        let resp = self
            .http
            .post(format!(
                "{}/api/v1/client/inventory/snapshots",
                self.base_url
            ))
            .header("X-Device-UUID", device_uuid)
            .header("X-Device-Credential", device_credential)
            .header("Idempotency-Key", &snapshot.snapshot_id)
            .json(snapshot)
            .send()
            .await?;
        decode_envelope(resp).await
    }

    pub async fn upload_diagnostics(
        &self,
        device_uuid: &str,
        device_credential: &str,
        events: &[DiagnosticEvent],
    ) -> Result<DiagnosticIngestResponse> {
        let resp = self
            .http
            .post(format!("{}/api/v1/client/diagnostics/logs", self.base_url))
            .header("X-Device-UUID", device_uuid)
            .header("X-Device-Credential", device_credential)
            .json(&serde_json::json!({ "events": events }))
            .send()
            .await?;
        decode_envelope(resp).await
    }
}

async fn decode_envelope<T: DeserializeOwned>(mut resp: reqwest::Response) -> Result<T> {
    let status = resp.status();
    const MAX_REPLY: usize = 4 * 1024 * 1024;
    let mut raw = Vec::new();
    while let Some(chunk) = resp.chunk().await? {
        if chunk.len() > MAX_REPLY - raw.len() {
            bail!("HTTPS response exceeded the size limit");
        }
        raw.extend_from_slice(&chunk);
    }
    let env: ApiEnvelope = serde_json::from_slice(&raw)
        .map_err(|e| anyhow!("http {}: invalid server JSON: {e}", status.as_u16()))?;
    if !status.is_success() || env.code != 0 {
        bail!(
            "server rejected request (http={} code={}): {}",
            status.as_u16(),
            env.code,
            env.message
        );
    }
    serde_json::from_value(env.data).context("decode server data payload")
}

#[cfg(test)]
mod enrollment_location_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn legacy_schema_has_no_locations_and_keeps_optional_unbound_choice() {
        let schema: SchemaResponse = serde_json::from_value(json!({
            "protocolVersion": "1", "serverName": "Legacy test", "templateVersion": 1,
            "locationHint": "rack note",
        }))
        .unwrap();
        assert_eq!(schema.location_hint, "rack note");
        assert_eq!(
            enrollment_location_choices(&schema.locations),
            vec![(0, "不绑定位置".to_owned())],
        );
    }

    #[test]
    fn only_scoped_valid_ids_become_choices_and_default_is_never_a_real_node() {
        let schema: SchemaResponse = serde_json::from_value(json!({
            "protocolVersion": "1", "serverName": "Scope test", "templateVersion": 1,
            "locations": [
                {"id": 0, "label": "invalid"},
                {"id": 43, "label": " Demo Room "},
                {"id": 44, "label": "Demo Room"},
                {"id": 44, "label": "duplicate id"},
                {"id": 45, "label": " "},
            ],
        }))
        .unwrap();
        assert_eq!(
            enrollment_location_choices(&schema.locations),
            vec![
                (0, "不绑定位置".to_owned()),
                (43, "Demo Room（编号 43）".to_owned()),
                (44, "Demo Room（编号 44）".to_owned()),
            ],
        );
    }
}
