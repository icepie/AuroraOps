use anyhow::Result;

#[cfg(target_os = "linux")]
mod linux {
    use std::{
        fs::{self, OpenOptions},
        io::Read,
        os::unix::fs::{MetadataExt, OpenOptionsExt},
        path::Path,
    };

    use anyhow::{bail, Context, Result};
    use serde::Deserialize;

    use crate::{
        ipc::AccessPolicy,
        service::{machine_origin, ServiceConfig},
    };

    const SETTINGS: &str = "/etc/auroraops-system";
    const STATE: &str = "/var/lib/auroraops-system-rs";
    const RUNTIME: &str = "/run/auroraops-system-rs";
    const LIMIT: u64 = 256 * 1024;

    #[derive(Default, Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Settings {
        #[serde(default)]
        approved_origin: String,
        #[serde(default)]
        operator_uid: u32,
    }

    fn trusted_dir(path: &Path, mode: u32) -> Result<()> {
        let metadata = fs::symlink_metadata(path)
            .with_context(|| format!("read system directory {}", path.display()))?;
        if !metadata.is_dir() || metadata.uid() != 0 || metadata.mode() & 0o7777 != mode {
            bail!("unsafe root-owned system directory {}", path.display());
        }
        Ok(())
    }

    fn settings(dir: &Path) -> Result<Settings> {
        if !dir.exists() {
            match fs::symlink_metadata(dir) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    return Ok(Settings::default())
                }
                _ => {}
            }
        }
        trusted_dir(dir, 0o700)?;
        let p = dir.join("settings.json");
        let file = match OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC)
            .open(p)
        {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Settings::default()),
            Err(e) => return Err(e).context("open administrator settings"),
        };
        let meta = file.metadata()?;
        if !meta.is_file() || meta.uid() != 0 || meta.mode() & 0o7777 != 0o600 || meta.len() > LIMIT
        {
            bail!("system settings must be a private, root-owned regular file");
        }
        let mut raw = Vec::new();
        file.take(LIMIT + 1).read_to_end(&mut raw)?;
        if raw.len() as u64 > LIMIT {
            bail!("oversized system settings");
        }
        let mut s: Settings =
            serde_json::from_slice(&raw).context("invalid Linux system settings")?;
        if s.operator_uid == u32::MAX {
            bail!("invalid operator UID");
        }
        if !s.approved_origin.is_empty() {
            s.approved_origin = machine_origin(&s.approved_origin)?;
        }
        Ok(s)
    }

    pub(super) fn config(version: &str) -> Result<ServiceConfig> {
        if unsafe { libc::geteuid() } != 0 {
            bail!("system-service must run as root on Linux");
        }
        trusted_dir(Path::new(STATE), 0o700)?;
        trusted_dir(Path::new(RUNTIME), 0o750)?;
        let s = settings(Path::new(SETTINGS))?;
        let mut access = AccessPolicy {
            require_same_uid: true,
            ..Default::default()
        };
        if s.operator_uid > 0 {
            access.allowed_read_uids = vec![s.operator_uid];
            access.allowed_write_uids = vec![0, s.operator_uid];
        }
        Ok(ServiceConfig {
            state_dir: STATE.into(),
            ipc_addr: format!("{RUNTIME}/service.sock"),
            ca_cert_path: String::new(),
            version: version.into(),
            core_name: "rust".into(),
            gui_name: "cpui".into(),
            access_policy: access,
            machine_origin: Some(s.approved_origin),
            disable_discovery: true,
            external_weylus_addr: None,
        })
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::os::unix::fs::{symlink, PermissionsExt};

        #[test]
        fn system_settings_only_root_owned_private_regular_files() {
            let tmp = tempfile::tempdir().unwrap();
            let root = tmp.path();
            fs::set_permissions(root, fs::Permissions::from_mode(0o700)).unwrap();
            let file = root.join("settings.json");
            fs::write(
                &file,
                br#"{"approvedOrigin":"https://LOCALHOST:443/","operatorUid":1000}"#,
            )
            .unwrap();
            fs::set_permissions(&file, fs::Permissions::from_mode(0o600)).unwrap();
            if unsafe { libc::geteuid() } != 0 {
                assert!(settings(root).is_err());
                assert!(config("fixture").is_err());
                return;
            }
            let valid = settings(root).unwrap();
            assert_eq!(valid.approved_origin, "https://localhost");
            assert_eq!(valid.operator_uid, 1000);
            fs::set_permissions(&file, fs::Permissions::from_mode(0o660)).unwrap();
            assert!(settings(root).is_err());
            let moved = root.join("other");
            fs::rename(&file, &moved).unwrap();
            symlink(moved, file).unwrap();
            assert!(settings(root).is_err());
        }
    }
}

pub fn config(version: &str) -> Result<crate::service::ServiceConfig> {
    #[cfg(target_os = "linux")]
    {
        linux::config(version)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = version;
        anyhow::bail!("system-service is Linux only");
    }
}
