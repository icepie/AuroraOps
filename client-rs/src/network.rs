//! Cross-platform network interface inspection, configuration, HMAC-SHA256 UDP verification,
//! and 60-second automatic rollback protection.

use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use anyhow::{anyhow, bail, Context, Result};
use chrono::Utc;
use ring::{digest, hmac};
use serde::{Deserialize, Serialize};
use tokio::sync::oneshot;

pub const DEFAULT_ROLLBACK_SECS: u64 = 60;
pub const MAX_ROLLBACK_SECS: u64 = 300;
pub const UDP_TIMESTAMP_WINDOW_SECS: i64 = 60;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NetworkInterfaceInfo {
    pub name: String,
    #[serde(default)]
    pub wireless: bool,
    #[serde(default)]
    pub connection_name: String,
    #[serde(default)]
    pub mac: String,
    #[serde(default)]
    pub status: String, // "up" | "down" | "unknown"
    #[serde(default)]
    pub mode: String, // "dhcp" | "static" | "unknown"
    #[serde(default)]
    pub ipv4: String,
    #[serde(default)]
    pub prefix: u8,
    #[serde(default)]
    pub gateway: String,
    #[serde(default)]
    pub dns: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WifiNetworkInfo {
    pub ssid: String,
    pub signal: u8,
    pub security: String,
    pub in_use: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NetworkApplyRequest {
    pub iface: String,
    #[serde(default)]
    pub connection_name: String,
    pub mode: String, // "dhcp" | "static"
    #[serde(default)]
    pub ip: String,
    #[serde(default)]
    pub prefix: u8,
    #[serde(default)]
    pub gateway: String,
    #[serde(default)]
    pub dns: Vec<String>,
    #[serde(default = "default_rollback_secs")]
    pub rollback_sec: u64,
}

fn default_rollback_secs() -> u64 {
    DEFAULT_ROLLBACK_SECS
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NetworkApplyResponse {
    pub ok: bool,
    pub iface: String,
    pub message: String,
    pub pending_confirm: bool,
    pub rollback_sec: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rollback_deadline_unix: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PendingRollbackInfo {
    pub active: bool,
    pub iface: String,
    pub deadline_unix: i64,
}

struct RollbackSlot {
    iface: String,
    deadline_unix: i64,
    previous: NetworkInterfaceInfo,
    cancel_tx: Option<oneshot::Sender<()>>,
}

static ROLLBACK_STATE: OnceLock<Mutex<Option<RollbackSlot>>> = OnceLock::new();

fn rollback_state() -> &'static Mutex<Option<RollbackSlot>> {
    ROLLBACK_STATE.get_or_init(|| Mutex::new(None))
}

/// Compute lowercase hex SHA-256 of a secret string (matches server `DeviceEnrollment.CredentialHash`).
pub fn sha256_hex(input: &str) -> String {
    let d = digest::digest(&digest::SHA256, input.as_bytes());
    hex::encode(d.as_ref())
}

pub fn normalize_mac(mac: &str) -> String {
    mac.trim().to_lowercase().replace('-', ":")
}

/// Canonical signing payload shared between Go server and Rust client.
pub fn canonical_udp_net_payload(
    nonce: &str,
    timestamp: i64,
    device_uuid: &str,
    target_mac: &str,
    cfg: &NetworkApplyRequest,
) -> String {
    let dns_csv = cfg
        .dns
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(",");
    format!(
        "{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}",
        nonce.trim(),
        timestamp,
        device_uuid.trim(),
        normalize_mac(target_mac),
        cfg.iface.trim(),
        cfg.mode.trim().to_lowercase(),
        cfg.ip.trim(),
        cfg.prefix,
        cfg.gateway.trim(),
        dns_csv,
        cfg.rollback_sec,
    )
}

pub fn sign_udp_net_config(
    credential_hash: &str,
    nonce: &str,
    timestamp: i64,
    device_uuid: &str,
    target_mac: &str,
    cfg: &NetworkApplyRequest,
) -> String {
    let key = hmac::Key::new(hmac::HMAC_SHA256, credential_hash.as_bytes());
    let payload = canonical_udp_net_payload(nonce, timestamp, device_uuid, target_mac, cfg);
    let tag = hmac::sign(&key, payload.as_bytes());
    hex::encode(tag.as_ref())
}

pub fn verify_udp_net_config(
    credential_hash: &str,
    nonce: &str,
    timestamp: i64,
    device_uuid: &str,
    target_mac: &str,
    cfg: &NetworkApplyRequest,
    provided_hmac_hex: &str,
) -> Result<()> {
    if credential_hash.trim().is_empty() {
        bail!("device credential hash is unavailable");
    }
    let now = Utc::now().timestamp();
    if (now - timestamp).abs() > UDP_TIMESTAMP_WINDOW_SECS {
        bail!("UDP network config packet expired (timestamp drift > 60s)");
    }
    let sig_bytes = hex::decode(provided_hmac_hex.trim()).context("invalid hmac hex")?;
    let key = hmac::Key::new(hmac::HMAC_SHA256, credential_hash.as_bytes());
    let payload = canonical_udp_net_payload(nonce, timestamp, device_uuid, target_mac, cfg);
    hmac::verify(&key, payload.as_bytes(), &sig_bytes)
        .map_err(|_| anyhow!("UDP network config HMAC verification failed"))
}

pub fn pending_rollback_info() -> PendingRollbackInfo {
    let guard = rollback_state().lock().unwrap_or_else(|e| e.into_inner());
    match guard.as_ref() {
        Some(slot) => PendingRollbackInfo {
            active: true,
            iface: slot.iface.clone(),
            deadline_unix: slot.deadline_unix,
        },
        None => PendingRollbackInfo::default(),
    }
}

pub fn confirm_pending_network() -> Result<String> {
    let mut guard = rollback_state().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(mut slot) = guard.take() {
        if let Some(tx) = slot.cancel_tx.take() {
            let _ = tx.send(());
        }
        Ok(format!(
            "已确认网卡 {} 的网络配置并取消自动回滚",
            slot.iface
        ))
    } else {
        Ok("当前没有待确认的网络变更".to_string())
    }
}

pub fn rollback_pending_now() -> Result<String> {
    let prev = {
        let mut guard = rollback_state().lock().unwrap_or_else(|e| e.into_inner());
        let Some(mut slot) = guard.take() else {
            return Ok("当前没有可回滚的网络配置".to_string());
        };
        if let Some(tx) = slot.cancel_tx.take() {
            let _ = tx.send(());
        }
        slot.previous
    };
    restore_interface_snapshot(&prev)?;
    Ok(format!("已立即回滚网卡 {} 至先前配置", prev.name))
}

pub fn list_interfaces() -> Result<Vec<NetworkInterfaceInfo>> {
    #[cfg(target_os = "linux")]
    {
        list_interfaces_linux()
    }
    #[cfg(target_os = "windows")]
    {
        list_interfaces_windows()
    }
    #[cfg(target_os = "macos")]
    {
        list_interfaces_macos()
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
    {
        Ok(Vec::new())
    }
}

/// Scan nearby Wi-Fi networks through the operating system's network manager.
#[cfg(target_os = "linux")]
pub fn scan_wifi(iface: &str) -> Result<Vec<WifiNetworkInfo>> {
    let iface = validate_wifi_iface(iface)?;
    if let Ok(networks) = scan_wifi_dbus(iface) {
        return Ok(networks);
    }
    let _ = Command::new("nmcli")
        .args(["--wait", "10", "device", "wifi", "rescan", "ifname", iface])
        .output()
        .context("扫描 Wi-Fi 失败，请确认 NetworkManager 正在运行")?;
    let output = Command::new("nmcli")
        .args([
            "--terse",
            "--escape",
            "yes",
            "--fields",
            "IN-USE,SSID,SIGNAL,SECURITY",
            "device",
            "wifi",
            "list",
            "ifname",
            iface,
        ])
        .output()
        .context("读取 Wi-Fi 列表失败，请确认已安装 NetworkManager")?;
    if !output.status.success() {
        bail!(
            "读取 Wi-Fi 列表失败: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        );
    }
    let mut networks = Vec::new();
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        let fields = split_nmcli_fields(line);
        if fields.len() < 4 || fields[1].trim().is_empty() {
            continue;
        }
        networks.push(WifiNetworkInfo {
            in_use: fields[0].trim() == "*",
            ssid: fields[1].clone(),
            signal: fields[2].trim().parse().unwrap_or(0),
            security: fields[3].trim().to_string(),
        });
    }
    networks.sort_by(|left, right| {
        right
            .signal
            .cmp(&left.signal)
            .then_with(|| left.ssid.cmp(&right.ssid))
    });
    Ok(networks)
}

#[cfg(target_os = "windows")]
pub fn scan_wifi(iface: &str) -> Result<Vec<WifiNetworkInfo>> {
    scan_wifi_windows(iface)
}

#[cfg(target_os = "macos")]
pub fn scan_wifi(iface: &str) -> Result<Vec<WifiNetworkInfo>> {
    scan_wifi_macos(iface)
}

#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
pub fn scan_wifi(_iface: &str) -> Result<Vec<WifiNetworkInfo>> {
    bail!("当前平台暂不支持 Wi-Fi 扫描")
}

/// Connect a Wi-Fi profile using NetworkManager's system D-Bus API.
#[cfg(target_os = "linux")]
pub fn connect_wifi(iface: &str, ssid: &str, password: &str) -> Result<String> {
    let iface = validate_wifi_iface(iface)?;
    let ssid = validate_wifi_credentials(ssid, password)?;
    connect_wifi_dbus(iface, ssid, password)
}

#[cfg(target_os = "linux")]
fn scan_wifi_dbus(iface: &str) -> Result<Vec<WifiNetworkInfo>> {
    use std::collections::HashMap;
    use zbus::blocking::{Connection, Proxy};
    use zbus::zvariant::OwnedObjectPath;

    const NM: &str = "org.freedesktop.NetworkManager";
    let connection = Connection::system().context("连接 NetworkManager D-Bus 失败")?;
    let manager = Proxy::new(&connection, NM, "/org/freedesktop/NetworkManager", NM)?;
    let devices: Vec<OwnedObjectPath> = manager.call("GetDevices", &())?;
    let mut wifi = None;
    for device_path in devices {
        let device = Proxy::new(
            &connection,
            NM,
            device_path.as_str(),
            "org.freedesktop.NetworkManager.Device",
        )?;
        let name: String = device.get_property("Interface")?;
        let kind: u32 = device.get_property("DeviceType")?;
        if name == iface && kind == 2 {
            wifi = Some(device_path.clone());
            break;
        }
    }
    let device_path = wifi.ok_or_else(|| anyhow!("设备上未找到无线网卡 {iface}"))?;
    let wireless = Proxy::new(
        &connection,
        NM,
        device_path.as_str(),
        "org.freedesktop.NetworkManager.Device.Wireless",
    )?;
    let options = HashMap::<String, zbus::zvariant::OwnedValue>::new();
    let _ = wireless.call::<_, _, ()>("RequestScan", &(options,));
    std::thread::sleep(Duration::from_millis(700));
    let access_points: Vec<OwnedObjectPath> = wireless.call("GetAllAccessPoints", &())?;
    let active: OwnedObjectPath = wireless
        .get_property("ActiveAccessPoint")
        .unwrap_or_else(|_| OwnedObjectPath::try_from("/").unwrap());
    let mut networks = Vec::new();
    for access_point in access_points {
        let point = Proxy::new(
            &connection,
            NM,
            access_point.as_str(),
            "org.freedesktop.NetworkManager.AccessPoint",
        )?;
        let ssid: Vec<u8> = point.get_property("Ssid")?;
        let ssid = String::from_utf8_lossy(&ssid).trim().to_string();
        if ssid.is_empty() {
            continue;
        }
        let signal: u8 = point.get_property("Strength").unwrap_or(0);
        let wpa: u32 = point.get_property("WpaFlags").unwrap_or(0);
        let rsn: u32 = point.get_property("RsnFlags").unwrap_or(0);
        let flags = wpa | rsn;
        let security = if flags & 0x200 != 0 {
            "企业网"
        } else if flags & 0x400 != 0 {
            "WPA3"
        } else if flags == 0 {
            "开放"
        } else {
            "WPA/WPA2"
        };
        networks.push(WifiNetworkInfo {
            in_use: access_point == active,
            ssid,
            signal,
            security: security.into(),
        });
    }
    networks.sort_by(|left, right| {
        right
            .signal
            .cmp(&left.signal)
            .then_with(|| left.ssid.cmp(&right.ssid))
    });
    Ok(networks)
}

#[cfg(target_os = "linux")]
fn connect_wifi_dbus(iface: &str, ssid: &str, password: &str) -> Result<String> {
    use std::collections::HashMap;
    use zbus::blocking::{Connection, Proxy};
    use zbus::zvariant::{OwnedObjectPath, OwnedValue, Value};

    const NM: &str = "org.freedesktop.NetworkManager";
    let connection = Connection::system().context("连接 NetworkManager D-Bus 失败")?;
    let manager = Proxy::new(&connection, NM, "/org/freedesktop/NetworkManager", NM)?;
    let devices: Vec<OwnedObjectPath> = manager.call("GetDevices", &())?;
    let mut device_path = None;
    for path in devices {
        let device = Proxy::new(
            &connection,
            NM,
            path.as_str(),
            "org.freedesktop.NetworkManager.Device",
        )?;
        let name: String = device.get_property("Interface")?;
        let kind: u32 = device.get_property("DeviceType")?;
        if name == iface && kind == 2 {
            device_path = Some(path.clone());
            break;
        }
    }
    let device_path = device_path.ok_or_else(|| anyhow!("设备上未找到无线网卡 {iface}"))?;
    let wireless = Proxy::new(
        &connection,
        NM,
        device_path.as_str(),
        "org.freedesktop.NetworkManager.Device.Wireless",
    )?;
    let access_points: Vec<OwnedObjectPath> = wireless.call("GetAllAccessPoints", &())?;
    let mut selected = None;
    for path in access_points {
        let point = Proxy::new(
            &connection,
            NM,
            path.as_str(),
            "org.freedesktop.NetworkManager.AccessPoint",
        )?;
        let bytes: Vec<u8> = point.get_property("Ssid")?;
        if String::from_utf8_lossy(&bytes) == ssid {
            let wpa: u32 = point.get_property("WpaFlags").unwrap_or(0);
            let rsn: u32 = point.get_property("RsnFlags").unwrap_or(0);
            selected = Some((path.clone(), (wpa | rsn) != 0));
            break;
        }
    }
    let (access_point, secured) =
        selected.ok_or_else(|| anyhow!("扫描结果中没有 Wi-Fi「{ssid}」，请重新扫描"))?;

    fn setting(
        values: impl IntoIterator<Item = (&'static str, Value<'static>)>,
    ) -> HashMap<String, OwnedValue> {
        values
            .into_iter()
            .map(|(key, value)| {
                (
                    key.to_string(),
                    OwnedValue::try_from(value).expect("owned D-Bus value"),
                )
            })
            .collect()
    }
    let mut settings = HashMap::<String, HashMap<String, OwnedValue>>::new();
    settings.insert(
        "connection".into(),
        setting([
            ("id", Value::new(ssid.to_string())),
            ("type", Value::new("802-11-wireless")),
            ("interface-name", Value::new(iface.to_string())),
        ]),
    );
    let mut wireless_settings = setting([
        ("ssid", Value::new(ssid.as_bytes().to_vec())),
        ("mode", Value::new("infrastructure")),
    ]);
    if secured {
        wireless_settings.insert(
            "security".into(),
            OwnedValue::try_from(Value::new("802-11-wireless-security"))?,
        );
    }
    settings.insert("802-11-wireless".into(), wireless_settings);
    settings.insert("ipv4".into(), setting([("method", Value::new("auto"))]));
    settings.insert("ipv6".into(), setting([("method", Value::new("auto"))]));
    if secured {
        settings.insert(
            "802-11-wireless-security".into(),
            setting([
                ("key-mgmt", Value::new("wpa-psk")),
                ("psk", Value::new(password.to_string())),
            ]),
        );
    }
    let options = HashMap::<String, OwnedValue>::new();
    drop(wireless);
    let modern: zbus::Result<(
        OwnedObjectPath,
        OwnedObjectPath,
        HashMap<String, OwnedValue>,
    )> = manager.call(
        "AddAndActivateConnection2",
        &(
            settings.clone(),
            device_path.clone(),
            access_point.clone(),
            options,
        ),
    );
    if modern.is_err() {
        let _: (OwnedObjectPath, OwnedObjectPath) = manager.call(
            "AddAndActivateConnection",
            &(settings, device_path, access_point),
        )?;
    }
    Ok(format!("已连接到 Wi-Fi「{ssid}」"))
}

fn validate_wifi_credentials<'a>(ssid: &'a str, password: &str) -> Result<&'a str> {
    let ssid = ssid.trim();
    if ssid.is_empty() || ssid.len() > 32 || ssid.chars().any(char::is_control) {
        bail!("Wi-Fi 名称无效");
    }
    if password.len() > 256 || password.chars().any(char::is_control) {
        bail!("Wi-Fi 密码格式无效");
    }
    Ok(ssid)
}

#[cfg(target_os = "windows")]
pub fn connect_wifi(iface: &str, ssid: &str, password: &str) -> Result<String> {
    connect_wifi_windows(iface, ssid, password)
}

#[cfg(target_os = "macos")]
pub fn connect_wifi(iface: &str, ssid: &str, password: &str) -> Result<String> {
    connect_wifi_macos(iface, ssid, password)
}

#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
pub fn connect_wifi(_iface: &str, _ssid: &str, _password: &str) -> Result<String> {
    bail!("当前平台暂不支持 Wi-Fi 连接")
}

#[cfg(target_os = "windows")]
struct WlanClient(windows_sys::Win32::Foundation::HANDLE);

#[cfg(target_os = "windows")]
impl WlanClient {
    fn open() -> Result<Self> {
        use std::ptr::null;
        use windows_sys::Win32::NetworkManagement::WiFi::WlanOpenHandle;

        let mut negotiated = 0;
        let mut handle = std::ptr::null_mut();
        let status = unsafe { WlanOpenHandle(2, null(), &mut negotiated, &mut handle) };
        if status != 0 {
            bail!("打开 Windows WLAN API 失败，错误码 {status}");
        }
        Ok(Self(handle))
    }
}

#[cfg(target_os = "windows")]
impl Drop for WlanClient {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::NetworkManagement::WiFi::WlanCloseHandle(self.0, std::ptr::null());
        }
    }
}

