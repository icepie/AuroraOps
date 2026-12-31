//! Platform-exclusive management operations per OS family:
//! - Kylin (银河麒麟): activation, kysec, native `com.kylin.kysdk.devicesec` peripheral controls, `ksc_devctl.xml` whitelist, APT sources
//! - UOS (统信 UOS): activation, developer mode, peripheral control adapter slot (`udev/sysfs`), APT sources
//! - Windows: OS version, native registry peripheral controls (`USBSTOR` / `StorageDevicePolicies`), extensible adapter slots
//! - Linux (generic): distro/kernel info, `udev/sysfs` peripheral rule status, APT sources

use std::fs;
use std::path::Path;
use std::process::Command;

use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::peripheral_control::{
    parse_ksc_devctl_whitelist_xml, WhitelistEntry, KSC_DEVCTL_XML_PATHS, UDEV_RULE_PATH,
};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct KylinDeviceSecItem {
    pub target: String,
    pub label: String,
    pub description: String,
    pub enabled: Option<bool>,
    pub supported: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct KylinDeviceSecSnapshot {
    pub available: bool,
    pub daemon: String,
    pub items: Vec<KylinDeviceSecItem>,
    pub ksc_whitelist: Vec<WhitelistEntry>,
    pub udev_rule_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct KylinPlatformInfo {
    pub os_pretty: String,
    pub activation_status: String,
    pub activation_detail: String,
    pub kysec_status: String,
    pub kysec_raw: String,
    pub apt_sources: String,
    pub device_sec: KylinDeviceSecSnapshot,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UosPlatformInfo {
    pub os_pretty: String,
    pub activation_status: String,
    pub activation_detail: String,
    pub developer_mode: bool,
    pub apt_sources: String,
    pub peripheral_engine: String,
    pub udev_rule_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WindowsPlatformInfo {
    pub os_pretty: String,
    pub usb_storage_mode: String, // "allow" | "read_only" | "block" | "unknown"
    pub usbstor_start: Option<u32>,
    pub write_protect: Option<u32>,
    pub peripheral_engine: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LinuxPlatformInfo {
    pub os_pretty: String,
    pub kernel: String,
    pub peripheral_engine: String,
    pub udev_rule_active: bool,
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
        "windows.info" => Ok(serde_json::to_value(collect_windows_info())?),
        "linux.info" => Ok(serde_json::to_value(collect_linux_info())?),
        "kylin.kysec_set" => {
            let mode = payload
                .get("mode")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let (msg, reboot_required) = set_kylin_kysec_mode(mode)?;
            Ok(json!({ "ok": true, "message": msg, "rebootRequired": reboot_required }))
        }
        "kylin.devicesec_set" => {
            let target = payload
                .get("target")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let enabled = payload
                .get("enabled")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let msg = set_kylin_devicesec(target, enabled)?;
            Ok(json!({ "ok": true, "message": msg }))
        }
        "windows.peripheral_set" => {
            let target = payload
                .get("target")
                .and_then(Value::as_str)
                .unwrap_or("usb_storage")
                .trim();
            let mode = payload
                .get("mode")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let msg = set_windows_peripheral(target, mode)?;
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
            Ok(json!({
                "ok": true,
                "message": "APT 软件源已更新（原文件已备份至 sources.list.auroraops.bak）",
                "output": output
            }))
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
    raw.lines()
        .next()
        .unwrap_or("未检测到 kysec")
        .trim()
        .to_string()
}

fn load_ksc_whitelist() -> Vec<WhitelistEntry> {
    for p in KSC_DEVCTL_XML_PATHS {
        if let Ok(xml) = fs::read_to_string(p) {
            return parse_ksc_devctl_whitelist_xml(&xml);
        }
    }
    Vec::new()
}

/// Maps an allowlisted Kylin `kysdk-devicesec` target key to `(dbus_path, dbus_interface, get_method, set_method, label, desc)`.
pub fn kylin_devicesec_spec(
    target: &str,
) -> Option<(
    &'static str,
    &'static str,
    &'static str,
    &'static str,
    &'static str,
    &'static str,
)> {
    match target.trim().to_ascii_lowercase().as_str() {
        "phone" => Some((
            "/com/kylin/kysdk/devicesec/phone",
            "com.kylin.kysdk.devicesec.phone",
            "GetStatus",
            "SetStatus",
            "手机 / MTP 便携设备",
            "控制安卓/iOS 手机 MTP/PTP 与 USB 数据传输",
        )),
        "printer_usb" => Some((
            "/com/kylin/kysdk/devicesec/printer",
            "com.kylin.kysdk.devicesec.printer",
            "GetUsbStatus",
            "SetUsbStatus",
            "USB 打印机",
            "控制本机直连 USB 打印机接口接入",
        )),
        "printer_all" => Some((
            "/com/kylin/kysdk/devicesec/printer",
            "com.kylin.kysdk.devicesec.printer",
            "GetStatus",
            "SetStatus",
            "全部打印服务",
            "控制本机所有打印（含 USB 与网络打印机）",
        )),
        "cdrom" => Some((
            "/com/kylin/kysdk/devicesec/cdrom",
            "com.kylin.kysdk.devicesec.cdrom",
            "GetStatus",
            "SetStatus",
            "光驱 / 刻录机",
            "控制内置与外置光驱介质读写",
        )),
        "bluetooth" => Some((
            "/com/kylin/kysdk/devicesec/bluetooth",
            "com.kylin.kysdk.devicesec.bluetooth",
            "GetStatus",
            "SetStatus",
            "蓝牙设备",
            "控制本机蓝牙适配器与外设配对连接",
        )),
        "wifi" => Some((
            "/com/kylin/kysdk/devicesec/wlan/wifi",
            "com.kylin.kysdk.devicesec.wlan.wifi",
            "GetStatus",
            "SetStatus",
            "无线网卡 (Wi-Fi)",
            "控制无线 Wi-Fi 客户端连接能力",
        )),
        "ap" => Some((
            "/com/kylin/kysdk/devicesec/wlan/ap",
            "com.kylin.kysdk.devicesec.wlan.ap",
            "GetStatus",
            "SetStatus",
            "无线热点 (AP)",
            "控制终端对外开启无线热点共享",
        )),
        _ => None,
    }
}

const KYLIN_DEVICESEC_TARGETS: &[&str] = &[
    "phone",
    "printer_usb",
    "printer_all",
    "cdrom",
    "bluetooth",
    "wifi",
    "ap",
];

/// Interprets a D-Bus `GetStatus` / `GetUsbStatus` return value from `com.kylin.kysdk.devicesec`.
///
/// On Kylin V10 SP1, `wlan/wifi` and `wlan/ap` ship with empty policy files under
/// `/etc/kysdk/kysdk-security/device/wlan/{wifi,ap}/status` until first configured,
/// causing `GetStatus()` to return `-1` ("unset / default allow") rather than an error.
/// Only an actual D-Bus failure (`None`) means the interface is unavailable on this host.
pub fn interpret_kylin_devicesec_status(status: Option<i32>) -> (bool, Option<bool>) {
    match status {
        Some(1) => (true, Some(true)),
        Some(0) => (true, Some(false)),
        Some(-1) => (true, Some(true)),
        _ => (false, None),
    }
}

fn collect_kylin_devicesec_snapshot() -> KylinDeviceSecSnapshot {
    let ksc_whitelist = load_ksc_whitelist();
    let udev_rule_active = Path::new(UDEV_RULE_PATH).exists();

    #[cfg(target_os = "linux")]
    {
        let conn = zbus::blocking::Connection::system().ok();
        let mut items = Vec::with_capacity(KYLIN_DEVICESEC_TARGETS.len());
        let mut any_ok = false;

        for &target in KYLIN_DEVICESEC_TARGETS {
            let Some((path, iface, get_method, _, label, desc)) = kylin_devicesec_spec(target)
            else {
                continue;
            };
            let raw_status = conn.as_ref().and_then(|c| {
                let reply = c
                    .call_method(
                        Some("com.kylin.kysdk.devicesec"),
                        path,
                        Some(iface),
                        get_method,
                        &(),
                    )
                    .ok()?;
                reply.body().deserialize::<i32>().ok()
            });
            let (supported, enabled) = interpret_kylin_devicesec_status(raw_status);
            if supported {
                any_ok = true;
            }
            items.push(KylinDeviceSecItem {
                target: target.into(),
                label: label.into(),
                description: desc.into(),
                enabled,
                supported,
            });
        }

        KylinDeviceSecSnapshot {
            available: any_ok,
            daemon: "com.kylin.kysdk.devicesec".into(),
            items,
            ksc_whitelist,
            udev_rule_active,
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        KylinDeviceSecSnapshot {
            available: false,
            daemon: "com.kylin.kysdk.devicesec".into(),
            items: Vec::new(),
            ksc_whitelist,
            udev_rule_active,
        }
    }
}

fn set_kylin_devicesec(target: &str, enabled: bool) -> Result<String> {
    let Some((path, iface, _, set_method, label, _)) = kylin_devicesec_spec(target) else {
        bail!("不支持的麒麟外设控制项「{target}」");
    };
    #[cfg(target_os = "linux")]
    {
        let conn = zbus::blocking::Connection::system()
            .map_err(|e| anyhow::anyhow!("连接系统 D-Bus 失败: {e}"))?;
        let val: i32 = if enabled { 1 } else { 0 };
        let reply = conn
            .call_method(
                Some("com.kylin.kysdk.devicesec"),
                path,
                Some(iface),
                set_method,
                &(val,),
            )
            .map_err(|e| anyhow::anyhow!("调用 com.kylin.kysdk.devicesec.{set_method} 失败: {e}"))?;
        let ret: i32 = reply
            .body()
            .deserialize()
            .map_err(|e| anyhow::anyhow!("解析 kysdk-devicesec 返回值失败: {e}"))?;
        if ret != 0 {
            bail!("kysdk-devicesec 返回错误码 {ret}（请确认已以 root 运行且麒麟安全服务正常）");
        }
        let action_label = if enabled { "已允许" } else { "已拦截禁用" };
        Ok(format!("麒麟原生外设管控：{label} {action_label}"))
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (path, iface, set_method, label, enabled);
        bail!("kysdk-devicesec 仅支持在银河麒麟 Linux 系统上执行")
    }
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
            (
                "未知".to_string(),
                "未检测到 kylin_activation_check 或 /etc/.kyinfo".to_string(),
            )
        };

    let (kysec_status, kysec_raw) = if let Some((_, out)) = run_cmd_capture("getstatus", &[]) {
        (parse_kysec_summary(&out), out)
    } else {
        ("未安装 kysec".to_string(), String::new())
    };

    let apt_sources = read_text_bounded("/etc/apt/sources.list", 32 * 1024);
    let device_sec = collect_kylin_devicesec_snapshot();

    KylinPlatformInfo {
        os_pretty,
        activation_status,
        activation_detail,
        kysec_status,
        kysec_raw,
        apt_sources,
        device_sec,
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
            let status =
                if ok && (out.contains("已激活") || out.to_ascii_lowercase().contains("activated")) {
                    "已激活".to_string()
                } else {
                    "未激活 / 试用".to_string()
                };
            (status, out)
        } else {
            ("未知".to_string(), os_ver)
        };

    let dev_mode_raw = read_text_bounded("/var/lib/deepin/developer-mode/enabled", 64);
    let developer_mode =
        dev_mode_raw.trim() == "1" || dev_mode_raw.trim().eq_ignore_ascii_case("true");
    let apt_sources = read_text_bounded("/etc/apt/sources.list", 32 * 1024);

    UosPlatformInfo {
        os_pretty,
        activation_status,
        activation_detail,
        developer_mode,
        apt_sources,
        peripheral_engine: "udev+sysfs（UOS 安全中心原生接口待实机适配）".into(),
        udev_rule_active: Path::new(UDEV_RULE_PATH).exists(),
    }
}

fn collect_linux_info() -> LinuxPlatformInfo {
    let os_rel = read_text_bounded("/etc/os-release", 8192);
    let os_pretty = parse_os_pretty(&os_rel);
    let kernel = run_cmd_capture("uname", &["-r"])
        .map(|(_, s)| s)
        .unwrap_or_default();
    let apt_sources = read_text_bounded("/etc/apt/sources.list", 32 * 1024);
    LinuxPlatformInfo {
        os_pretty,
        kernel,
        peripheral_engine: "udev+sysfs".into(),
        udev_rule_active: Path::new(UDEV_RULE_PATH).exists(),
        apt_sources,
    }
}

pub fn parse_reg_dword_output(raw: &str, value_name: &str) -> Option<u32> {
    let needle = value_name.to_ascii_lowercase();
    for line in raw.lines() {
        let lower = line.to_ascii_lowercase();
        if !lower.contains(&needle) || !lower.contains("reg_dword") {
            continue;
        }
        if let Some(tok) = line.split_whitespace().last() {
            if let Some(hex) = tok.strip_prefix("0x").or_else(|| tok.strip_prefix("0X")) {
                if let Ok(v) = u32::from_str_radix(hex, 16) {
                    return Some(v);
                }
            } else if let Ok(v) = tok.parse::<u32>() {
                return Some(v);
            }
        }
    }
    None
}

pub fn derive_windows_usb_mode(usbstor_start: Option<u32>, write_protect: Option<u32>) -> String {
    if usbstor_start == Some(4) {
        return "block".into();
    }
    if write_protect == Some(1) {
        return "read_only".into();
    }
    if usbstor_start.is_some() || write_protect.is_some() {
        return "allow".into();
    }
    "unknown".into()
}

fn collect_windows_info() -> WindowsPlatformInfo {
    #[cfg(target_os = "windows")]
    {
        let os_pretty = sysinfo::System::long_os_version().unwrap_or_else(|| "Windows".into());
        let usbstor_start = run_cmd_capture(
            "reg",
            &[
                "query",
                r"HKLM\SYSTEM\CurrentControlSet\Services\USBSTOR",
                "/v",
                "Start",
            ],
        )
        .and_then(|(_, out)| parse_reg_dword_output(&out, "Start"));
        let write_protect = run_cmd_capture(
            "reg",
            &[
                "query",
                r"HKLM\SYSTEM\CurrentControlSet\Control\StorageDevicePolicies",
                "/v",
                "WriteProtect",
            ],
        )
        .and_then(|(_, out)| parse_reg_dword_output(&out, "WriteProtect"));
        let usb_storage_mode = derive_windows_usb_mode(usbstor_start, write_protect);
        WindowsPlatformInfo {
            os_pretty,
            usb_storage_mode,
            usbstor_start,
            write_protect,
            peripheral_engine: "windows_registry".into(),
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        WindowsPlatformInfo {
            os_pretty: String::new(),
            usb_storage_mode: "unknown".into(),
            usbstor_start: None,
            write_protect: None,
            peripheral_engine: "windows_registry".into(),
        }
    }
}

pub fn validate_windows_usb_mode(mode: &str) -> Result<&'static str> {
    match mode.trim().to_ascii_lowercase().as_str() {
        "allow" | "audit_only" => Ok("allow"),
        "read_only" => Ok("read_only"),
        "block" | "block_all" => Ok("block"),
        other => bail!("非法的 Windows 外设模式「{other}」，仅支持 allow / read_only / block"),
    }
}

fn set_windows_peripheral(target: &str, mode: &str) -> Result<String> {
    if !target.eq_ignore_ascii_case("usb_storage") {
        bail!("Windows 专属外设管控当前已适配 usb_storage（其余外设项待逐项适配）");
    }
    let valid = validate_windows_usb_mode(mode)?;
    #[cfg(target_os = "windows")]
    {
        let reg_set = |key: &str, name: &str, val: u32| -> Result<()> {
            let status = Command::new("reg")
                .args([
                    "add",
                    key,
                    "/v",
                    name,
                    "/t",
                    "REG_DWORD",
                    "/d",
                    &val.to_string(),
                    "/f",
                ])
                .status()?;
            if !status.success() {
                bail!("写入注册表 {key}\\{name} 失败（需要管理员/SYSTEM 权限）");
            }
            Ok(())
        };
        match valid {
            "block" => {
                reg_set(r"HKLM\SYSTEM\CurrentControlSet\Services\USBSTOR", "Start", 4)?;
                Ok("Windows 原生外设管控：已通过 USBSTOR 禁用 U 盘存储".into())
            }
            "read_only" => {
                reg_set(r"HKLM\SYSTEM\CurrentControlSet\Services\USBSTOR", "Start", 3)?;
                reg_set(
                    r"HKLM\SYSTEM\CurrentControlSet\Control\StorageDevicePolicies",
                    "WriteProtect",
                    1,
                )?;
                Ok("Windows 原生外设管控：已将 U 盘存储设为只读模式".into())
            }
            _ => {
                reg_set(r"HKLM\SYSTEM\CurrentControlSet\Services\USBSTOR", "Start", 3)?;
                reg_set(
                    r"HKLM\SYSTEM\CurrentControlSet\Control\StorageDevicePolicies",
                    "WriteProtect",
                    0,
                )?;
                Ok("Windows 原生外设管控：已恢复 U 盘存储正常读写".into())
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = valid;
        bail!("windows.peripheral_set 仅支持在 Windows 终端上执行")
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

fn set_kylin_kysec_mode(mode: &str) -> Result<(String, bool)> {
    let valid = validate_kysec_mode(mode)?;
    #[cfg(target_os = "linux")]
    {
        use anyhow::Context;
        let is_disabled = run_cmd_capture("getstatus", &[])
            .map(|(_, s)| s.to_ascii_lowercase().contains("kysec status: disabled"))
            .unwrap_or(false);

        let args: Vec<&str> = match valid {
            "off" => vec!["disable"],
            "softmode" => {
                if is_disabled {
                    vec!["softmode"]
                } else {
                    vec!["softmode", "-p"]
                }
            }
            "warning" => {
                if is_disabled {
                    bail!("当前 KySec 处于 disabled 状态，无法直接设置 exectl warning；请先切换为 normal 并重启终端恢复 KySec");
                }
                vec!["-f", "exectl", "warning", "-p"]
            }
            _ => {
                if is_disabled {
                    vec!["enable"]
                } else {
                    vec!["enable", "-p"]
                }
            }
        };

        let out = Command::new("setstatus")
            .args(&args)
            .output()
            .context("执行 setstatus 失败（请确认当前为银河麒麟系统且具备 root 权限）")?;
        let combined = format!(
            "{}\n{}",
            String::from_utf8_lossy(&out.stdout).trim(),
            String::from_utf8_lossy(&out.stderr).trim()
        )
        .trim()
        .to_string();
        let lower = combined.to_ascii_lowercase();
        let needs_reboot = lower.contains("need to reboot") || lower.contains("reboot system");

        if !out.status.success() && !needs_reboot {
            bail!("setstatus 执行失败: {}", combined);
        }
        if needs_reboot {
            return Ok((
                format!(
                    "已写入 KySec 开机配置（{valid}）：因终端当前 KySec 为 disabled，内核保护需重启终端后生效"
                ),
                true,
            ));
        }
        Ok((format!("已将麒麟安全中心 kysec 切换为 {valid} 模式"), false))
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
        use anyhow::Context;
        let out = Command::new("apt-get")
            .args(["update"])
            .output()
            .context("执行 apt-get update 失败")?;
        let stdout = String::from_utf8_lossy(&out.stdout);
        let stderr = String::from_utf8_lossy(&out.stderr);
        if !out.status.success() {
            bail!("apt-get update 失败: {}", stderr.trim());
        }
        Ok(format!("{}\n{}", stdout.trim(), stderr.trim())
            .trim()
            .to_string())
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
        use anyhow::Context;
        let target = "/etc/apt/sources.list";
        let backup = "/etc/apt/sources.list.auroraops.bak";
        if fs::metadata(target).is_ok() {
            let _ = fs::copy(target, backup);
        }
        fs::write(target, content)
            .context("写入 /etc/apt/sources.list 失败（需要 root 权限）")?;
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

    #[test]
    fn validates_kylin_devicesec_targets_and_windows_registry_parsing() {
        assert!(kylin_devicesec_spec("phone").is_some());
        assert!(kylin_devicesec_spec("printer_usb").is_some());
        assert!(kylin_devicesec_spec("wifi").is_some());
        assert!(kylin_devicesec_spec("ap").is_some());
        assert!(kylin_devicesec_spec("unknown_dev").is_none());

        assert_eq!(interpret_kylin_devicesec_status(Some(1)), (true, Some(true)));
        assert_eq!(interpret_kylin_devicesec_status(Some(0)), (true, Some(false)));
        assert_eq!(interpret_kylin_devicesec_status(Some(-1)), (true, Some(true)));
        assert_eq!(interpret_kylin_devicesec_status(None), (false, None));

        let reg_out = "HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Services\\USBSTOR\n    Start    REG_DWORD    0x4\n";
        assert_eq!(parse_reg_dword_output(reg_out, "Start"), Some(4));
        assert_eq!(derive_windows_usb_mode(Some(4), Some(0)), "block");
        assert_eq!(derive_windows_usb_mode(Some(3), Some(1)), "read_only");
        assert_eq!(derive_windows_usb_mode(Some(3), Some(0)), "allow");
        assert_eq!(validate_windows_usb_mode("read_only").unwrap(), "read_only");
        assert!(validate_windows_usb_mode("evil").is_err());
    }
}
