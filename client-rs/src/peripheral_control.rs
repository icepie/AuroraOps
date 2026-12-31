use std::path::Path;
use std::sync::{Arc, Mutex};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::inventory::UsbDeviceInfo;

pub const UDEV_RULE_PATH: &str = "/etc/udev/rules.d/90-auroraops-device-control.rules";
pub const KSC_DEVCTL_XML_PATHS: &[&str] = &[
    "/etc/kysec/devctl/ksc_devctl.xml",
    "/etc/kysec/devctl/devctl.xml",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeripheralRule {
    pub category: String,
    pub mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WhitelistEntry {
    #[serde(default)]
    pub id: u64,
    pub category: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub vid: String,
    #[serde(default)]
    pub pid: String,
    #[serde(default)]
    pub serial_no: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TempAllowEntry {
    #[serde(default)]
    pub id: u64,
    #[serde(default)]
    pub categories: Vec<String>,
    #[serde(default)]
    pub reason: String,
    pub expires_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EffectivePeripheralPolicy {
    #[serde(default)]
    pub device_id: u64,
    #[serde(default = "default_true")]
    pub prefer_kylin_ksc: bool,
    #[serde(default)]
    pub rules: Vec<PeripheralRule>,
    #[serde(default)]
    pub whitelist: Vec<WhitelistEntry>,
    #[serde(default)]
    pub temp_allow: Option<TempAllowEntry>,
    #[serde(default)]
    pub updated_at: i64,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PolicyApplyReceipt {
    pub engine: String,
    pub kylin_ksc_status: String,
    pub applied_rule_count: usize,
    pub error: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeripheralEventReport {
    pub action: String,
    pub category: String,
    pub display_name: String,
    pub vid: String,
    pub pid: String,
    pub serial_no: String,
    pub policy_mode: String,
    pub engine: String,
    pub message: String,
    pub occurred_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnforceDecision {
    Exempt,
    Allowed,
    TempAllowed,
    ReadOnly,
    Blocked,
}

/// Maps client USB `sub_category` to policy category IDs shared with server/web.
pub fn normalize_policy_category(sub_category: &str) -> &'static str {
    match sub_category.trim().to_ascii_lowercase().as_str() {
        "usb_storage" => "usb_storage",
        "mtp_ptp" => "mtp_ptp",
        "usb_network" => "usb_network",
        "printer" => "printer",
        "optical_drive" => "optical_drive",
        "bluetooth" | "wireless" => "bluetooth",
        "camera" | "audio" | "camera_audio" => "camera_audio",
        "hid" => "hid",
        "hub" => "hub",
        "smartcard" => "smartcard",
        _ => "usb_device",
    }
}

/// Hard-coded anti-brick exemptions: Root hubs, keyboards/mice (HID), and UKey/smartcards
/// are NEVER blocked by peripheral access policies.
pub fn is_hard_exempt(dev: &UsbDeviceInfo) -> bool {
    let vid = dev.vendor_id.trim().to_ascii_lowercase();
    let cls = dev.usb_class.trim().to_ascii_lowercase();
    let sub = dev.sub_category.trim().to_ascii_lowercase();
    vid == "1d6b"
        || matches!(cls.as_str(), "09" | "03" | "0b")
        || matches!(sub.as_str(), "hub" | "hid" | "smartcard")
}

pub fn matches_whitelist(dev: &UsbDeviceInfo, policy_cat: &str, wl: &[WhitelistEntry]) -> bool {
    let vid = dev.vendor_id.trim().to_ascii_lowercase();
    let pid = dev.product_id.trim().to_ascii_lowercase();
    let sn = dev.serial_no.trim().to_ascii_lowercase();

    for entry in wl {
        let ecat = entry.category.trim().to_ascii_lowercase();
        if !ecat.is_empty() && ecat != "all" && ecat != policy_cat {
            continue;
        }
        let evid = entry.vid.trim().to_ascii_lowercase();
        let epid = entry.pid.trim().to_ascii_lowercase();
        let esn = entry.serial_no.trim().to_ascii_lowercase();
        if evid.is_empty() && epid.is_empty() && esn.is_empty() {
            continue;
        }
        if !evid.is_empty() && evid != vid {
            continue;
        }
        if !epid.is_empty() && epid != pid {
            continue;
        }
        if !esn.is_empty() && esn != sn {
            continue;
        }
        return true;
    }
    false
}

pub fn is_temp_allowed(policy: &EffectivePeripheralPolicy, policy_cat: &str, now: DateTime<Utc>) -> bool {
    let Some(ta) = policy.temp_allow.as_ref() else {
        return false;
    };
    let Ok(exp) = DateTime::parse_from_rfc3339(ta.expires_at.trim()) else {
        return false;
    };
    if exp.with_timezone(&Utc) <= now {
        return false;
    }
    if ta.categories.is_empty() {
        return true;
    }
    ta.categories
        .iter()
        .any(|c| c.eq_ignore_ascii_case("all") || c.eq_ignore_ascii_case(policy_cat))
}

pub fn evaluate_device(
    policy: &EffectivePeripheralPolicy,
    dev: &UsbDeviceInfo,
    now: DateTime<Utc>,
) -> (EnforceDecision, &'static str, String) {
    let cat = normalize_policy_category(&dev.sub_category);
    if is_hard_exempt(dev) {
        return (EnforceDecision::Exempt, cat, "exempt".into());
    }
    let mode = policy
        .rules
        .iter()
        .find(|r| r.category.eq_ignore_ascii_case(cat))
        .map(|r| r.mode.trim().to_ascii_lowercase())
        .unwrap_or_else(|| "audit_only".into());

    if mode == "audit_only" {
        return (EnforceDecision::Allowed, cat, mode);
    }
    if is_temp_allowed(policy, cat, now) {
        return (EnforceDecision::TempAllowed, cat, mode);
    }
    let whitelisted = matches_whitelist(dev, cat, &policy.whitelist);
    match mode.as_str() {
        "read_only" => {
            if whitelisted {
                (EnforceDecision::Allowed, cat, mode)
            } else {
                (EnforceDecision::ReadOnly, cat, mode)
            }
        }
        "whitelist_only" => {
            if whitelisted {
                (EnforceDecision::Allowed, cat, mode)
            } else {
                (EnforceDecision::Blocked, cat, mode)
            }
        }
        "block_all" => (EnforceDecision::Blocked, cat, mode),
        _ => (EnforceDecision::Allowed, cat, "audit_only".into()),
    }
}

/// Renders deterministic Linux udev rules with anti-brick exemptions and whitelist bypasses.
pub fn render_linux_udev_rules(policy: &EffectivePeripheralPolicy, now: DateTime<Utc>) -> (String, usize) {
    let mut active_strict_rules: Vec<(&str, &str)> = Vec::new();
    for r in &policy.rules {
        let cat = r.category.trim();
        let mode = r.mode.trim();
        if mode == "audit_only" || is_temp_allowed(policy, cat, now) {
            continue;
        }
        active_strict_rules.push((cat, mode));
    }
    if active_strict_rules.is_empty() {
        return (String::new(), 0);
    }

    let mut lines = vec![
        "# Managed by AuroraOps Peripheral Control — DO NOT EDIT MANUALLY".to_string(),
        "# Anti-brick hard exemptions: Root hubs (09), HID keyboard/mouse (03), SmartCard/UKey (0b)".to_string(),
        r#"SUBSYSTEM=="usb", ATTR{idVendor}=="1d6b", GOTO="auroraops_devctl_end""#.to_string(),
        r#"SUBSYSTEM=="usb", ATTR{bDeviceClass}=="09", GOTO="auroraops_devctl_end""#.to_string(),
        r#"SUBSYSTEM=="usb", ENV{ID_USB_INTERFACES}=="*:03*:*", ENV{ID_USB_INTERFACES}!="*:08*:*", GOTO="auroraops_devctl_end""#.to_string(),
        r#"SUBSYSTEM=="usb", ENV{ID_USB_INTERFACES}=="*:0b*:*", GOTO="auroraops_devctl_end""#.to_string(),
    ];

    // Whitelist bypass rules (only apply when mode != block_all; handled per-entry)
    for w in &policy.whitelist {
        let cat = w.category.trim();
        let mode = policy
            .rules
            .iter()
            .find(|r| r.category.eq_ignore_ascii_case(cat))
            .map(|r| r.mode.as_str())
            .unwrap_or("audit_only");
        if mode == "block_all" {
            continue;
        }
        let mut conds = vec![r#"SUBSYSTEM=="usb""#.to_string()];
        if !w.vid.trim().is_empty() {
            conds.push(format!(r#"ATTR{{idVendor}}=="{}""#, w.vid.trim().to_ascii_lowercase()));
        }
        if !w.pid.trim().is_empty() {
            conds.push(format!(r#"ATTR{{idProduct}}=="{}""#, w.pid.trim().to_ascii_lowercase()));
        }
        if !w.serial_no.trim().is_empty() {
            conds.push(format!(r#"ATTR{{serial}}=="{}""#, w.serial_no.trim()));
        }
        if conds.len() > 1 {
            conds.push(r#"GOTO="auroraops_devctl_end""#.to_string());
            lines.push(conds.join(", "));
        }
    }

    let mut rule_count = 0usize;
    for (cat, mode) in &active_strict_rules {
        match (*cat, *mode) {
            ("usb_storage", "read_only") => {
                lines.push(
                    r#"ACTION=="add|change", SUBSYSTEM=="block", ENV{ID_BUS}=="usb", ENV{DEVTYPE}=="disk", RUN+="/sbin/blockdev --setro /dev/%k""#.into(),
                );
                rule_count += 1;
            }
            ("usb_storage", "block_all" | "whitelist_only") => {
                lines.push(
                    r#"ACTION=="add", SUBSYSTEM=="usb", ENV{ID_USB_INTERFACES}=="*:08*:*", ATTR{authorized}="0""#.into(),
                );
                rule_count += 1;
            }
            ("mtp_ptp", "block_all" | "whitelist_only") => {
                lines.push(
                    r#"ACTION=="add", SUBSYSTEM=="usb", ENV{ID_USB_INTERFACES}=="*:06*:*", ATTR{authorized}="0""#.into(),
                );
                lines.push(
                    r#"ACTION=="add", SUBSYSTEM=="usb", ENV{ID_MTP_DEVICE}=="1", ATTR{authorized}="0""#.into(),
                );
                rule_count += 1;
            }
            ("usb_network", "block_all" | "whitelist_only") => {
                lines.push(
                    r#"ACTION=="add", SUBSYSTEM=="usb", ENV{ID_USB_INTERFACES}=="*:02*:*", ATTR{authorized}="0""#.into(),
                );
                lines.push(
                    r#"ACTION=="add", SUBSYSTEM=="usb", ENV{ID_USB_INTERFACES}=="*:e00103:*", ATTR{authorized}="0""#.into(),
                );
                rule_count += 1;
            }
            ("printer", "block_all" | "whitelist_only") => {
                lines.push(
                    r#"ACTION=="add", SUBSYSTEM=="usb", ENV{ID_USB_INTERFACES}=="*:07*:*", ATTR{authorized}="0""#.into(),
                );
                rule_count += 1;
            }
            ("bluetooth", "block_all" | "whitelist_only") => {
                lines.push(
                    r#"ACTION=="add", SUBSYSTEM=="usb", ENV{ID_USB_INTERFACES}=="*:e00101:*", ATTR{authorized}="0""#.into(),
                );
                rule_count += 1;
            }
            ("camera_audio", "block_all" | "whitelist_only") => {
                lines.push(
                    r#"ACTION=="add", SUBSYSTEM=="usb", ENV{ID_USB_INTERFACES}=="*:0e*:*", ATTR{authorized}="0""#.into(),
                );
                lines.push(
                    r#"ACTION=="add", SUBSYSTEM=="usb", ENV{ID_USB_INTERFACES}=="*:01*:*", ATTR{authorized}="0""#.into(),
                );
                rule_count += 1;
            }
            ("optical_drive", "read_only") => {
                lines.push(
                    r#"ACTION=="add|change", SUBSYSTEM=="block", KERNEL=="sr*", RUN+="/sbin/blockdev --setro /dev/%k""#.into(),
                );
                rule_count += 1;
            }
            ("optical_drive", "block_all" | "whitelist_only") => {
                lines.push(
                    r#"ACTION=="add", SUBSYSTEM=="usb", ENV{ID_CDROM}=="1", ATTR{authorized}="0""#.into(),
                );
                rule_count += 1;
            }
            _ => {}
        }
    }

    lines.push(r#"LABEL="auroraops_devctl_end""#.to_string());
    (lines.join("\n") + "\n", rule_count)
}

/// Parses Kylin Security Center (`ksc-defender` / `kysec-daemon`) device control XML
/// (`/etc/kysec/devctl/ksc_devctl.xml`) and extracts trusted (`perm == 1`) USB whitelist entries.
/// Decimal `dev_vid` / `dev_pid` values (e.g. `1921` -> `0781`, `21905` -> `5591`) are normalized
/// to 4-digit lowercase hex to match sysfs `idVendor` / `idProduct`.
pub fn parse_ksc_devctl_whitelist_xml(xml: &str) -> Vec<WhitelistEntry> {
    fn extract_tag<'a>(block: &'a str, tag: &str) -> &'a str {
        let open = format!("<{tag}>");
        let close = format!("</{tag}>");
        let Some(start) = block.find(&open) else {
            return "";
        };
        let rest = &block[start + open.len()..];
        let Some(end) = rest.find(&close) else {
            return "";
        };
        rest[..end].trim()
    }

    fn normalize_usb_id(raw: &str) -> String {
        let s = raw.trim();
        if s.is_empty() {
            return String::new();
        }
        if let Some(hex) = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")) {
            if let Ok(v) = u16::from_str_radix(hex, 16) {
                return format!("{v:04x}");
            }
            return hex.to_ascii_lowercase();
        }
        if s.chars().all(|c| c.is_ascii_digit()) {
            if let Ok(v) = s.parse::<u16>() {
                return format!("{v:04x}");
            }
        }
        s.to_ascii_lowercase()
    }

    let mut out = Vec::new();
    let mut cursor = xml;
    while let Some(node_start) = cursor.find("<devctl_node") {
        let after_start = &cursor[node_start..];
        let Some(node_end) = after_start.find("</devctl_node>") else {
            break;
        };
        let block = &after_start[..node_end];
        cursor = &after_start[node_end + "</devctl_node>".len()..];

        // In Kylin kysec devctl XML, perm == "1" denotes explicitly allowed/trusted devices.
        if extract_tag(block, "perm") != "1" {
            continue;
        }
        let vid = normalize_usb_id(extract_tag(block, "dev_vid"));
        let pid = normalize_usb_id(extract_tag(block, "dev_pid"));
        let serial_no = extract_tag(block, "dev_serial").to_string();
        if vid.is_empty() && pid.is_empty() && serial_no.is_empty() {
            continue;
        }
        let label = extract_tag(block, "dev_display").trim().to_string();
        out.push(WhitelistEntry {
            id: 0,
            category: "all".into(),
            label: if label.is_empty() {
                format!("ksc-defender {vid}:{pid}")
            } else {
                label
            },
            vid,
            pid,
            serial_no,
        });
    }
    out
}

/// Merges `ksc-defender` trusted entries into the effective policy when `prefer_kylin_ksc` is enabled
/// so AuroraOps never conflicts with USB devices already approved in Kylin Security Center.
pub fn merge_ksc_whitelist(
    policy: &EffectivePeripheralPolicy,
    ksc_entries: &[WhitelistEntry],
) -> EffectivePeripheralPolicy {
    if !policy.prefer_kylin_ksc || ksc_entries.is_empty() {
        return policy.clone();
    }
    let mut merged = policy.clone();
    for entry in ksc_entries {
        let dup = merged.whitelist.iter().any(|w| {
            w.vid.eq_ignore_ascii_case(&entry.vid)
                && w.pid.eq_ignore_ascii_case(&entry.pid)
                && w.serial_no.eq_ignore_ascii_case(&entry.serial_no)
        });
        if !dup {
            merged.whitelist.push(entry.clone());
        }
    }
    merged
}

#[derive(Clone, Default)]
pub struct PeripheralController {
    current: Arc<Mutex<Option<EffectivePeripheralPolicy>>>,
}

impl PeripheralController {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn apply_policy(&self, policy: EffectivePeripheralPolicy) -> (PolicyApplyReceipt, Vec<PeripheralEventReport>) {
        #[cfg(target_os = "linux")]
        let ksc_wl = if policy.prefer_kylin_ksc {
            load_local_ksc_devctl_whitelist()
        } else {
            Vec::new()
        };
        #[cfg(not(target_os = "linux"))]
        let ksc_wl: Vec<WhitelistEntry> = Vec::new();

        let effective = merge_ksc_whitelist(&policy, &ksc_wl);
        if let Ok(mut guard) = self.current.lock() {
            *guard = Some(effective.clone());
        }
        apply_policy_os(&effective, ksc_wl.len())
    }

    pub fn enforce_on_hotplug(&self, action: &str, bus_path: &str) -> Vec<PeripheralEventReport> {
        let policy = match self.current.lock() {
            Ok(g) => g.clone(),
            Err(_) => None,
        };
        let Some(policy) = policy else {
            return Vec::new();
        };
        enforce_hotplug_os(&policy, action, bus_path)
    }
}

#[cfg(target_os = "linux")]
fn load_local_ksc_devctl_whitelist() -> Vec<WhitelistEntry> {
    for p in KSC_DEVCTL_XML_PATHS {
        if let Ok(xml) = std::fs::read_to_string(p) {
            return parse_ksc_devctl_whitelist_xml(&xml);
        }
    }
    Vec::new()
}

#[cfg(target_os = "linux")]
fn detect_kylin_ksc_status() -> String {
    let has_ksc = Path::new("/usr/bin/ksc-defender").exists()
        || Path::new("/usr/sbin/ksc-defender").exists()
        || Path::new("/etc/kylin-release").exists();
    if !has_ksc {
        return String::new();
    }
    if let Ok(out) = std::process::Command::new("getstatus").output() {
        let stdout = String::from_utf8_lossy(&out.stdout);
        let mut kysec_line = String::new();
        let mut devctl_line = String::new();
        for line in stdout.lines() {
            let trimmed = line.trim();
            let lower = trimmed.to_ascii_lowercase();
            if lower.starts_with("kysec status") {
                kysec_line = trimmed.to_string();
            } else if lower.starts_with("device control") || lower.starts_with("devctl") {
                devctl_line = trimmed.to_string();
            }
        }
        if !devctl_line.is_empty() || !kysec_line.is_empty() {
            let parts: Vec<&str> = [kysec_line.as_str(), devctl_line.as_str()]
                .into_iter()
                .filter(|s| !s.is_empty())
                .collect();
            return parts.join(" | ");
        }
    }
    "kylin_ksc_detected".into()
}

/// Calls Galaxy Kylin's official root-authorized `com.kylin.kysdk.devicesec` D-Bus daemon
/// (`kysdk-devicesec-daemon`, `/etc/kysdk/kysdk-security/device/accpolicy/libkysdk-devicesec.json`)
/// for supported peripheral categories (`mtp_ptp`, `printer`, `optical_drive`, `bluetooth`).
/// Returns the list of categories successfully applied via Kylin SDK (`ret == 0`).
#[cfg(target_os = "linux")]
fn apply_kysdk_devicesec_dbus(
    policy: &EffectivePeripheralPolicy,
    now: DateTime<Utc>,
) -> Vec<String> {
    if !policy.prefer_kylin_ksc {
        return Vec::new();
    }
    let Ok(conn) = zbus::blocking::Connection::system() else {
        return Vec::new();
    };
    let mut applied = Vec::new();

    for rule in &policy.rules {
        let cat = rule.category.trim();
        let mode = rule.mode.trim();
        let effective_mode = if is_temp_allowed(policy, cat, now) {
            "audit_only"
        } else {
            mode
        };

        // kysdk-devicesec supports whole-category allow (1) / block (0) toggles for these subsystems.
        // Finer modes (`read_only`, `whitelist_only`) fall through to udev + sysfs so per-device serial rules still work.
        let status_val: Option<i32> = match effective_mode {
            "audit_only" => Some(1),
            "block_all" => Some(0),
            _ => None,
        };
        let Some(status) = status_val else {
            continue;
        };

        let target: Option<(&str, &str, &str)> = match cat {
            "mtp_ptp" => Some((
                "/com/kylin/kysdk/devicesec/phone",
                "com.kylin.kysdk.devicesec.phone",
                "SetStatus",
            )),
            "printer" => Some((
                "/com/kylin/kysdk/devicesec/printer",
                "com.kylin.kysdk.devicesec.printer",
                "SetUsbStatus",
            )),
            "optical_drive" => Some((
                "/com/kylin/kysdk/devicesec/cdrom",
                "com.kylin.kysdk.devicesec.cdrom",
                "SetStatus",
            )),
            "bluetooth" => Some((
                "/com/kylin/kysdk/devicesec/bluetooth",
                "com.kylin.kysdk.devicesec.bluetooth",
                "SetStatus",
            )),
            _ => None,
        };
        let Some((path, iface, method)) = target else {
            continue;
        };

        if let Ok(reply) = conn.call_method(
            Some("com.kylin.kysdk.devicesec"),
            path,
            Some(iface),
            method,
            &(status,),
        ) {
            if let Ok(ret) = reply.body().deserialize::<i32>() {
                if ret == 0 {
                    applied.push(cat.to_string());
                }
            }
        }
    }
    applied
}

#[cfg(target_os = "linux")]
fn apply_policy_os(
    policy: &EffectivePeripheralPolicy,
    ksc_whitelist_count: usize,
) -> (PolicyApplyReceipt, Vec<PeripheralEventReport>) {
    let now = Utc::now();
    let base_ksc_status = detect_kylin_ksc_status();
    let kysdk_applied = if !base_ksc_status.is_empty() && policy.prefer_kylin_ksc {
        apply_kysdk_devicesec_dbus(policy, now)
    } else {
        Vec::new()
    };

    // Build udev rules for categories not already enforced solely by kysdk-devicesec
    // (usb_storage, usb_network, camera_audio, whitelist_only, read_only, and any fallback categories).
    let (udev_content, udev_rule_count) = render_linux_udev_rules(policy, now);
    let total_rules = udev_rule_count.max(kysdk_applied.len());
    let engine = if !kysdk_applied.is_empty() && udev_rule_count > 0 {
        "kysdk-devicesec+udev"
    } else if !kysdk_applied.is_empty() {
        "kysdk-devicesec"
    } else if policy.prefer_kylin_ksc && !base_ksc_status.is_empty() {
        "kylin_ksc+udev"
    } else if udev_rule_count > 0 {
        "udev"
    } else {
        "audit"
    };

    let mut status_parts = Vec::new();
    if !base_ksc_status.is_empty() {
        status_parts.push(base_ksc_status);
    }
    if ksc_whitelist_count > 0 {
        status_parts.push(format!("ksc_whitelist={ksc_whitelist_count}"));
    }
    if !kysdk_applied.is_empty() {
        status_parts.push(format!("kysdk_applied=[{}]", kysdk_applied.join(",")));
    }
    let ksc_status = status_parts.join(" ; ");

    let mut err_msg = String::new();
    if udev_content.is_empty() {
        if Path::new(UDEV_RULE_PATH).exists() {
            if let Err(e) = std::fs::remove_file(UDEV_RULE_PATH) {
                err_msg = format!("清理 udev 规则失败（需 root 权限）: {e}");
            } else {
                let _ = std::process::Command::new("udevadm")
                    .args(["control", "--reload-rules"])
                    .status();
            }
        }
    } else {
        match std::fs::write(UDEV_RULE_PATH, udev_content.as_bytes()) {
            Ok(()) => {
                let _ = std::process::Command::new("udevadm")
                    .args(["control", "--reload-rules"])
                    .status();
            }
            Err(e) => {
                err_msg = format!("写入 udev 规则失败（需 root 权限，已降级审计模式）: {e}");
            }
        }
    }

    // Also evaluate currently attached USB devices immediately.
    let events = enforce_attached_linux_usb(policy, engine, None);
    let receipt = PolicyApplyReceipt {
        engine: engine.into(),
        kylin_ksc_status: ksc_status,
        applied_rule_count: total_rules,
        error: err_msg,
    };
    (receipt, events)
}

#[cfg(target_os = "linux")]
fn enforce_hotplug_os(
    policy: &EffectivePeripheralPolicy,
    action: &str,
    bus_path: &str,
) -> Vec<PeripheralEventReport> {
    if action == "remove" || action == "unbind" {
        return Vec::new();
    }
    let filter_bus = if bus_path.trim().is_empty() {
        None
    } else {
        Some(bus_path.trim())
    };
    let engine = if policy.prefer_kylin_ksc && !detect_kylin_ksc_status().is_empty() {
        "kylin_ksc+udev"
    } else {
        "udev"
    };
    enforce_attached_linux_usb(policy, engine, filter_bus)
}

#[cfg(target_os = "linux")]
fn enforce_attached_linux_usb(
    policy: &EffectivePeripheralPolicy,
    engine: &str,
    only_bus_path: Option<&str>,
) -> Vec<PeripheralEventReport> {
    let now = Utc::now();
    let now_rfc3339 = now.to_rfc3339();
    let snap = crate::inventory::collect(crate::inventory::CollectOptions {
        trigger: "policy_enforce".into(),
        include_serials: true,
        ..Default::default()
    });
    let Some(usbs) = snap.sections.usb_devices.as_ref().and_then(|s| s.value.as_ref()) else {
        return Vec::new();
    };
    let mut reports = Vec::new();
    for dev in usbs {
        if let Some(target_bus) = only_bus_path {
            if dev.bus_path != target_bus {
                continue;
            }
        }
        let (decision, cat, mode) = evaluate_device(policy, dev, now);
        match decision {
            EnforceDecision::Blocked => {
                let auth_path = format!("/sys/bus/usb/devices/{}/authorized", dev.bus_path);
                let msg = match std::fs::write(&auth_path, b"0") {
                    Ok(()) => format!("已通过 sysfs 禁用外设（{}）", dev.bus_path),
                    Err(e) => format!("命中禁用策略（需 root 权限生效: {e}）"),
                };
                reports.push(PeripheralEventReport {
                    action: "blocked".into(),
                    category: cat.into(),
                    display_name: dev.name.clone(),
                    vid: dev.vendor_id.clone(),
                    pid: dev.product_id.clone(),
                    serial_no: dev.serial_no.clone(),
                    policy_mode: mode,
                    engine: engine.into(),
                    message: msg,
                    occurred_at: now_rfc3339.clone(),
                });
            }
            EnforceDecision::ReadOnly => {
                if !dev.block_device.is_empty() {
                    for bdev in dev.block_device.split(',').filter(|s| !s.trim().is_empty()) {
                        let _ = std::process::Command::new("blockdev")
                            .args(["--setro", &format!("/dev/{}", bdev.trim())])
                            .status();
                    }
                }
                reports.push(PeripheralEventReport {
                    action: "readonly".into(),
                    category: cat.into(),
                    display_name: dev.name.clone(),
                    vid: dev.vendor_id.clone(),
                    pid: dev.product_id.clone(),
                    serial_no: dev.serial_no.clone(),
                    policy_mode: mode,
                    engine: engine.into(),
                    message: "已设为只读挂载保护".into(),
                    occurred_at: now_rfc3339.clone(),
                });
            }
            EnforceDecision::TempAllowed => {
                if only_bus_path.is_some() {
                    reports.push(PeripheralEventReport {
                        action: "temp_allowed".into(),
                        category: cat.into(),
                        display_name: dev.name.clone(),
                        vid: dev.vendor_id.clone(),
                        pid: dev.product_id.clone(),
                        serial_no: dev.serial_no.clone(),
                        policy_mode: mode,
                        engine: engine.into(),
                        message: "命中临时放行窗口".into(),
                        occurred_at: now_rfc3339.clone(),
                    });
                }
            }
            EnforceDecision::Allowed => {
                if only_bus_path.is_some() {
                    reports.push(PeripheralEventReport {
                        action: "plugged".into(),
                        category: cat.into(),
                        display_name: dev.name.clone(),
                        vid: dev.vendor_id.clone(),
                        pid: dev.product_id.clone(),
                        serial_no: dev.serial_no.clone(),
                        policy_mode: mode,
                        engine: engine.into(),
                        message: "正常接入".into(),
                        occurred_at: now_rfc3339.clone(),
                    });
                }
            }
            EnforceDecision::Exempt => {}
        }
    }
    reports
}

#[cfg(target_os = "windows")]
fn apply_policy_os(
    policy: &EffectivePeripheralPolicy,
    _ksc_whitelist_count: usize,
) -> (PolicyApplyReceipt, Vec<PeripheralEventReport>) {
    let now = Utc::now();
    let usb_mode = policy
        .rules
        .iter()
        .find(|r| r.category.eq_ignore_ascii_case("usb_storage"))
        .map(|r| r.mode.as_str())
        .unwrap_or("audit_only");
    let effective_mode = if is_temp_allowed(policy, "usb_storage", now) {
        "audit_only"
    } else {
        usb_mode
    };
    let mut err_msg = String::new();
    let mut applied = 0usize;
    match effective_mode {
        "block_all" => {
            applied = 1;
            if let Err(e) = set_windows_reg_dword(
                r"HKLM\SYSTEM\CurrentControlSet\Services\USBSTOR",
                "Start",
                4,
            ) {
                err_msg = e;
            }
        }
        "read_only" => {
            applied = 1;
            let _ = set_windows_reg_dword(
                r"HKLM\SYSTEM\CurrentControlSet\Services\USBSTOR",
                "Start",
                3,
            );
            if let Err(e) = set_windows_reg_dword(
                r"HKLM\SYSTEM\CurrentControlSet\Control\StorageDevicePolicies",
                "WriteProtect",
                1,
            ) {
                err_msg = e;
            }
        }
        _ => {
            let _ = set_windows_reg_dword(
                r"HKLM\SYSTEM\CurrentControlSet\Services\USBSTOR",
                "Start",
                3,
            );
            let _ = set_windows_reg_dword(
                r"HKLM\SYSTEM\CurrentControlSet\Control\StorageDevicePolicies",
                "WriteProtect",
                0,
            );
        }
    }
    (
        PolicyApplyReceipt {
            engine: "windows_registry".into(),
            kylin_ksc_status: String::new(),
            applied_rule_count: applied,
            error: err_msg,
        },
        Vec::new(),
    )
}

#[cfg(target_os = "windows")]
fn set_windows_reg_dword(key: &str, name: &str, val: u32) -> Result<(), String> {
    let status = std::process::Command::new("reg")
        .args(["add", key, "/v", name, "/t", "REG_DWORD", "/d", &val.to_string(), "/f"])
        .status()
        .map_err(|e| format!("reg add failed: {e}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("reg add exited with {status}"))
    }
}

#[cfg(not(any(target_os = "linux", target_os = "windows")))]
fn apply_policy_os(
    _policy: &EffectivePeripheralPolicy,
    _ksc_whitelist_count: usize,
) -> (PolicyApplyReceipt, Vec<PeripheralEventReport>) {
    (
        PolicyApplyReceipt {
            engine: "audit".into(),
            kylin_ksc_status: String::new(),
            applied_rule_count: 0,
            error: String::new(),
        },
        Vec::new(),
    )
}

#[cfg(not(target_os = "linux"))]
fn enforce_hotplug_os(
    _policy: &EffectivePeripheralPolicy,
    _action: &str,
    _bus_path: &str,
) -> Vec<PeripheralEventReport> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_usb(sub: &str, cls: &str, vid: &str, pid: &str, sn: &str) -> UsbDeviceInfo {
        UsbDeviceInfo {
            usb_key: format!("{vid}:{pid}:{sn}"),
            sub_category: sub.into(),
            name: format!("Test {sub}"),
            manufacturer: "Acme".into(),
            product: "Device".into(),
            vendor_id: vid.into(),
            product_id: pid.into(),
            serial_no: sn.into(),
            bus_path: "2-1.1".into(),
            speed_mbps: 480,
            usb_class: cls.into(),
            capacity_bytes: 0,
            block_device: String::new(),
            is_removable: sub == "usb_storage",
            source: "test".into(),
            quality: "observed".into(),
        }
    }

    #[test]
    fn hard_exemptions_never_blocked_even_under_block_all() {
        let pol = EffectivePeripheralPolicy {
            device_id: 1,
            prefer_kylin_ksc: true,
            rules: vec![
                PeripheralRule { category: "usb_device".into(), mode: "block_all".into() },
                PeripheralRule { category: "usb_storage".into(), mode: "block_all".into() },
            ],
            whitelist: vec![],
            temp_allow: None,
            updated_at: 0,
        };
        let now = Utc::now();
        let keyboard = sample_usb("hid", "03", "046d", "c52b", "");
        let root_hub = sample_usb("hub", "09", "1d6b", "0002", "");
        let ukey = sample_usb("smartcard", "0b", "096e", "0858", "UK001");
        let udisk = sample_usb("usb_storage", "08", "0781", "5583", "SN001");

        assert_eq!(evaluate_device(&pol, &keyboard, now).0, EnforceDecision::Exempt);
        assert_eq!(evaluate_device(&pol, &root_hub, now).0, EnforceDecision::Exempt);
        assert_eq!(evaluate_device(&pol, &ukey, now).0, EnforceDecision::Exempt);
        assert_eq!(evaluate_device(&pol, &udisk, now).0, EnforceDecision::Blocked);
    }

    #[test]
    fn whitelist_and_temp_allow_override_block_and_render_udev_cleanly() {
        let now = Utc::now();
        let pol = EffectivePeripheralPolicy {
            device_id: 1,
            prefer_kylin_ksc: true,
            rules: vec![
                PeripheralRule { category: "usb_storage".into(), mode: "whitelist_only".into() },
                PeripheralRule { category: "mtp_ptp".into(), mode: "block_all".into() },
            ],
            whitelist: vec![WhitelistEntry {
                id: 1,
                category: "usb_storage".into(),
                label: "Safe Drive".into(),
                vid: "0781".into(),
                pid: "5583".into(),
                serial_no: "SN-SAFE".into(),
            }],
            temp_allow: None,
            updated_at: 0,
        };

        let safe = sample_usb("usb_storage", "08", "0781", "5583", "SN-SAFE");
        let rogue = sample_usb("usb_storage", "08", "0781", "5583", "SN-ROGUE");
        assert_eq!(evaluate_device(&pol, &safe, now).0, EnforceDecision::Allowed);
        assert_eq!(evaluate_device(&pol, &rogue, now).0, EnforceDecision::Blocked);

        let (rules_text, count) = render_linux_udev_rules(&pol, now);
        assert_eq!(count, 2);
        assert!(rules_text.contains(r#"ATTR{serial}=="SN-SAFE", GOTO="auroraops_devctl_end""#));
        assert!(rules_text.contains(r#"ATTR{authorized}="0""#));
        assert!(rules_text.contains(r#"ATTR{idVendor}=="1d6b", GOTO="auroraops_devctl_end""#));

        // Active temp allow should bypass block
        let mut pol_ta = pol.clone();
        pol_ta.temp_allow = Some(TempAllowEntry {
            id: 2,
            categories: vec!["usb_storage".into()],
            reason: "maintenance".into(),
            expires_at: (now + chrono::Duration::minutes(15)).to_rfc3339(),
        });
        assert_eq!(evaluate_device(&pol_ta, &rogue, now).0, EnforceDecision::TempAllowed);
    }

    #[test]
    fn parses_real_kylin_ksc_devctl_xml_and_inherits_trusted_usb_whitelist() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<devctl_root>
  <register><registerlist><usb_class>3</usb_class><register_type>1</register_type></registerlist></register>
  <devctl_node dev_class="special">
    <dev_pid>21905</dev_pid>
    <dev_vid>1921</dev_vid>
    <dev_serial>0101f6febeb22179</dev_serial>
    <dev_display> USB_ SanDisk 3.2Gen1</dev_display>
    <special_type>1</special_type>
    <perm>1</perm>
  </devctl_node>
  <devctl_node dev_class="special">
    <dev_pid>21905</dev_pid>
    <dev_vid>1921</dev_vid>
    <dev_serial>DENIED-SERIAL</dev_serial>
    <dev_display>Blocked Drive</dev_display>
    <special_type>1</special_type>
    <perm>2</perm>
  </devctl_node>
</devctl_root>"#;

        let parsed = parse_ksc_devctl_whitelist_xml(xml);
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].vid, "0781");
        assert_eq!(parsed[0].pid, "5591");
        assert_eq!(parsed[0].serial_no, "0101f6febeb22179");
        assert_eq!(parsed[0].label, "USB_ SanDisk 3.2Gen1");

        let pol = EffectivePeripheralPolicy {
            device_id: 1,
            prefer_kylin_ksc: true,
            rules: vec![PeripheralRule {
                category: "usb_storage".into(),
                mode: "whitelist_only".into(),
            }],
            whitelist: vec![],
            temp_allow: None,
            updated_at: 0,
        };
        let merged = merge_ksc_whitelist(&pol, &parsed);
        let now = Utc::now();
        let sandisk = sample_usb("usb_storage", "08", "0781", "5591", "0101f6febeb22179");
        let unknown = sample_usb("usb_storage", "08", "0781", "5591", "UNKNOWN-SN");
        assert_eq!(evaluate_device(&merged, &sandisk, now).0, EnforceDecision::Allowed);
        assert_eq!(evaluate_device(&merged, &unknown, now).0, EnforceDecision::Blocked);
    }
}