#[cfg(target_os = "windows")]
fn windows_wifi_adapters(
    client: &WlanClient,
) -> Result<Vec<windows_sys::Win32::NetworkManagement::WiFi::WLAN_INTERFACE_INFO>> {
    use std::ptr::null;
    use windows_sys::Win32::NetworkManagement::WiFi::{
        WlanEnumInterfaces, WlanFreeMemory, WLAN_INTERFACE_INFO, WLAN_INTERFACE_INFO_LIST,
    };

    let mut list: *mut WLAN_INTERFACE_INFO_LIST = std::ptr::null_mut();
    let status = unsafe { WlanEnumInterfaces(client.0, null(), &mut list) };
    if status != 0 {
        bail!("读取 Windows 无线网卡失败，错误码 {status}");
    }
    if list.is_null() {
        return Ok(Vec::new());
    }
    let count = unsafe { (*list).dwNumberOfItems as usize };
    let first = unsafe { (*list).InterfaceInfo.as_ptr() };
    let adapters = unsafe { std::slice::from_raw_parts(first, count) }.to_vec();
    unsafe { WlanFreeMemory(list.cast()) };
    Ok(adapters)
}

#[cfg(target_os = "windows")]
fn windows_adapter_name(
    adapter: &windows_sys::Win32::NetworkManagement::WiFi::WLAN_INTERFACE_INFO,
) -> String {
    let end = adapter
        .strInterfaceDescription
        .iter()
        .position(|value| *value == 0)
        .unwrap_or(adapter.strInterfaceDescription.len());
    String::from_utf16_lossy(&adapter.strInterfaceDescription[..end])
}

