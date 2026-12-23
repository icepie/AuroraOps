use anyhow::{anyhow, Result};
use ring::hmac;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

pub const MAX_FAILED_ATTEMPTS: u32 = 5;
pub const LOCKOUT_SECS: i64 = 300;
pub const DEFAULT_LEASE_TTL_SECS: i64 = 600;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TamperPolicy {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_totp_mode")]
    pub totp_mode: String,
    #[serde(default)]
    pub totp_secret_b32: String,
    #[serde(default)]
    pub emergency_code_hash: String,
    #[serde(default = "default_true")]
    pub immutable_files: bool,
    #[serde(default = "default_window_steps")]
    pub window_steps: i64,
    #[serde(default)]
    pub updated_at: i64,
    #[serde(default)]
    pub failed_attempts: u32,
    #[serde(default)]
    pub locked_until: i64,
}

fn default_totp_mode() -> String {
    "org".to_string()
}
fn default_true() -> bool {
    true
}
fn default_window_steps() -> i64 {
    1
}

impl Default for TamperPolicy {
    fn default() -> Self {
        Self {
            enabled: false,
            totp_mode: default_totp_mode(),
            totp_secret_b32: String::new(),
            emergency_code_hash: String::new(),
            immutable_files: true,
            window_steps: 1,
            updated_at: 0,
            failed_attempts: 0,
            locked_until: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TamperLease {
    pub action: String,
    pub nonce: String,
    pub expires_at: i64,
    #[serde(default)]
    pub reason: String,
}

pub fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

pub fn default_state_dir() -> PathBuf {
    if let Ok(env) = std::env::var("AURORAOPS_TAMPER_DIR") {
        let trimmed = env.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    #[cfg(windows)]
    {
        PathBuf::from(r"C:\ProgramData\AuroraOps\service-state")
    }
    #[cfg(not(windows))]
    {
        for c in [
            "/var/lib/auroraops-system-rs",
            "/var/lib/auroraops-system",
            "/var/lib/auroraops",
        ] {
            if Path::new(c).is_dir() {
                return PathBuf::from(c);
            }
        }
        PathBuf::from("/var/lib/auroraops-system-rs")
    }
}

fn policy_path(dir: &Path) -> PathBuf {
    dir.join("tamper.json")
}

fn lease_path(dir: &Path) -> PathBuf {
    dir.join("uninstall.lease")
}

pub fn load_policy(dir: &Path) -> Result<TamperPolicy> {
    let p = policy_path(dir);
    if !p.exists() {
        return Ok(TamperPolicy::default());
    }
    let raw = fs::read_to_string(&p)?;
    let mut pol: TamperPolicy = serde_json::from_str(&raw)?;
    if pol.window_steps <= 0 {
        pol.window_steps = 1;
    }
    Ok(pol)
}

pub fn save_policy(dir: &Path, pol: &TamperPolicy) -> Result<()> {
    fs::create_dir_all(dir)?;
    let p = policy_path(dir);
    let _ = set_file_immutable(&p, false);
    let raw = serde_json::to_string_pretty(pol)?;
    fs::write(&p, raw)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&p, fs::Permissions::from_mode(0o600));
    }
    if pol.enabled && pol.immutable_files {
        let _ = set_file_immutable(&p, true);
    }
    Ok(())
}

pub fn write_lease(dir: &Path, lease: &TamperLease) -> Result<()> {
    fs::create_dir_all(dir)?;
    let p = lease_path(dir);
    let raw = serde_json::to_string_pretty(lease)?;
    fs::write(&p, raw)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&p, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

pub fn has_valid_lease(dir: &Path, now: i64) -> bool {
    let p = lease_path(dir);
    let Ok(raw) = fs::read_to_string(&p) else {
        return false;
    };
    let Ok(lease) = serde_json::from_str::<TamperLease>(&raw) else {
        return false;
    };
    lease.expires_at > now
}

fn decode_base32_nopad(input: &str) -> Option<Vec<u8>> {
    let cleaned: String = input
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '=')
        .map(|c| c.to_ascii_uppercase())
        .collect();
    if cleaned.is_empty() {
        return None;
    }
    let mut out = Vec::with_capacity(cleaned.len() * 5 / 8);
    let mut buffer: u32 = 0;
    let mut bits_left: u32 = 0;
    for ch in cleaned.bytes() {
        let val = match ch {
            b'A'..=b'Z' => (ch - b'A') as u32,
            b'2'..=b'7' => (ch - b'2' + 26) as u32,
            _ => return None,
        };
        buffer = (buffer << 5) | val;
        bits_left += 5;
        if bits_left >= 8 {
            bits_left -= 8;
            out.push(((buffer >> bits_left) & 0xff) as u8);
        }
    }
    Some(out)
}

fn hotp_sha1(key: &[u8], counter: u64) -> String {
    let k = hmac::Key::new(hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY, key);
    let tag = hmac::sign(&k, &counter.to_be_bytes());
    let sum = tag.as_ref();
    let off = (sum[sum.len() - 1] & 0x0f) as usize;
    let bin = ((sum[off] as u32 & 0x7f) << 24)
        | ((sum[off + 1] as u32) << 16)
        | ((sum[off + 2] as u32) << 8)
        | (sum[off + 3] as u32);
    format!("{:06}", bin % 1_000_000)
}

pub fn verify_totp(secret_b32: &str, code: &str, now: i64, window_steps: i64) -> bool {
    let code = code.trim();
    if code.len() != 6 || !code.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    let Some(key) = decode_base32_nopad(secret_b32) else {
        return false;
    };
    let w = window_steps.clamp(0, 3);
    let base_counter = now / 30;
    for delta in -w..=w {
        let c = base_counter + delta;
        if c < 0 {
            continue;
        }
        let expected = hotp_sha1(&key, c as u64);
        if constant_time_eq(expected.as_bytes(), code.as_bytes()) {
            return true;
        }
    }
    false
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn verify_code_and_issue_lease(dir: &Path, code: &str, now: i64) -> Result<()> {
    let mut pol = load_policy(dir)?;
    if !pol.enabled {
        return Ok(());
    }
    if pol.locked_until > now {
        return Err(anyhow!(
            "卸载码输错次数过多，已锁定 {} 秒",
            pol.locked_until - now
        ));
    }
    let ok = verify_totp(&pol.totp_secret_b32, code, now, pol.window_steps);
    if !ok {
        pol.failed_attempts += 1;
        if pol.failed_attempts >= MAX_FAILED_ATTEMPTS {
            pol.locked_until = now + LOCKOUT_SECS;
            pol.failed_attempts = 0;
        }
        let _ = save_policy(dir, &pol);
        return Err(anyhow!("2FA 动态码校验失败"));
    }
    pol.failed_attempts = 0;
    pol.locked_until = 0;
    let _ = save_policy(dir, &pol);

    write_lease(
        dir,
        &TamperLease {
            action: "unlock".into(),
            nonce: format!("local-{}", now),
            expires_at: now + DEFAULT_LEASE_TTL_SECS,
            reason: "local-2fa-verified".into(),
        },
    )?;
    release_all_immutable(dir);
    Ok(())
}

pub fn check_uninstall_allowed(dir: &Path, now: i64) -> Result<()> {
    let pol = load_policy(dir)?;
    if !pol.enabled {
        return Ok(());
    }
    if has_valid_lease(dir, now) {
        release_all_immutable(dir);
        return Ok(());
    }
    if let Ok(env_code) = std::env::var("AURORAOPS_UNINSTALL_CODE") {
        let trimmed = env_code.trim();
        if !trimmed.is_empty() {
            return verify_code_and_issue_lease(dir, trimmed, now);
        }
    }
    Err(anyhow!(
        "AuroraOps 防卸载保护已开启：请通过控制台解除保护，或提供 6 位 2FA 动态码（AURORAOPS_UNINSTALL_CODE）"
    ))
}

#[cfg(target_os = "linux")]
pub fn set_file_immutable(path: &Path, enable: bool) -> Result<()> {
    use std::os::unix::io::AsRawFd;
    const FS_IOC_GETFLAGS: libc::c_ulong = 0x8008_6601;
    const FS_IOC_SETFLAGS: libc::c_ulong = 0x4008_6602;
    const FS_IMMUTABLE_FL: libc::c_int = 0x0000_0010;

    let Ok(f) = fs::File::open(path) else {
        return Ok(());
    };
    let mut flags: libc::c_int = 0;
    let rc = unsafe { libc::ioctl(f.as_raw_fd(), FS_IOC_GETFLAGS as _, &mut flags) };
    if rc != 0 {
        return Ok(());
    }
    if enable {
        flags |= FS_IMMUTABLE_FL;
    } else {
        flags &= !FS_IMMUTABLE_FL;
    }
    let _ = unsafe { libc::ioctl(f.as_raw_fd(), FS_IOC_SETFLAGS as _, &flags) };
    Ok(())
}

#[cfg(not(target_os = "linux"))]
pub fn set_file_immutable(_path: &Path, _enable: bool) -> Result<()> {
    Ok(())
}

pub fn protected_paths(dir: &Path) -> Vec<PathBuf> {
    let mut v = vec![
        PathBuf::from("/usr/local/bin/auroraops-client-rs"),
        PathBuf::from("/usr/libexec/auroraops/client"),
        PathBuf::from("/usr/libexec/auroraops/service"),
        PathBuf::from("/etc/systemd/system/auroraops-agent.service"),
        PathBuf::from("/usr/lib/systemd/system/auroraops-client.service"),
    ];
    v.push(policy_path(dir));
    v
}

pub fn apply_all_immutable(dir: &Path) {
    for p in protected_paths(dir) {
        let _ = set_file_immutable(&p, true);
    }
}

pub fn release_all_immutable(dir: &Path) {
    for p in protected_paths(dir) {
        let _ = set_file_immutable(&p, false);
    }
}

pub fn launch_detached_self_uninstall(dir: &Path, purge_data: bool) -> Result<()> {
    release_all_immutable(dir);

    #[cfg(windows)]
    {
        let purge = if purge_data {
            r#" & rmdir /S /Q "C:\ProgramData\AuroraOps""#
        } else {
            ""
        };
        let script = format!(
            "ping 127.0.0.1 -n 3 >nul & sc stop AuroraOpsAgent >nul 2>&1 & sc delete AuroraOpsAgent >nul 2>&1{}",
            purge
        );
        Command::new("cmd")
            .args(["/C", "start", "/B", "", "cmd", "/C", &script])
            .spawn()?;
        return Ok(());
    }

    #[cfg(not(windows))]
    {
        let mut steps = vec![
            "sleep 2".to_string(),
            "systemctl stop auroraops-agent.service auroraops-client.service 2>/dev/null || true"
                .to_string(),
            "systemctl disable auroraops-agent.service auroraops-client.service 2>/dev/null || true"
                .to_string(),
        ];
        if purge_data {
            steps.push(
                "(dpkg --purge auroraops-client-rs auroraops-client 2>/dev/null || rpm -e auroraops-client-rs auroraops-client 2>/dev/null || true)"
                    .to_string(),
            );
            steps.push(
                "rm -rf /var/lib/auroraops-system-rs /var/lib/auroraops-system /var/lib/auroraops /etc/auroraops"
                    .to_string(),
            );
        } else {
            steps.push(
                "(dpkg -r auroraops-client-rs auroraops-client 2>/dev/null || rpm -e auroraops-client-rs auroraops-client 2>/dev/null || true)"
                    .to_string(),
            );
        }
        steps.push(
            "rm -f /usr/local/bin/auroraops-client-rs /etc/systemd/system/auroraops-agent.service /etc/xdg/autostart/auroraops-client.desktop"
                .to_string(),
        );
        steps.push("systemctl daemon-reload 2>/dev/null || true".to_string());
        let shell_cmd = steps.join("; ");

        if Command::new("systemd-run")
            .args([
                "--unit=auroraops-self-uninstall",
                "--collect",
                "/bin/sh",
                "-c",
                &shell_cmd,
            ])
            .spawn()
            .is_ok()
        {
            return Ok(());
        }
        Command::new("/bin/sh")
            .args([
                "-c",
                &format!("nohup /bin/sh -c '{}' >/dev/null 2>&1 &", shell_cmd.replace('\'', "'\"'\"'")),
            ])
            .spawn()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn totp_verify_lease_and_lockout() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let secret = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
        let now = 1_700_000_010_i64;

        let pol = TamperPolicy {
            enabled: true,
            totp_mode: "org".into(),
            totp_secret_b32: secret.into(),
            immutable_files: false,
            window_steps: 1,
            ..Default::default()
        };
        save_policy(dir, &pol).unwrap();

        assert!(check_uninstall_allowed(dir, now).is_err());

        for _ in 0..MAX_FAILED_ATTEMPTS {
            assert!(verify_code_and_issue_lease(dir, "000000", now).is_err());
        }
        let key = decode_base32_nopad(secret).unwrap();
        let valid_now = hotp_sha1(&key, (now / 30) as u64);
        assert!(verify_code_and_issue_lease(dir, &valid_now, now).is_err());

        let after_lock = now + LOCKOUT_SECS + 5;
        let valid_after = hotp_sha1(&key, (after_lock / 30) as u64);
        assert!(verify_code_and_issue_lease(dir, &valid_after, after_lock).is_ok());
        assert!(check_uninstall_allowed(dir, after_lock + 60).is_ok());
        assert!(check_uninstall_allowed(dir, after_lock + DEFAULT_LEASE_TTL_SECS + 10).is_err());
    }
}
