use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::num::NonZeroU32;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, Context, Result};
use base64::Engine;
use chrono::Utc;
use ring::pbkdf2;
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use uuid::{Uuid, Variant, Version};

pub const STATE_SCHEMA_VERSION: u32 = 1;
pub const MAX_OFFLINE_DIAGNOSTICS: usize = 500;
pub const MAX_PASSWORD_FAILURES: u32 = 5;
pub const PASSWORD_LOCK_SECS: u64 = 300;
const PBKDF2_ITERS: u32 = 210_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticEvent {
    pub event_id: String,
    pub level: String,
    pub category: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata: Option<Map<String, Value>>,
    pub occurred_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ChatAttachmentRecord {
    pub id: u64,
    #[serde(default)]
    pub file_name: String,
    #[serde(default)]
    pub mime_type: String,
    #[serde(default)]
    pub size_bytes: i64,
    #[serde(default)]
    pub is_image: bool,
    #[serde(default)]
    pub client_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessageRecord {
    pub id: u64,
    #[serde(default)]
    pub direction: String,
    #[serde(default)]
    pub msg_type: String,
    #[serde(default)]
    pub sender_type: String,
    #[serde(default)]
    pub sender_name: String,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub level: String,
    #[serde(default)]
    pub require_ack: bool,
    #[serde(default)]
    pub delivery_state: String,
    #[serde(default)]
    pub attachment: Option<ChatAttachmentRecord>,
    #[serde(default)]
    pub support_status: String,
    #[serde(default)]
    pub support_kind: String,
    #[serde(default)]
    pub handler_name: String,
    #[serde(default)]
    pub reject_reason: String,
    #[serde(default)]
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MachineState {
    pub schema_version: u32,
    pub device_uuid: String,
    #[serde(default)]
    pub server_url: String,
    #[serde(default)]
    pub ca_cert_path: String,
    #[serde(default)]
    pub enrolled: bool,
    #[serde(default)]
    pub binding_state: String,
    #[serde(default)]
    pub device_id: u64,
    #[serde(default)]
    pub device_name: String,
    #[serde(default)]
    pub location: String,
    #[serde(default)]
    pub profile_version: i32,
    #[serde(default)]
    pub profile_values: Map<String, Value>,
    #[serde(default)]
    pub device_credential: String,
    #[serde(default)]
    pub device_password_hash: String,
    #[serde(default)]
    pub last_error: String,
    #[serde(default)]
    pub last_diag_upload_at: String,
    #[serde(default)]
    pub pending_diagnostics: Vec<DiagnosticEvent>,
    #[serde(default)]
    pub chat_messages: Vec<ChatMessageRecord>,
    #[serde(default)]
    pub chat_unread_count: usize,
    #[serde(default)]
    pub updated_at: String,
}

/// Safe public view returned over IPC; never contains credentials or password hashes.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicStatus {
    pub device_uuid: String,
    pub server_url: String,
    pub ca_cert_path: String,
    pub enrolled: bool,
    pub binding_state: String,
    pub online: bool,
    pub management_connected: bool,
    pub udp_available: bool,
    pub device_id: u64,
    pub device_name: String,
    pub location: String,
    pub profile_version: i32,
    pub profile_values: Map<String, Value>,
    pub has_device_password: bool,
    pub last_error: String,
    pub last_diag_upload_at: String,
    pub pending_diag_count: usize,
    pub core: String,
    pub gui: String,
}

struct GuardedState {
    data: MachineState,
    fail_count: u32,
    locked_until: Option<Instant>,
}

pub struct StateStore {
    dir: PathBuf,
    state_path: PathBuf,
    inner: Mutex<GuardedState>,
    chat_changed: tokio::sync::watch::Sender<()>,
    state_changed: tokio::sync::watch::Sender<()>,
}

impl StateStore {
    /// Opens or atomically initializes machine state under an OS file lock.
    /// Corrupt files or non-v4 UUIDs fail loudly without silent regeneration.
    pub fn open(dir: impl AsRef<Path>) -> Result<Self> {
        let dir = dir.as_ref().to_path_buf();
        fs::create_dir_all(&dir).with_context(|| format!("create state dir {}", dir.display()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
        }

        let lock_path = dir.join("machine-state.lock");
        let lock_file = OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .open(&lock_path)?;
        #[cfg(unix)]
        {
            use std::os::unix::io::AsRawFd;
            let rc = unsafe { libc::flock(lock_file.as_raw_fd(), libc::LOCK_EX) };
            if rc != 0 {
                bail!("failed to acquire machine state lock");
            }
        }

        let state_path = dir.join("machine-state.json");
        let data = if !state_path.exists() {
            let uuid = Uuid::new_v4();
            validate_uuid_v4(&uuid.to_string())?;
            let fresh = MachineState {
                schema_version: STATE_SCHEMA_VERSION,
                device_uuid: uuid.to_string(),
                server_url: String::new(),
                ca_cert_path: String::new(),
                enrolled: false,
                binding_state: "unregistered".to_string(),
                device_id: 0,
                device_name: String::new(),
                location: String::new(),
                profile_version: 0,
                profile_values: Map::new(),
                device_credential: String::new(),
                device_password_hash: String::new(),
                last_error: String::new(),
                last_diag_upload_at: String::new(),
                pending_diagnostics: Vec::new(),
                chat_messages: Vec::new(),
                chat_unread_count: 0,
                updated_at: Utc::now().to_rfc3339(),
            };
            atomic_write_state(&dir, &state_path, &fresh)?;
            fresh
        } else {
            let raw = fs::read_to_string(&state_path)
                .with_context(|| format!("read {}", state_path.display()))?;
            let mut loaded: MachineState = serde_json::from_str(&raw)
                .map_err(|e| anyhow!("corrupt machine state JSON: {e}"))?;
            if loaded.schema_version != STATE_SCHEMA_VERSION {
                bail!(
                    "corrupt machine state: unsupported schema version {}",
                    loaded.schema_version
                );
            }
            validate_uuid_v4(&loaded.device_uuid)
                .map_err(|e| anyhow!("corrupt machine state UUID: {e}"))?;
            if loaded.binding_state.is_empty() {
                loaded.binding_state = if loaded.enrolled {
                    "enrolled".to_string()
                } else {
                    "unregistered".to_string()
                };
            }
            loaded
        };

        drop(lock_file);
        Ok(Self {
            dir,
            state_path,
            chat_changed: tokio::sync::watch::channel(()).0,
            state_changed: tokio::sync::watch::channel(()).0,
            inner: Mutex::new(GuardedState {
                data,
                fail_count: 0,
                locked_until: None,
            }),
        })
    }

    pub fn snapshot(&self) -> MachineState {
        self.inner.lock().unwrap().data.clone()
    }

    pub fn subscribe_chat(&self) -> tokio::sync::watch::Receiver<()> {
        self.chat_changed.subscribe()
    }

    pub fn subscribe_state(&self) -> tokio::sync::watch::Receiver<()> {
        self.state_changed.subscribe()
    }

    pub fn notify_state_changed(&self) {
        self.state_changed.send_replace(());
    }

    fn write_state_locked(&self, data: &MachineState) -> Result<()> {
        atomic_write_state(&self.dir, &self.state_path, data)?;
        self.notify_state_changed();
        Ok(())
    }

    fn write_chat_locked(&self, data: &MachineState) -> Result<()> {
        atomic_write_state(&self.dir, &self.state_path, data)?;
        self.chat_changed.send_replace(());
        Ok(())
    }

    pub fn chat_snapshot(&self) -> (Vec<ChatMessageRecord>, usize) {
        let g = self.inner.lock().unwrap();
        (g.data.chat_messages.clone(), g.data.chat_unread_count)
    }

    pub fn append_chat_message(&self, msg: ChatMessageRecord, count_unread: bool) -> Result<()> {
        let mut g = self.inner.lock().unwrap();
        if msg.id > 0 {
            if let Some(existing) = g.data.chat_messages.iter_mut().find(|m| m.id == msg.id) {
                let acknowledged = existing.delivery_state == "acked" || existing.delivery_state == "read";
                let previous_state = existing.delivery_state.clone();
                *existing = msg;
                if acknowledged {
                    existing.delivery_state = previous_state;
                }
                g.data.updated_at = Utc::now().to_rfc3339();
                return self.write_chat_locked(&g.data);
            }
        }
        g.data.chat_messages.push(msg);
        if g.data.chat_messages.len() > 200 {
            let overflow = g.data.chat_messages.len() - 200;
            g.data.chat_messages.drain(0..overflow);
        }
        if count_unread {
            g.data.chat_unread_count = g.data.chat_unread_count.saturating_add(1);
        }
        g.data.updated_at = Utc::now().to_rfc3339();
        self.write_chat_locked(&g.data)
    }

    pub fn update_support_status(&self, msg_id: u64, status: &str, handler: &str, reason: &str) -> Result<()> {
        let mut g = self.inner.lock().unwrap();
        let mut changed = false;
        for m in g.data.chat_messages.iter_mut().rev() {
            if (msg_id > 0 && m.id == msg_id)
                || (msg_id == 0 && m.msg_type == "support_request" && m.support_status == "pending")
            {
                m.support_status = status.to_string();
                if !handler.is_empty() {
                    m.handler_name = handler.to_string();
                }
                if !reason.is_empty() {
                    m.reject_reason = reason.to_string();
                }
                changed = true;
                if msg_id > 0 {
                    break;
                }
            }
        }
        if changed {
            g.data.updated_at = Utc::now().to_rfc3339();
            return self.write_chat_locked(&g.data);
        }
        Ok(())
    }

    pub fn mark_chat_acked(&self, msg_id: u64) -> Result<()> {
        let mut g = self.inner.lock().unwrap();
        if msg_id == 0 {
            g.data.chat_unread_count = 0;
        } else {
            if let Some(m) = g.data.chat_messages.iter_mut().find(|m| m.id == msg_id && m.direction == "s2c" && m.delivery_state != "acked" && m.delivery_state != "read") {
                m.delivery_state = "acked".to_string();
                g.data.chat_unread_count = g.data.chat_unread_count.saturating_sub(1);
            }
        }
        g.data.updated_at = Utc::now().to_rfc3339();
        self.write_chat_locked(&g.data)
    }

    pub fn clear_local_chat(&self) -> Result<()> {
        let mut g = self.inner.lock().unwrap();
        g.data.chat_messages.clear();
        g.data.chat_unread_count = 0;
        g.data.updated_at = Utc::now().to_rfc3339();
        self.write_chat_locked(&g.data)
    }

    pub fn public_status(&self, core: &str, gui: &str) -> PublicStatus {
        let st = self.snapshot();
        PublicStatus {
            device_uuid: st.device_uuid,
            server_url: st.server_url,
            ca_cert_path: st.ca_cert_path,
            enrolled: st.enrolled,
            binding_state: st.binding_state,
            online: false, // Never forged from enrollment alone
            management_connected: false,
            udp_available: false,
            device_id: st.device_id,
            device_name: st.device_name,
            location: st.location,
            profile_version: st.profile_version,
            profile_values: st.profile_values,
            has_device_password: !st.device_password_hash.is_empty(),
            last_error: st.last_error,
            last_diag_upload_at: st.last_diag_upload_at,
            pending_diag_count: st.pending_diagnostics.len(),
            core: core.to_string(),
            gui: gui.to_string(),
        }
    }

    pub fn set_device_password(&self, plain: &str) -> Result<()> {
        if plain.trim().len() < 6 {
            bail!("device password must be at least 6 characters");
        }
        let encoded = hash_password(plain)?;
        let mut g = self.inner.lock().unwrap();
        g.data.device_password_hash = encoded;
        g.fail_count = 0;
        g.locked_until = None;
        self.write_state_locked(&g.data)
    }

    pub fn verify_device_password(&self, plain: &str) -> Result<()> {
        let mut g = self.inner.lock().unwrap();
        if g.data.device_password_hash.is_empty() {
            bail!("device password is not set");
        }
        if let Some(until) = g.locked_until {
            if Instant::now() < until {
                bail!("too many failed device password attempts; rate limited");
            }
        }
        if verify_password_hash(&g.data.device_password_hash, plain) {
            g.fail_count = 0;
            g.locked_until = None;
            return Ok(());
        }
        g.fail_count += 1;
        if g.fail_count >= MAX_PASSWORD_FAILURES {
            g.locked_until = Some(Instant::now() + Duration::from_secs(PASSWORD_LOCK_SECS));
        }
        bail!("device password verification failed")
    }

    pub fn change_device_password(
        &self,
        old_plain: &str,
        new_plain: &str,
        confirm_plain: &str,
    ) -> Result<()> {
        if new_plain != confirm_plain {
            bail!("new password and confirmation do not match");
        }
        if new_plain.trim().len() < 6 {
            bail!("new device password must be at least 6 characters");
        }
        if old_plain == new_plain {
            bail!("new device password must differ from current password");
        }
        let mut g = self.inner.lock().unwrap();
        if g.data.device_password_hash.is_empty() {
            bail!("device password is not set");
        }
        if let Some(until) = g.locked_until {
            if Instant::now() < until {
                bail!("too many failed device password attempts; rate limited");
            }
        }
        if !verify_password_hash(&g.data.device_password_hash, old_plain) {
            g.fail_count += 1;
            if g.fail_count >= MAX_PASSWORD_FAILURES {
                g.locked_until = Some(Instant::now() + Duration::from_secs(PASSWORD_LOCK_SECS));
            }
            bail!("device password verification failed");
        }
        let encoded = hash_password(new_plain)?;
        g.data.device_password_hash = encoded;
        g.fail_count = 0;
        g.locked_until = None;
        self.write_state_locked(&g.data)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn save_enrollment(
        &self,
        server_url: &str,
        ca_cert_path: &str,
        device_id: u64,
        device_name: &str,
        location: &str,
        binding_state: &str,
        profile_version: i32,
        profile_values: Map<String, Value>,
        credential: &str,
        device_password: &str,
    ) -> Result<()> {
        if device_password.trim().len() < 6 {
            bail!("device password must be at least 6 characters");
        }
        let encoded = hash_password(device_password)?;
        let mut g = self.inner.lock().unwrap();
        g.data.server_url = server_url.trim().to_string();
        g.data.ca_cert_path = ca_cert_path.trim().to_string();
        g.data.enrolled = true;
        g.data.binding_state = binding_state.to_string();
        g.data.device_id = device_id;
        g.data.device_name = device_name.trim().to_string();
        g.data.location = location.trim().to_string();
        g.data.profile_version = profile_version;
        g.data.profile_values = profile_values;
        g.data.device_credential = credential.to_string();
        g.data.device_password_hash = encoded;
        g.data.last_error.clear();
        g.fail_count = 0;
        g.locked_until = None;
        self.write_state_locked(&g.data)
    }

    pub fn update_profile(
        &self,
        device_name: &str,
        location: &str,
        binding_state: &str,
        profile_version: i32,
        profile_values: Map<String, Value>,
    ) -> Result<()> {
        let mut g = self.inner.lock().unwrap();
        g.data.device_name = device_name.to_string();
        g.data.location = location.to_string();
        if !binding_state.is_empty() {
            g.data.binding_state = binding_state.to_string();
        }
        g.data.profile_version = profile_version;
        g.data.profile_values = profile_values;
        g.data.last_error.clear();
        self.write_state_locked(&g.data)
    }

    pub fn record_error(&self, msg: &str) -> Result<()> {
        let mut g = self.inner.lock().unwrap();
        g.data.last_error = msg.trim().to_string();
        self.write_state_locked(&g.data)
    }

    pub fn enqueue_diagnostic(
        &self,
        level: &str,
        category: &str,
        message: &str,
        metadata: Option<Map<String, Value>>,
    ) -> Result<DiagnosticEvent> {
        let ev = DiagnosticEvent {
            event_id: format!("evt_{}", Uuid::new_v4()),
            level: level.trim().to_ascii_lowercase(),
            category: category.trim().to_string(),
            message: message.trim().to_string(),
            metadata,
            occurred_at: Utc::now().to_rfc3339(),
        };
        let mut g = self.inner.lock().unwrap();
        g.data.pending_diagnostics.push(ev.clone());
        if g.data.pending_diagnostics.len() > MAX_OFFLINE_DIAGNOSTICS {
            let drain = g.data.pending_diagnostics.len() - MAX_OFFLINE_DIAGNOSTICS;
            g.data.pending_diagnostics.drain(0..drain);
        }
        self.write_state_locked(&g.data)?;
        Ok(ev)
    }

    pub fn ack_diagnostics(&self, acked_ids: &[String]) -> Result<()> {
        if acked_ids.is_empty() {
            return Ok(());
        }
        let set: HashSet<&str> = acked_ids.iter().map(|s| s.as_str()).collect();
        let mut g = self.inner.lock().unwrap();
        let mut next = g.data.clone();
        next.pending_diagnostics
            .retain(|ev| !set.contains(ev.event_id.as_str()));
        next.last_diag_upload_at = Utc::now().to_rfc3339();
        self.write_state_locked(&next)?;
        g.data = next;
        Ok(())
    }
}

pub fn validate_uuid_v4(raw: &str) -> Result<()> {
    let parsed = Uuid::parse_str(raw.trim())?;
    if parsed.get_version() != Some(Version::Random) || parsed.get_variant() != Variant::RFC4122 {
        bail!("UUID is not RFC 9562 v4");
    }
    Ok(())
}

fn hash_password(plain: &str) -> Result<String> {
    let rng = SystemRandom::new();
    let mut salt = [0u8; 16];
    rng.fill(&mut salt)
        .map_err(|_| anyhow!("OS CSPRNG failed"))?;
    let mut out = [0u8; 32];
    pbkdf2::derive(
        pbkdf2::PBKDF2_HMAC_SHA256,
        NonZeroU32::new(PBKDF2_ITERS).unwrap(),
        &salt,
        plain.as_bytes(),
        &mut out,
    );
    Ok(format!(
        "pbkdf2-sha256${PBKDF2_ITERS}${}${}",
        base64::engine::general_purpose::STANDARD_NO_PAD.encode(salt),
        base64::engine::general_purpose::STANDARD_NO_PAD.encode(out)
    ))
}

fn verify_password_hash(encoded: &str, plain: &str) -> bool {
    let parts: Vec<&str> = encoded.split('$').collect();
    if parts.len() != 4 || parts[0] != "pbkdf2-sha256" {
        return false;
    }
    let Ok(iters) = parts[1].parse::<u32>() else {
        return false;
    };
    let Some(nz) = NonZeroU32::new(iters) else {
        return false;
    };
    let Ok(salt) = base64::engine::general_purpose::STANDARD_NO_PAD.decode(parts[2]) else {
        return false;
    };
    let Ok(expected) = base64::engine::general_purpose::STANDARD_NO_PAD.decode(parts[3]) else {
        return false;
    };
    pbkdf2::verify(
        pbkdf2::PBKDF2_HMAC_SHA256,
        nz,
        &salt,
        plain.as_bytes(),
        &expected,
    )
    .is_ok()
}

fn atomic_write_state(dir: &Path, target: &Path, state: &MachineState) -> Result<()> {
    let mut copy = state.clone();
    copy.updated_at = Utc::now().to_rfc3339();
    let payload = serde_json::to_vec_pretty(&copy)?;
    let tmp_path = dir.join(format!(".machine-state-{}.tmp", Uuid::new_v4()));
    let mut f = File::create(&tmp_path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        f.set_permissions(fs::Permissions::from_mode(0o600))?;
    }
    f.write_all(&payload)?;
    f.sync_all()?;
    drop(f);
    fs::rename(&tmp_path, target)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::thread;

    #[test]
    fn uuid_concurrent_creation_and_corrupt_rejection() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = Arc::new(tmp.path().join("state"));
        let mut handles = Vec::new();
        for _ in 0..8 {
            let d = Arc::clone(&dir);
            handles.push(thread::spawn(move || {
                StateStore::open(&*d).unwrap().snapshot().device_uuid
            }));
        }
        let ids: Vec<String> = handles.into_iter().map(|h| h.join().unwrap()).collect();
        validate_uuid_v4(&ids[0]).unwrap();
        for id in &ids[1..] {
            assert_eq!(id, &ids[0]);
        }

        // Corrupt JSON must fail loudly.
        let corrupt = tmp.path().join("corrupt");
        fs::create_dir_all(&corrupt).unwrap();
        fs::write(corrupt.join("machine-state.json"), "{bad").unwrap();
        assert!(StateStore::open(&corrupt).is_err());
    }

    #[test]
    fn password_rate_limit_and_queue_ack() {
        let tmp = tempfile::tempdir().unwrap();
        let store = StateStore::open(tmp.path()).unwrap();
        store.set_device_password("RustDevice#2026").unwrap();
        store.verify_device_password("RustDevice#2026").unwrap();
        for _ in 0..MAX_PASSWORD_FAILURES {
            assert!(store.verify_device_password("bad-pass").is_err());
        }
        assert!(store.verify_device_password("RustDevice#2026").is_err());

        let e1 = store.enqueue_diagnostic("info", "test", "m1", None).unwrap();
        let e2 = store.enqueue_diagnostic("warn", "test", "m2", None).unwrap();
        store.ack_diagnostics(&[e1.event_id]).unwrap();
        let rem = store.snapshot().pending_diagnostics;
        assert_eq!(rem.len(), 1);
        assert_eq!(rem[0].event_id, e2.event_id);
    }

    #[test]
    fn change_password_invalidates_old_and_preserves_credential() {
        let tmp = tempfile::tempdir().unwrap();
        let store = StateStore::open(tmp.path()).unwrap();
        let orig_uuid = store.snapshot().device_uuid;
        store
            .save_enrollment(
                "https://127.0.0.1:8443",
                "",
                88,
                "rs-node",
                "lab",
                "enrolled",
                1,
                Map::new(),
                "rs-cred-intact",
                "OldPass#123",
            )
            .unwrap();

        assert!(store
            .change_device_password("OldPass#123", "NewPass#456", "Mismatch")
            .is_err());
        assert!(store
            .change_device_password("WrongOld", "NewPass#456", "NewPass#456")
            .is_err());

        store
            .change_device_password("OldPass#123", "NewPass#456", "NewPass#456")
            .unwrap();
        assert!(store.verify_device_password("OldPass#123").is_err());
        store.verify_device_password("NewPass#456").unwrap();

        let reopened = StateStore::open(tmp.path()).unwrap();
        let snap = reopened.snapshot();
        assert_eq!(snap.device_uuid, orig_uuid);
        assert_eq!(snap.device_id, 88);
        assert!(snap.enrolled);
        assert_eq!(snap.device_credential, "rs-cred-intact");
        reopened.verify_device_password("NewPass#456").unwrap();
    }
}