#[cfg(target_os = "windows")]
fn find_windows_wifi_adapter(
    client: &WlanClient,
    iface: &str,
) -> Result<windows_sys::Win32::NetworkManagement::WiFi::WLAN_INTERFACE_INFO> {
    windows_wifi_adapters(client)?
        .into_iter()
        .find(|adapter| windows_adapter_name(adapter) == iface)
        .ok_or_else(|| anyhow!("未找到无线网卡 {iface}"))
}

#[cfg(target_os = "windows")]
fn scan_wifi_windows(iface: &str) -> Result<Vec<WifiNetworkInfo>> {
    use windows_sys::Win32::NetworkManagement::WiFi::{
        WlanFreeMemory, WlanGetAvailableNetworkList, WlanScan, WLAN_AVAILABLE_NETWORK_LIST,
    };

    let client = WlanClient::open()?;
    let adapter = find_windows_wifi_adapter(&client, iface)?;
    let scan_status = unsafe {
        WlanScan(
            client.0,
            &adapter.InterfaceGuid,
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null(),
        )
    };
    if scan_status != 0 {
        bail!("扫描 Wi-Fi 失败，Windows WLAN API 错误码 {scan_status}");
    }
    std::thread::sleep(Duration::from_millis(900));
    let mut list: *mut WLAN_AVAILABLE_NETWORK_LIST = std::ptr::null_mut();
    let status = unsafe {
        WlanGetAvailableNetworkList(
            client.0,
            &adapter.InterfaceGuid,
            0,
            std::ptr::null(),
            &mut list,
        )
    };
    if status != 0 {
        bail!("读取 Wi-Fi 列表失败，Windows WLAN API 错误码 {status}");
    }
    if list.is_null() {
        return Ok(Vec::new());
    }
    let count = unsafe { (*list).dwNumberOfItems as usize };
    let first = unsafe { (*list).Network.as_ptr() };
    let mut networks = Vec::with_capacity(count);
    for network in unsafe { std::slice::from_raw_parts(first, count) } {
        let length = network.dot11Ssid.uSSIDLength.min(32) as usize;
        let ssid = String::from_utf8_lossy(&network.dot11Ssid.ucSSID[..length])
            .trim()
            .to_string();
        if ssid.is_empty() {
            continue;
        }
        networks.push(WifiNetworkInfo {
            ssid,
            signal: network.wlanSignalQuality.min(100) as u8,
            security: if matches!(network.dot11DefaultAuthAlgorithm, 3 | 6 | 8 | 11) {
                "企业网".into()
            } else if network.dot11DefaultAuthAlgorithm == 9 {
                "WPA3".into()
            } else if network.bSecurityEnabled != 0 {
                "WPA/WPA2".into()
            } else {
                "开放".into()
            },
            in_use: network.dwFlags
                & windows_sys::Win32::NetworkManagement::WiFi::WLAN_AVAILABLE_NETWORK_CONNECTED
                != 0,
        });
    }
    unsafe { WlanFreeMemory(list.cast()) };
    networks.sort_by(|left, right| {
        right
            .signal
            .cmp(&left.signal)
            .then_with(|| left.ssid.cmp(&right.ssid))
    });
    Ok(networks)
}

