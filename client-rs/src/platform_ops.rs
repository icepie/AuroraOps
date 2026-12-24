//! Platform-exclusive management operations for Kylin (银河麒麟) and UOS (统信 UOS).

use std::fs;
use std::process::Command;

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct KylinPlatformInfo {
    pub os_pretty: String,
    pub activation_status: String,
    pub activation_detail: String,
    pub kysec_status: String,
    pub kysec_raw: String,
    pub apt_sources: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UosPlatformInfo {
    pub os_pretty: String,
    pub activation_status: String,
    pub activation_detail: String,
    pub developer_mode: bool,
    pub apt_sources: String,
}

pub fn handle_platform_rpc(payload: &Value) -> Result<Value> {
    let action = payload
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    match action {
        "kylin.info" => Ok(serde_json::to_value(collect_kylin_info())?),
        "uos.info" => Ok(serde_json::to_value(collect_uos_info())?),
        "kylin.kysec_set" => {
            let mode = payload
                .get("mode")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let msg = set_kylin_kysec_mode(mode)?;
            Ok(json!({ "ok": true, "message": msg }))
        }
        "apt.update" => {
            let output = run_apt_update()?;
            Ok(json!({ "ok": true, "output": output }))
        }
        "apt.set_sources" => {
            let content = payload
                .get("content")
                .and_then(Value::as_str)
                .unwrap_or("");
            let run_update = payload
                .get("runUpdate")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let output = write_apt_sources(content, run_update)?;
            Ok(json!({ "ok": true, "message": "APT 软件源已更新（原文件已备份至 sources.list.auroraops.bak）", "output": output }))
        }
        other => bail!("不支持的平台专属操作: {other}"),
    }
}

fn read_text_bounded(path: &str, max_bytes: usize) -> String {
    match fs::read(path) {
        Ok(bytes) => {
            let slice = if bytes.len() > max_bytes {
                &bytes[..max_bytes]
            } else {
                &bytes[..]
            };
            String::from_utf8_lossy(slice).into_owned()
        }
        Err(_) => String::new(),
    }
}

fn run_cmd_capture(bin: &str, args: &[&str]) -> Option<(bool, String)> {
    let out = Command::new(bin).args(args).output().ok()?;
    let mut combined = String::from_utf8_lossy(&out.stdout).into_owned();
    let stderr = String::from_utf8_lossy(&out.stderr);
    if !stderr.trim().is_empty() {
        if !combined.trim().is_empty() {
            combined.push('\n');
        }
        combined.push_str(stderr.trim());
    }
    Some((out.status.success(), combined.trim().to_string()))
}

pub fn parse_os_pretty(os_release: &str) -> String {
    for line in os_release.lines() {
        if let Some(rest) = line.strip_prefix("PRETTY_NAME=") {
            return rest.trim().trim_matches('"').to_string();
        }
    }
    String::new()
}

pub fn parse_kysec_summary(raw: &str) -> String {
    for line in raw.lines() {
        let lower = line.to_ascii_lowercase();
        if lower.contains("kysec status") || lower.contains("安全状态") {
            return line.trim().to_string();
        }
    }
    raw.lines().next().unwrap_or("未检测到 kysec").trim().to_string()
}

fn collect_kylin_info() -> KylinPlatformInfo {
    let os_rel = read_text_bounded("/etc/os-release", 8192);
    let kylin_rel = read_text_bounded("/etc/kylin-release", 2048);
    let os_pretty = {
        let p = parse_os_pretty(&os_rel);
        if !p.is_empty() {
            p
        } else {
            kylin_rel.trim().to_string()
        }
    };

    let kyinfo = read_text_bounded("/etc/.kyinfo", 4096);
    let (activation_status, activation_detail) =
        if let Some((ok, out)) = run_cmd_capture("kylin_activation_check", &[]) {
            let status = if ok && !out.to_ascii_lowercase().contains("unactivated") {
                "已激活".to_string()
            } else {
                "未激活 / 试用".to_string()
            };
            (status, if out.is_empty() { kyinfo } else { out })
        } else if !kyinfo.trim().is_empty() {
            ("已检测到授权信息".to_string(), kyinfo)
        } else {
            ("未知".to_string(), "未检测到 kylin_activation_check 或 /etc/.kyinfo".to_string())
        };

    let (kysec_status, kysec_raw) = if let Some((_, out)) = run_cmd_capture("getstatus", &[]) {
        (parse_kysec_summary(&out), out)
    } else {
        ("未安装 kysec".to_string(), String::new())
    };

    let apt_sources = read_text_bounded("/etc/apt/sources.list", 32 * 1024);

    KylinPlatformInfo {
        os_pretty,
        activation_status,
        activation_detail,
        kysec_status,
        kysec_raw,
        apt_sources,
    }
}

fn collect_uos_info() -> UosPlatformInfo {
    let os_rel = read_text_bounded("/etc/os-release", 8192);
    let os_ver = read_text_bounded("/etc/os-version", 4096);
    let os_pretty = {
        let p = parse_os_pretty(&os_rel);
        if !p.is_empty() {
            p
        } else {
            os_ver.lines().next().unwrap_or("").trim().to_string()
        }
    };

    let (activation_status, activation_detail) =
        if let Some((ok, out)) = run_cmd_capture("uos-activator-cmd", &["--status"]) {
            let status = if ok && (out.contains("已激活") || out.to_ascii_lowercase().contains("activated")) {
                "已激活".to_string()
            } else {
                "未激活 / 试用".to_string()
            };
            (status, out)
        } else {
            ("未知".to_string(), os_ver)
        };

    let dev_mode_raw = read_text_bounded("/var/lib/deepin/developer-mode/enabled", 64);
    let developer_mode = dev_mode_raw.trim() == "1" || dev_mode_raw.trim().eq_ignore_ascii_case("true");
    let apt_sources = read_text_bounded("/etc/apt/sources.list", 32 * 1024);

    UosPlatformInfo {
        os_pretty,
        activation_status,
        activation_detail,
        developer_mode,
        apt_sources,
    }
}

pub fn validate_kysec_mode(mode: &str) -> Result<&'static str> {
    match mode.trim().to_ascii_lowercase().as_str() {
        "normal" => Ok("normal"),
        "softmode" => Ok("softmode"),
        "warning" => Ok("warning"),
        "off" | "disable" => Ok("off"),
        other => bail!("非法的 kysec 模式「{other}」，仅支持 normal / softmode / warning / off"),
    }
}

