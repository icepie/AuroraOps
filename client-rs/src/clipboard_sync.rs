//! Clipboard write-receipt echo suppression and on-demand file offer/pull store.

use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

const RECEIPT_TTL: Duration = Duration::from_secs(5);
const OFFER_TTL: Duration = Duration::from_secs(300);
const MAX_PULL_BYTES: u64 = 32 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardFileEntry {
    pub name: String,
    pub size: u64,
    #[serde(default)]
    pub is_dir: bool,
}

struct OfferRecord {
    created_at: Instant,
    files: HashMap<String, PathBuf>,
}

/// Prevents A->B->A clipboard sync echo loops and tracks on-demand file offers.
#[derive(Default)]
pub struct ClipboardGuard {
    last_write_hash: Option<(u64, Instant)>,
    offers: HashMap<String, OfferRecord>,
}

fn hash_text(text: &str) -> u64 {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    text.hash(&mut hasher);
    hasher.finish()
}

impl ClipboardGuard {
    pub fn record_remote_write(&mut self, text: &str, now: Instant) {
        self.last_write_hash = Some((hash_text(text), now + RECEIPT_TTL));
    }

    pub fn should_suppress_echo(&self, text: &str, now: Instant) -> bool {
        match self.last_write_hash {
            Some((h, expires)) if now <= expires => h == hash_text(text),
            _ => false,
        }
    }

    pub fn register_file_offer(
        &mut self,
        paths: &[PathBuf],
        now: Instant,
    ) -> Option<(String, Vec<ClipboardFileEntry>)> {
        self.prune_expired(now);
        let mut files = HashMap::new();
        let mut entries = Vec::new();
        for p in paths {
            let Ok(meta) = std::fs::metadata(p) else {
                continue;
            };
            let Some(name) = Path::new(p).file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if name.is_empty() || name == "." || name == ".." {
                continue;
            }
            files.insert(name.to_string(), p.clone());
            entries.push(ClipboardFileEntry {
                name: name.to_string(),
                size: meta.len(),
                is_dir: meta.is_dir(),
            });
        }
        if entries.is_empty() {
            return None;
        }
        let offer_id = uuid::Uuid::new_v4().simple().to_string();
        self.offers.insert(
            offer_id.clone(),
            OfferRecord {
                created_at: now,
                files,
            },
        );
        Some((offer_id, entries))
    }

    pub fn pull_offered_file(
        &mut self,
        offer_id: &str,
        name: &str,
        now: Instant,
    ) -> anyhow::Result<Vec<u8>> {
        self.prune_expired(now);
        let path = self
            .offers
            .get(offer_id)
            .and_then(|rec| rec.files.get(name))
            .cloned()
            .ok_or_else(|| anyhow::anyhow!("clipboard file offer not found"))?;
        let meta = std::fs::metadata(&path)?;
        if meta.is_dir() || meta.len() > MAX_PULL_BYTES {
            anyhow::bail!("clipboard file offer exceeds size limit or is directory");
        }
        Ok(std::fs::read(&path)?)
    }

    fn prune_expired(&mut self, now: Instant) {
        self.offers
            .retain(|_, rec| now.saturating_duration_since(rec.created_at) <= OFFER_TTL);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn guard_suppresses_echo_and_serves_offered_file_on_demand() {
        let mut guard = ClipboardGuard::default();
        let now = Instant::now();
        guard.record_remote_write("sync-payload", now);
        assert!(guard.should_suppress_echo("sync-payload", now + Duration::from_secs(1)));
        assert!(!guard.should_suppress_echo("other", now + Duration::from_secs(1)));
        assert!(!guard.should_suppress_echo("sync-payload", now + Duration::from_secs(6)));

        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("notes.txt");
        std::fs::write(&file, b"lazy-paste-data").unwrap();
        let (offer_id, entries) = guard.register_file_offer(&[file], now).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].name, "notes.txt");

        let pulled = guard
            .pull_offered_file(&offer_id, "notes.txt", now + Duration::from_secs(1))
            .unwrap();
        assert_eq!(pulled, b"lazy-paste-data");
        assert!(guard
            .pull_offered_file(&offer_id, "../secret", now + Duration::from_secs(1))
            .is_err());
    }
}