#[cfg(target_os = "windows")]
fn connect_wifi_windows(iface: &str, ssid: &str, password: &str) -> Result<String> {
    use windows_sys::Win32::NetworkManagement::WiFi::{
        dot11_BSS_type_infrastructure, wlan_connection_mode_profile, WlanConnect, WlanSetProfile,
        WLAN_CONNECTION_PARAMETERS,
    };

    let ssid = validate_wifi_credentials(ssid, password)?;
    let client = WlanClient::open()?;
    let adapter = find_windows_wifi_adapter(&client, iface)?;
    let security_type = scan_wifi_windows(iface)?
        .into_iter()
        .find(|network| network.ssid == ssid)
        .map(|network| network.security)
        .ok_or_else(|| anyhow!("扫描结果中没有 Wi-Fi「{ssid}」，请重新扫描"))?;
    if security_type == "企业网" {
        bail!("Windows WLAN 企业认证网络需要额外的企业凭据配置")
    }
    let escape = |value: &str| {
        value
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('"', "&quot;")
            .replace('\'', "&apos;")
    };
    let auth = if password.is_empty() {
        "open"
    } else if security_type == "WPA3" {
        "WPA3SAE"
    } else {
        "WPA2PSK"
    };
    let encryption = if password.is_empty() { "none" } else { "AES" };
    let security = if password.is_empty() {
        String::new()
    } else {
        format!("<sharedKey><keyType>passPhrase</keyType><protected>false</protected><keyMaterial>{}</keyMaterial></sharedKey>", escape(password))
    };
    let profile = format!("<WLANProfile xmlns=\"http://www.microsoft.com/networking/WLAN/profile/v1\"><name>{}</name><SSIDConfig><SSID><name>{}</name></SSID></SSIDConfig><connectionType>ESS</connectionType><connectionMode>auto</connectionMode><MSM><security><authEncryption><authentication>{auth}</authentication><encryption>{encryption}</encryption><useOneX>false</useOneX></authEncryption>{security}</security></MSM></WLANProfile>", escape(ssid), escape(ssid));
    let profile_utf16: Vec<u16> = profile.encode_utf16().chain(std::iter::once(0)).collect();
    let profile_name: Vec<u16> = ssid.encode_utf16().chain(std::iter::once(0)).collect();
    let mut reason = 0;
    let set_status = unsafe {
        WlanSetProfile(
            client.0,
            &adapter.InterfaceGuid,
            0,
            profile_utf16.as_ptr(),
            std::ptr::null(),
            1,
            std::ptr::null(),
            &mut reason,
        )
    };
    if set_status != 0 {
        bail!("保存 Windows Wi-Fi 配置失败，错误码 {set_status}，原因 {reason}");
    }
    let parameters = WLAN_CONNECTION_PARAMETERS {
        wlanConnectionMode: wlan_connection_mode_profile,
        strProfile: profile_name.as_ptr(),
        pDot11Ssid: std::ptr::null_mut(),
        pDesiredBssidList: std::ptr::null_mut(),
        dot11BssType: dot11_BSS_type_infrastructure,
        dwFlags: 0,
    };
    let status = unsafe {
        WlanConnect(
            client.0,
            &adapter.InterfaceGuid,
            &parameters,
            std::ptr::null(),
        )
    };
    if status != 0 {
        bail!("连接 Wi-Fi 失败，Windows WLAN API 错误码 {status}");
    }
    Ok(format!("已连接到 Wi-Fi「{ssid}」"))
}

#[cfg(target_os = "macos")]
fn macos_wifi_interface(iface: &str) -> Result<objc2::rc::Retained<objc2_core_wlan::CWInterface>> {
    use objc2::rc::Retained;
    use objc2_core_wlan::CWWiFiClient;
    use objc2_foundation::NSString;

    let client = unsafe { CWWiFiClient::sharedWiFiClient() };
    let name = NSString::from_str(iface);
    unsafe { client.interfaceWithName(Some(&name)) }
        .ok_or_else(|| anyhow!("未找到 macOS 无线网卡 {iface}"))
}