fn set_kylin_kysec_mode(mode: &str) -> Result<String> {
    let valid = validate_kysec_mode(mode)?;
    #[cfg(target_os = "linux")]
    {
        let args: &[&str] = match valid {
            "off" => &["disable"],
            "softmode" => &["softmode"],
            "warning" => &["warning"],
            _ => &["enable"],
        };
        let out = Command::new("setstatus")
            .args(args)
            .output()
            .context("执行 setstatus 失败（请确认当前为银河麒麟系统且具备 root 权限）")?;
        if !out.status.success() {
            bail!(
                "setstatus 执行失败: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            );
        }
        Ok(format!("已将麒麟安全中心 kysec 切换为 {valid} 模式"))
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = valid;
        bail!("kysec 仅支持在银河麒麟 Linux 系统上执行")
    }
}

fn run_apt_update() -> Result<String> {
    #[cfg(target_os = "linux")]
    {
        let out = Command::new("apt-get")
            .args(["update"])
            .output()
            .context("执行 apt-get update 失败")?;
        let stdout = String::from_utf8_lossy(&out.stdout);
        let stderr = String::from_utf8_lossy(&out.stderr);
        if !out.status.success() {
            bail!("apt-get update 失败: {}", stderr.trim());
        }
        Ok(format!("{}\n{}", stdout.trim(), stderr.trim()).trim().to_string())
    }
    #[cfg(not(target_os = "linux"))]
    {
        bail!("apt-get 仅支持在 Debian/Ubuntu/银河麒麟/统信 UOS 系统上执行")
    }
}

fn write_apt_sources(content: &str, run_update: bool) -> Result<String> {
    if content.len() > 64 * 1024 {
        bail!("sources.list 内容超过 64 KB 上限");
    }
    #[cfg(target_os = "linux")]
    {
        let target = "/etc/apt/sources.list";
        let backup = "/etc/apt/sources.list.auroraops.bak";
        if fs::metadata(target).is_ok() {
            let _ = fs::copy(target, backup);
        }
        fs::write(target, content).context("写入 /etc/apt/sources.list 失败（需要 root 权限）")?;
        if run_update {
            return run_apt_update();
        }
        Ok(String::new())
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = run_update;
        bail!("仅支持在 Linux/麒麟/UOS 系统修改 /etc/apt/sources.list")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_os_pretty_and_kysec_and_validates_modes() {
        assert_eq!(
            parse_os_pretty("NAME=\"Kylin\"\nPRETTY_NAME=\"Kylin Linux Desktop V10 (SP1)\"\n"),
            "Kylin Linux Desktop V10 (SP1)"
        );
        assert_eq!(
            parse_kysec_summary("KySec status: enabled\nexec control: warning"),
            "KySec status: enabled"
        );
        assert_eq!(validate_kysec_mode("softmode").unwrap(), "softmode");
        assert!(validate_kysec_mode("rm -rf /").is_err());
    }
}