#[cfg(target_os = "macos")]
fn macos_wifi_interfaces() -> Result<Vec<String>> {
    use objc2_core_wlan::CWWiFiClient;

    let client = unsafe { CWWiFiClient::sharedWiFiClient() };
    let names =
        unsafe { client.interfaceNames() }.ok_or_else(|| anyhow!("读取 CoreWLAN 无线网卡失败"))?;
    let mut interfaces = Vec::with_capacity(names.count());
    for index in 0..names.count() {
        interfaces.push(names.objectAtIndex(index).to_string());
    }
    Ok(interfaces)
}

#[cfg(target_os = "macos")]
fn scan_wifi_macos(iface: &str) -> Result<Vec<WifiNetworkInfo>> {
    use objc2_core_wlan::CWNetwork;
    use objc2_foundation::NSSet;

    let interface = macos_wifi_interface(iface)?;
    let access_points = unsafe { interface.scanForNetworksWithName_error(None) }
        .map_err(|error| anyhow!("CoreWLAN 扫描 Wi-Fi 失败: {}", error.localizedDescription()))?;
    let current_ssid = unsafe { interface.ssid() }.map(|ssid| ssid.to_string());
    let points: objc2::rc::Retained<NSSet<CWNetwork>> = access_points;
    let points = points.allObjects();
    let mut networks = Vec::with_capacity(points.count());
    for index in 0..points.count() {
        let point = points.objectAtIndex(index);
        let Some(ssid) = (unsafe { point.ssid() }) else {
            continue;
        };
        let ssid = ssid.to_string();
        if ssid.is_empty() {
            continue;
        }
        let rssi = unsafe { point.rssiValue() };
        let signal = (((rssi + 100).clamp(0, 70) * 100) / 70) as u8;
        let security = unsafe {
            if point.supportsSecurity(objc2_core_wlan::CWSecurity::WPA3Personal)
                || point.supportsSecurity(objc2_core_wlan::CWSecurity::WPA3Transition)
            {
                "WPA3"
            } else if point.supportsSecurity(objc2_core_wlan::CWSecurity::WPA2Enterprise)
                || point.supportsSecurity(objc2_core_wlan::CWSecurity::Enterprise)
            {
                "企业网"
            } else if point.supportsSecurity(objc2_core_wlan::CWSecurity::None) {
                "开放"
            } else {
                "WPA/WPA2"
            }
        };
        networks.push(WifiNetworkInfo {
            in_use: current_ssid.as_deref() == Some(ssid.as_str()),
            ssid,
            signal,
            security: security.into(),
        });
    }
    networks.sort_by(|left, right| {
        right
            .signal
            .cmp(&left.signal)
            .then_with(|| left.ssid.cmp(&right.ssid))
    });
    Ok(networks)
}

#[cfg(target_os = "macos")]
fn connect_wifi_macos(iface: &str, ssid: &str, password: &str) -> Result<String> {
    use objc2_core_wlan::CWNetwork;
    use objc2_foundation::NSString;

    let ssid = validate_wifi_credentials(ssid, password)?;
    let interface = macos_wifi_interface(iface)?;
    let networks = unsafe { interface.scanForNetworksWithName_error(None) }
        .map_err(|error| anyhow!("CoreWLAN 扫描 Wi-Fi 失败: {}", error.localizedDescription()))?;
    for index in 0..networks.count() {
        let point: objc2::rc::Retained<CWNetwork> = networks.objectAtIndex(index);
        let Some(point_ssid) = (unsafe { point.ssid() }) else {
            continue;
        };
        if point_ssid.to_string() != ssid {
            continue;
        }
        let password = if password.is_empty() {
            None
        } else {
            Some(NSString::from_str(password))
        };
        unsafe { interface.associateToNetwork_password_error(&point, password.as_deref()) }
            .map_err(|error| {
                anyhow!("CoreWLAN 连接 Wi-Fi 失败: {}", error.localizedDescription())
            })?;
        return Ok(format!("已连接到 Wi-Fi「{ssid}」"));
    }
    bail!("扫描结果中没有 Wi-Fi「{ssid}」，请重新扫描")
}

fn validate_wifi_iface(iface: &str) -> Result<&str> {
    let iface = iface.trim();
    if iface.is_empty()
        || iface.len() > 64
        || iface
            .chars()
            .any(|character| character.is_control() || character == '/')
    {
        bail!("无线网卡名称无效");
    }
    Ok(iface)
}

#[cfg(target_os = "linux")]
fn split_nmcli_fields(line: &str) -> Vec<String> {
    let mut fields = vec![String::new()];
    let mut escaped = false;
    for character in line.chars() {
        if escaped {
            fields
                .last_mut()
                .expect("at least one field")
                .push(character);
            escaped = false;
        } else if character == '\\' {
            escaped = true;
        } else if character == ':' {
            fields.push(String::new());
        } else {
            fields
                .last_mut()
                .expect("at least one field")
                .push(character);
        }
    }
    if escaped {
        fields.last_mut().expect("at least one field").push('\\');
    }
    fields
}

pub fn validate_apply_request(req: &NetworkApplyRequest) -> Result<()> {
    let iface = req.iface.trim();
    if iface.is_empty() {
        bail!("网卡名称不能为空");
    }
    if iface.len() > 64
        || iface
            .chars()
            .any(|c| c == '\n' || c == '\r' || c == ';' || c == '&' || c == '|')
    {
        bail!("非法的网卡名称");
    }
    let mode = req.mode.trim().to_lowercase();
    if mode != "dhcp" && mode != "static" {
        bail!("模式必须为 dhcp 或 static");
    }
    if mode == "static" {
        let _: std::net::Ipv4Addr = req
            .ip
            .trim()
            .parse()
            .context("静态模式需要合法的 IPv4 地址")?;
        if req.prefix == 0 || req.prefix > 32 {
            bail!("子网前缀长度必须在 1-32 之间");
        }
        if !req.gateway.trim().is_empty() {
            let _: std::net::Ipv4Addr = req
                .gateway
                .trim()
                .parse()
                .context("默认网关不是合法的 IPv4 地址")?;
        }
    }
    for d in &req.dns {
        let trimmed = d.trim();
        if !trimmed.is_empty() {
            let _: std::net::Ipv4Addr = trimmed
                .parse()
                .with_context(|| format!("DNS 服务器 {trimmed} 不是合法的 IPv4 地址"))?;
        }
    }
    Ok(())
}

pub fn apply_network_config(req: NetworkApplyRequest) -> Result<NetworkApplyResponse> {
    validate_apply_request(&req)?;
    let rollback_sec = req.rollback_sec.min(MAX_ROLLBACK_SECS);
    let current_list = list_interfaces().unwrap_or_default();
    let previous = current_list
        .into_iter()
        .find(|i| i.name == req.iface.trim())
        .unwrap_or_else(|| NetworkInterfaceInfo {
            name: req.iface.trim().to_string(),
            connection_name: req.connection_name.trim().to_string(),
            mode: "dhcp".to_string(),
            ..Default::default()
        });

    let mut effective_req = req.clone();
    if effective_req.connection_name.trim().is_empty() && !previous.connection_name.is_empty() {
        effective_req.connection_name = previous.connection_name.clone();
    }

    apply_platform_config(&effective_req)?;

    // Schedule auto-rollback guard if rollback_sec > 0
    let mut deadline_unix = None;
    if rollback_sec > 0 {
        let (tx, rx) = oneshot::channel::<()>();
        let deadline = Utc::now().timestamp() + rollback_sec as i64;
        deadline_unix = Some(deadline);
        let iface_name = effective_req.iface.trim().to_string();
        let prev_clone = previous.clone();

        {
            let mut guard = rollback_state().lock().unwrap_or_else(|e| e.into_inner());
            if let Some(mut old) = guard.take() {
                if let Some(old_tx) = old.cancel_tx.take() {
                    let _ = old_tx.send(());
                }
            }
            *guard = Some(RollbackSlot {
                iface: iface_name.clone(),
                deadline_unix: deadline,
                previous,
                cancel_tx: Some(tx),
            });
        }

        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(async move {
                let sleep = tokio::time::sleep(Duration::from_secs(rollback_sec));
                tokio::select! {
                    _ = rx => {
                        // Confirmed or superseded; do not rollback.
                    }
                    _ = sleep => {
                        let should_restore = {
                            let mut guard = rollback_state().lock().unwrap_or_else(|e| e.into_inner());
                            if guard.as_ref().map(|s| s.iface == iface_name).unwrap_or(false) {
                                guard.take();
                                true
                            } else {
                                false
                            }
                        };
                        if should_restore {
                            let _ = restore_interface_snapshot(&prev_clone);
                        }
                    }
                }
            });
        }
    }

    Ok(NetworkApplyResponse {
        ok: true,
        iface: effective_req.iface.trim().to_string(),
        message: if rollback_sec > 0 {
            format!(
                "已应用网卡 {} 的新配置；若 {} 秒内未确认将自动回滚",
                effective_req.iface.trim(),
                rollback_sec
            )
        } else {
            format!("已应用网卡 {} 的新配置", effective_req.iface.trim())
        },
        pending_confirm: rollback_sec > 0,
        rollback_sec,
        rollback_deadline_unix: deadline_unix,
    })
}

fn restore_interface_snapshot(prev: &NetworkInterfaceInfo) -> Result<()> {
    let restore_req = NetworkApplyRequest {
        iface: prev.name.clone(),
        connection_name: prev.connection_name.clone(),
        mode: if prev.mode == "static" && !prev.ipv4.is_empty() && prev.prefix > 0 {
            "static".to_string()
        } else {
            "dhcp".to_string()
        },
        ip: prev.ipv4.clone(),
        prefix: prev.prefix,
        gateway: prev.gateway.clone(),
        dns: prev.dns.clone(),
        rollback_sec: 0,
    };
    apply_platform_config(&restore_req)
}

fn apply_platform_config(req: &NetworkApplyRequest) -> Result<()> {
    #[cfg(target_os = "linux")]
    {
        apply_linux_nmcli(req)
    }
    #[cfg(target_os = "windows")]
    {
        apply_windows_netsh(req)
    }
    #[cfg(target_os = "macos")]
    {
        apply_macos_networksetup(req)
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
    {
        let _ = req;
        bail!("当前平台暂不支持自动修改网络配置")
    }
}

#[cfg(target_os = "linux")]
fn list_interfaces_linux() -> Result<Vec<NetworkInterfaceInfo>> {
    // Primary: NetworkManager (nmcli), standard on Kylin, UOS, Ubuntu Desktop
    if let Ok(out) = Command::new("nmcli")
        .args([
            "-t",
            "-f",
            "DEVICE,TYPE,STATE,CONNECTION",
            "device",
            "status",
        ])
        .output()
    {
        if out.status.success() {
            let stdout = String::from_utf8_lossy(&out.stdout);
            let mut result = Vec::new();
            for line in stdout.lines() {
                let parts: Vec<&str> = line.splitn(4, ':').collect();
                if parts.len() < 4 {
                    continue;
                }
                let dev = parts[0].trim();
                let dev_type = parts[1].trim();
                let state = parts[2].trim();
                let conn = parts[3].trim();
                if dev.is_empty() || dev == "lo" || dev_type == "loopback" || dev_type == "bridge" {
                    continue;
                }
                let mut info = NetworkInterfaceInfo {
                    name: dev.to_string(),
                    wireless: dev_type == "wifi",
                    connection_name: if conn == "--" {
                        String::new()
                    } else {
                        conn.to_string()
                    },
                    status: if state.eq_ignore_ascii_case("connected") {
                        "up".to_string()
                    } else {
                        "down".to_string()
                    },
                    mode: "unknown".to_string(),
                    ..Default::default()
                };
                if let Ok(det) = Command::new("nmcli")
                    .args([
                        "-t",
                        "-f",
                        "GENERAL.HWADDR,IP4.ADDRESS,IP4.GATEWAY,IP4.DNS",
                        "device",
                        "show",
                        dev,
                    ])
                    .output()
                {
                    if det.status.success() {
                        for dline in String::from_utf8_lossy(&det.stdout).lines() {
                            if let Some((k, v)) = dline.split_once(':') {
                                let val = v.trim();
                                if val.is_empty() || val == "--" {
                                    continue;
                                }
                                if k.starts_with("GENERAL.HWADDR") {
                                    info.mac = val.replace("\\:", ":").to_lowercase();
                                } else if k.starts_with("IP4.ADDRESS") && info.ipv4.is_empty() {
                                    if let Some((ip, pref)) = val.split_once('/') {
                                        info.ipv4 = ip.to_string();
                                        info.prefix = pref.parse().unwrap_or(24);
                                    }
                                } else if k.starts_with("IP4.GATEWAY") && info.gateway.is_empty() {
                                    info.gateway = val.to_string();
                                } else if k.starts_with("IP4.DNS") {
                                    info.dns.push(val.to_string());
                                }
                            }
                        }
                    }
                }
                if !info.connection_name.is_empty() {
                    if let Ok(cm) = Command::new("nmcli")
                        .args([
                            "-g",
                            "ipv4.method",
                            "connection",
                            "show",
                            &info.connection_name,
                        ])
                        .output()
                    {
                        if cm.status.success() {
                            let m = String::from_utf8_lossy(&cm.stdout).trim().to_lowercase();
                            info.mode = match m.as_str() {
                                "manual" => "static".to_string(),
                                "auto" => "dhcp".to_string(),
                                _ => "unknown".to_string(),
                            };
                        }
                    }
                }
                result.push(info);
            }
            if !result.is_empty() {
                return Ok(result);
            }
        }
    }

    // Fallback: sysinfo networks
    let nets = sysinfo::Networks::new_with_refreshed_list();
    let mut out = Vec::new();
    for (name, data) in &nets {
        if name == "lo" {
            continue;
        }
        let mut ipv4 = String::new();
        let mut prefix = 24u8;
        for ipnet in data.ip_networks() {
            if let std::net::IpAddr::V4(v4) = ipnet.addr {
                ipv4 = v4.to_string();
                prefix = ipnet.prefix;
                break;
            }
        }
        out.push(NetworkInterfaceInfo {
            name: name.clone(),
            wireless: std::path::Path::new("/sys/class/net")
                .join(name)
                .join("wireless")
                .exists(),
            connection_name: String::new(),
            mac: data.mac_address().to_string().to_lowercase(),
            status: if ipv4.is_empty() {
                "down".into()
            } else {
                "up".into()
            },
            mode: "unknown".into(),
            ipv4,
            prefix,
            gateway: String::new(),
            dns: Vec::new(),
        });
    }
    Ok(out)
}

#[cfg(target_os = "linux")]
fn apply_linux_nmcli(req: &NetworkApplyRequest) -> Result<()> {
    let conn = resolve_linux_connection(req)?;
    let mode = req.mode.trim().to_lowercase();
    let dns_str = req
        .dns
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ");

    let mut args = vec!["connection".to_string(), "modify".to_string(), conn.clone()];
    if mode == "dhcp" {
        args.extend([
            "ipv4.method".into(),
            "auto".into(),
            "ipv4.addresses".into(),
            String::new(),
            "ipv4.gateway".into(),
            String::new(),
            "ipv4.dns".into(),
            dns_str,
        ]);
    } else {
        args.extend([
            "ipv4.method".into(),
            "manual".into(),
            "ipv4.addresses".into(),
            format!("{}/{}", req.ip.trim(), req.prefix),
            "ipv4.gateway".into(),
            req.gateway.trim().to_string(),
            "ipv4.dns".into(),
            dns_str,
        ]);
    }

    let mod_out = Command::new("nmcli")
        .args(&args)
        .output()
        .context("执行 nmcli connection modify 失败（请确认已安装 NetworkManager）")?;
    if !mod_out.status.success() {
        bail!(
            "nmcli 修改失败: {}",
            String::from_utf8_lossy(&mod_out.stderr).trim()
        );
    }

    let up_out = Command::new("nmcli")
        .args(["connection", "up", &conn])
        .output()
        .context("执行 nmcli connection up 失败")?;
    if !up_out.status.success() {
        bail!(
            "nmcli 重新激活连接失败: {}",
            String::from_utf8_lossy(&up_out.stderr).trim()
        );
    }
    Ok(())
}

/// Resolve a NetworkManager profile from the interface name when the caller
/// did not provide one. Desktop installs commonly use localized profile names
/// such as `有线连接 2` for an interface named `eno2`.
#[cfg(target_os = "linux")]
fn resolve_linux_connection(req: &NetworkApplyRequest) -> Result<String> {
    let requested = req.connection_name.trim();
    if !requested.is_empty() {
        return Ok(requested.to_string());
    }

    let out = Command::new("nmcli")
        .args(["-t", "-f", "NAME,DEVICE", "connection", "show"])
        .output()
        .context("读取 NetworkManager 连接配置失败")?;
    if out.status.success() {
        for line in String::from_utf8_lossy(&out.stdout).lines() {
            let Some((name, device)) = line.rsplit_once(':') else {
                continue;
            };
            let name = name.replace("\\:", ":");
            if device.trim() == req.iface.trim() && !name.trim().is_empty() {
                return Ok(name);
            }
        }
    }

    let profile = req.iface.trim();
    let add = Command::new("nmcli")
        .args([
            "connection",
            "add",
            "type",
            "ethernet",
            "ifname",
            profile,
            "con-name",
            profile,
        ])
        .output()
        .context("创建 NetworkManager 连接配置失败")?;
    if !add.status.success() {
        bail!(
            "未找到网卡 {} 的 NetworkManager 连接配置，且创建失败: {}",
            profile,
            String::from_utf8_lossy(&add.stderr).trim()
        );
    }
    Ok(profile.to_string())
}

#[cfg(target_os = "windows")]
fn prefix_to_netmask(prefix: u8) -> String {
    let mask: u32 = if prefix == 0 {
        0
    } else if prefix >= 32 {
        u32::MAX
    } else {
        u32::MAX << (32 - prefix)
    };
    std::net::Ipv4Addr::from(mask).to_string()
}

#[cfg(target_os = "windows")]
fn list_interfaces_windows() -> Result<Vec<NetworkInterfaceInfo>> {
    let wifi_adapters = WlanClient::open()
        .and_then(|client| windows_wifi_adapters(&client))
        .unwrap_or_default();
    let nets = sysinfo::Networks::new_with_refreshed_list();
    let mut out = Vec::new();
    for (name, data) in &nets {
        let mut ipv4 = String::new();
        let mut prefix = 24u8;
        for ipnet in data.ip_networks() {
            if let std::net::IpAddr::V4(v4) = ipnet.addr {
                if !v4.is_loopback() {
                    ipv4 = v4.to_string();
                    prefix = ipnet.prefix;
                    break;
                }
            }
        }
        out.push(NetworkInterfaceInfo {
            name: name.clone(),
            wireless: wifi_adapters
                .iter()
                .any(|adapter| windows_adapter_name(adapter) == *name),
            connection_name: name.clone(),
            mac: data.mac_address().to_string().to_lowercase(),
            status: if ipv4.is_empty() {
                "down".into()
            } else {
                "up".into()
            },
            mode: "unknown".into(),
            ipv4,
            prefix,
            gateway: String::new(),
            dns: Vec::new(),
        });
    }
    for adapter in wifi_adapters {
        let name = windows_adapter_name(&adapter);
        if out.iter().any(|interface| interface.name == name) {
            continue;
        }
        out.push(NetworkInterfaceInfo {
            name: name.clone(),
            wireless: true,
            connection_name: name,
            status: "down".into(),
            ..Default::default()
        });
    }
    Ok(out)
}

#[cfg(target_os = "windows")]
fn apply_windows_netsh(req: &NetworkApplyRequest) -> Result<()> {
    let iface = req.iface.trim();
    let mode = req.mode.trim().to_lowercase();
    let status = if mode == "dhcp" {
        Command::new("netsh")
            .args([
                "interface",
                "ip",
                "set",
                "address",
                &format!("name={iface}"),
                "source=dhcp",
            ])
            .output()
            .context("执行 netsh set address dhcp 失败")?
    } else {
        let mask = prefix_to_netmask(req.prefix);
        let mut args = vec![
            "interface".to_string(),
            "ip".to_string(),
            "set".to_string(),
            "address".to_string(),
            format!("name={iface}"),
            "source=static".to_string(),
            format!("addr={}", req.ip.trim()),
            format!("mask={mask}"),
        ];
        if !req.gateway.trim().is_empty() {
            args.push(format!("gateway={}", req.gateway.trim()));
        }
        Command::new("netsh")
            .args(&args)
            .output()
            .context("执行 netsh set address static 失败")?
    };
    if !status.status.success() {
        bail!(
            "netsh 修改 IP 失败: {}",
            String::from_utf8_lossy(&status.stderr).trim()
        );
    }

    let dns_list: Vec<&str> = req
        .dns
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
    if dns_list.is_empty() && mode == "dhcp" {
        let _ = Command::new("netsh")
            .args([
                "interface",
                "ip",
                "set",
                "dns",
                &format!("name={iface}"),
                "source=dhcp",
            ])
            .output();
    } else if let Some((first, rest)) = dns_list.split_first() {
        let _ = Command::new("netsh")
            .args([
                "interface",
                "ip",
                "set",
                "dns",
                &format!("name={iface}"),
                "source=static",
                &format!("addr={first}"),
            ])
            .output();
        for (idx, d) in rest.iter().enumerate() {
            let _ = Command::new("netsh")
                .args([
                    "interface",
                    "ip",
                    "add",
                    "dns",
                    &format!("name={iface}"),
                    &format!("addr={d}"),
                    &format!("index={}", idx + 2),
                ])
                .output();
        }
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn list_interfaces_macos() -> Result<Vec<NetworkInterfaceInfo>> {
    let wireless_interfaces = macos_wifi_interfaces().unwrap_or_default();
    let nets = sysinfo::Networks::new_with_refreshed_list();
    let mut out = Vec::new();
    for (name, data) in &nets {
        if name.starts_with("lo") || name.starts_with("utun") {
            continue;
        }
        let mut ipv4 = String::new();
        let mut prefix = 24u8;
        for ipnet in data.ip_networks() {
            if let std::net::IpAddr::V4(v4) = ipnet.addr {
                ipv4 = v4.to_string();
                prefix = ipnet.prefix;
                break;
            }
        }
        out.push(NetworkInterfaceInfo {
            name: name.clone(),
            wireless: wireless_interfaces.iter().any(|iface| iface == name),
            connection_name: name.clone(),
            mac: data.mac_address().to_string().to_lowercase(),
            status: if ipv4.is_empty() {
                "down".into()
            } else {
                "up".into()
            },
            mode: "unknown".into(),
            ipv4,
            prefix,
            gateway: String::new(),
            dns: Vec::new(),
        });
    }
    Ok(out)
}

#[cfg(target_os = "macos")]
fn apply_macos_networksetup(req: &NetworkApplyRequest) -> Result<()> {
    let service = if !req.connection_name.trim().is_empty() {
        req.connection_name.trim()
    } else {
        req.iface.trim()
    };
    let mode = req.mode.trim().to_lowercase();
    let out = if mode == "dhcp" {
        Command::new("networksetup")
            .args(["-setdhcp", service])
            .output()
            .context("执行 networksetup -setdhcp 失败")?
    } else {
        let mask = {
            let m: u32 = if req.prefix == 0 {
                0
            } else if req.prefix >= 32 {
                u32::MAX
            } else {
                u32::MAX << (32 - req.prefix)
            };
            std::net::Ipv4Addr::from(m).to_string()
        };
        Command::new("networksetup")
            .args([
                "-setmanual",
                service,
                req.ip.trim(),
                &mask,
                req.gateway.trim(),
            ])
            .output()
            .context("执行 networksetup -setmanual 失败")?
    };
    if !out.status.success() {
        bail!(
            "networksetup 修改失败: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        );
    }
    let dns: Vec<&str> = req
        .dns
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
    let mut dns_args = vec!["-setdnsservers", service];
    if dns.is_empty() {
        dns_args.push("Empty");
    } else {
        dns_args.extend(dns);
    }
    let _ = Command::new("networksetup").args(&dns_args).output();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hmac_sign_and_verify_roundtrip_and_tamper_rejection() {
        let cred_hash = sha256_hex("device-secret-token-123");
        let now = Utc::now().timestamp();
        let cfg = NetworkApplyRequest {
            iface: "eth0".into(),
            connection_name: "Wired connection 1".into(),
            mode: "static".into(),
            ip: "192.168.10.55".into(),
            prefix: 24,
            gateway: "192.168.10.1".into(),
            dns: vec!["223.5.5.5".into(), "114.114.114.114".into()],
            rollback_sec: 60,
        };
        let sig = sign_udp_net_config(
            &cred_hash,
            "nonce-abc",
            now,
            "uuid-1",
            "AA-BB-CC-DD-EE-FF",
            &cfg,
        );
        assert!(verify_udp_net_config(
            &cred_hash,
            "nonce-abc",
            now,
            "uuid-1",
            "aa:bb:cc:dd:ee:ff",
            &cfg,
            &sig
        )
        .is_ok());

        // Tampered IP must fail
        let mut tampered = cfg.clone();
        tampered.ip = "192.168.10.99".into();
        assert!(verify_udp_net_config(
            &cred_hash,
            "nonce-abc",
            now,
            "uuid-1",
            "aa:bb:cc:dd:ee:ff",
            &tampered,
            &sig
        )
        .is_err());

        // Expired timestamp (> 60s) must fail
        let expired = now - 120;
        let expired_sig = sign_udp_net_config(
            &cred_hash,
            "nonce-abc",
            expired,
            "uuid-1",
            "aa:bb:cc:dd:ee:ff",
            &cfg,
        );
        assert!(verify_udp_net_config(
            &cred_hash,
            "nonce-abc",
            expired,
            "uuid-1",
            "aa:bb:cc:dd:ee:ff",
            &cfg,
            &expired_sig
        )
        .is_err());
    }

    #[test]
    fn validate_apply_request_checks_inputs() {
        let ok_dhcp = NetworkApplyRequest {
            iface: "enp0s3".into(),
            mode: "dhcp".into(),
            ..Default::default()
        };
        assert!(validate_apply_request(&ok_dhcp).is_ok());

        let bad_ip = NetworkApplyRequest {
            iface: "enp0s3".into(),
            mode: "static".into(),
            ip: "999.1.1.1".into(),
            prefix: 24,
            ..Default::default()
        };
        assert!(validate_apply_request(&bad_ip).is_err());

        let bad_iface = NetworkApplyRequest {
            iface: "eth0; rm -rf /".into(),
            mode: "dhcp".into(),
            ..Default::default()
        };
        assert!(validate_apply_request(&bad_iface).is_err());
    }

    #[test]
    fn wifi_validation_rejects_invalid_interface_and_ssid() {
        assert!(validate_wifi_iface("wlan0").is_ok());
        assert!(validate_wifi_iface("../wlan0").is_err());
        assert!(validate_wifi_credentials("Office Wi-Fi", "password123").is_ok());
        assert!(validate_wifi_credentials("", "password123").is_err());
        assert!(validate_wifi_credentials("Office\nWi-Fi", "password123").is_err());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn nmcli_fields_keep_escaped_colons_and_spaces() {
        assert_eq!(
            split_nmcli_fields(r"*:Office\: North:87:WPA2"),
            ["*", "Office: North", "87", "WPA2"]
        );
    }
}
