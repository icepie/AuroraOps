//! Dedicated hardware & OS asset inventory collector for AuroraOps Rust/CPUI.
//!
//! Strictly decoupled from real-time performance telemetry (no CPU usage %,
//! memory usage %, or I/O rates). Never invokes shell commands or parses CLI
//! tool stdout; reads native kernel interfaces (Linux sysfs, procfs, udev DB,
//! SMBIOS/DMI; Windows Win32 APIs).

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use chrono::Utc;
use serde::{Deserialize, Serialize};

pub const SCHEMA_VERSION: u32 = 1;

pub const QUALITY_OBSERVED: &str = "observed";
pub const QUALITY_PERMISSION_DENIED: &str = "permission_denied";
pub const QUALITY_UNSUPPORTED: &str = "unsupported";
pub const QUALITY_TRANSIENT_ERROR: &str = "transient_error";

pub const COMPLETENESS_COMPLETE: &str = "complete";
pub const COMPLETENESS_PARTIAL: &str = "partial";
pub const COMPLETENESS_FAILED: &str = "failed";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub schema_version: u32,
    pub snapshot_id: String,
    pub collected_at: String,
    pub trigger: String,
    pub completeness: String,
    pub client_core: String,
    pub client_gui: String,
    pub client_version: String,
    pub sections: Sections,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sections {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub windows_fixed_volumes: Option<Section<Vec<FixedVolume>>>,
    pub os: Section<OsInfo>,
    pub cpu: Section<CpuInfo>,
    pub memory: Section<MemoryInfo>,
    pub disks: Section<Vec<DiskInfo>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gpus: Option<Section<Vec<GpuInfo>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub motherboard: Option<Section<MotherboardInfo>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nics: Option<Section<Vec<NicInfo>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub monitors: Option<Section<Vec<MonitorInfo>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub optical_drives: Option<Section<Vec<OpticalDriveInfo>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub printers: Option<Section<Vec<PrinterInfo>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usb_devices: Option<Section<Vec<UsbDeviceInfo>>>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MotherboardInfo {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub board_vendor: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub board_name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub board_version: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub board_serial: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub bios_vendor: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub bios_version: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub bios_date: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub system_vendor: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub system_model: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub system_serial: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub system_uuid: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuInfo {
    pub gpu_key: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub vendor: String,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub memory_bytes: u64,
    #[serde(default, skip_serializing_if = "is_zero_usize")]
    pub cores: usize,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub driver_version: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub bus_type: String,
    pub source: String,
    pub quality: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NicInfo {
    pub nic_key: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub description: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub mac_address: String,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub speed_mbps: u64,
    pub link_up: bool,
    pub is_virtual: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ipv4_addrs: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ipv6_addrs: Vec<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub driver: String,
    pub source: String,
    pub quality: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    pub monitor_key: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub manufacturer: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub model: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub serial_no: String,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub width_px: u32,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub height_px: u32,
    #[serde(default, skip_serializing_if = "is_zero_f64")]
    pub diagonal_inches: f64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub interface_type: String,
    pub source: String,
    pub quality: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpticalDriveInfo {
    pub drive_key: String,
    pub device_name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub vendor: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub model: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub firmware_rev: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub bus_type: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub media_types: Vec<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub serial_no: String,
    pub source: String,
    pub quality: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrinterInfo {
    pub printer_key: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub driver_name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub port_name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub connection_type: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub location: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub share_name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub state: String,
    pub is_default: bool,
    pub is_virtual: bool,
    pub source: String,
    pub quality: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsbDeviceInfo {
    pub usb_key: String,
    pub sub_category: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub manufacturer: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub product: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub vendor_id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub product_id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub serial_no: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub bus_path: String,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub speed_mbps: u32,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub usb_class: String,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub capacity_bytes: u64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub block_device: String,
    pub is_removable: bool,
    pub source: String,
    pub quality: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Section<T> {
    pub quality: String,
    pub source: String,
    pub observed_at: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub error: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<T>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OsInfo {
    pub os_name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub os_id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub version: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub kernel_version: String,
    pub architecture: String,
    pub platform: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub host_model: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub host_model_source: String,
    pub in_container: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CpuInfo {
    pub model_name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub vendor: String,
    pub architecture: String,
    pub sockets: usize,
    pub physical_cores: usize,
    pub logical_cores: usize,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub max_freq_mhz: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryInfo {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub os_visible_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub os_visible_source: String,
    pub os_visible_quality: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub os_visible_error: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub physical_installed_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub physical_source: String,
    pub physical_quality: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub physical_error: String,
    pub modules: Vec<MemoryModule>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryModule {
    pub slot_key: String,
    pub capacity_bytes: u64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub memory_type: String,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub speed_mts: u32,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub manufacturer: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub part_number: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub serial_no: String,
    pub source: String,
    pub quality: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FixedVolume {
    pub mount_point: String,
    pub caller_visible_total_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskInfo {
    pub disk_key: String,
    pub device_name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub model: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub vendor: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub bus_type: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub media_type: String,
    pub capacity_bytes: u64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub serial_no: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub wwn: String,
    pub is_virtual: bool,
    pub source: String,
    pub quality: String,
}

#[derive(Debug, Clone, Default)]
pub struct CollectOptions {
    pub snapshot_id: String,
    pub trigger: String,
    pub client_core: String,
    pub client_gui: String,
    pub client_version: String,
    pub include_serials: bool,
}

fn is_zero_u64(v: &u64) -> bool {
    *v == 0
}

fn is_zero_u32(v: &u32) -> bool {
    *v == 0
}

fn is_zero_usize(v: &usize) -> bool {
    *v == 0
}

fn is_zero_f64(v: &f64) -> bool {
    *v == 0.0
}

pub fn sanitize_firmware_string(raw: &str) -> String {
    let s = raw.replace('\0', "").trim().to_string();
    if s.is_empty() {
        return String::new();
    }
    let lower = s.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "none"
            | "unknown"
            | "not specified"
            | "n/a"
            | "na"
            | "empty"
            | "null"
            | "system product name"
            | "system manufacturer"
            | "system serial number"
            | "base board serial number"
            | "chassis serial number"
            | "default string"
            | "no dimm"
            | "not present"
            | "not available"
            | "undefined"
            | "0"
            | "00000000"
            | "ffffffff"
    ) || lower.contains("to be filled")
        || lower.contains("default string")
    {
        return String::new();
    }
    if lower
        .chars()
        .all(|c| matches!(c, '0' | 'f' | '-' | ' '))
    {
        return String::new();
    }
    s
}

#[derive(Default)]
pub struct SmbiosInfo {
    pub bios_vendor: String,
    pub bios_version: String,
    pub bios_date: String,
    pub system_vendor: String,
    pub system_model: String,
    pub system_serial: String,
    pub system_uuid: String,
    pub board_vendor: String,
    pub board_name: String,
    pub board_version: String,
    pub board_serial: String,
    pub cpu_model: String,
    pub cpu_vendor: String,
    pub cpu_max_mhz: u64,
    pub cpu_cores: usize,
    pub cpu_threads: usize,
    pub cpu_sockets: usize,
    pub modules: Vec<MemoryModule>,
}

pub fn parse_smbios_table(raw: &[u8], source: &str, include_serials: bool) -> SmbiosInfo {
    let mut out = SmbiosInfo::default();
    let mut offset = 0usize;
    let mut slot_idx = 0usize;

    while offset + 4 <= raw.len() {
        let rec_type = raw[offset];
        let rec_len = raw[offset + 1] as usize;
        if rec_len < 4 || offset + rec_len > raw.len() {
            break;
        }
        let formatted = &raw[offset..offset + rec_len];
        let (strs, next_off, ok) = read_smbios_strings(raw, offset + rec_len);
        if !ok {
            break;
        }

        match rec_type {
            0 if rec_len >= 0x09 => {
                let bv = sanitize_firmware_string(smbios_str(&strs, formatted[4]));
                if !bv.is_empty() && out.bios_vendor.is_empty() {
                    out.bios_vendor = bv;
                }
                let ver = sanitize_firmware_string(smbios_str(&strs, formatted[5]));
                if !ver.is_empty() && out.bios_version.is_empty() {
                    out.bios_version = ver;
                }
                let dt = sanitize_firmware_string(smbios_str(&strs, formatted[8]));
                if !dt.is_empty() && out.bios_date.is_empty() {
                    out.bios_date = dt;
                }
            }
            1 if rec_len >= 6 => {
                let v = sanitize_firmware_string(smbios_str(&strs, formatted[4]));
                if !v.is_empty() && out.system_vendor.is_empty() {
                    out.system_vendor = v;
                }
                let m = sanitize_firmware_string(smbios_str(&strs, formatted[5]));
                if !m.is_empty() && out.system_model.is_empty() {
                    out.system_model = m;
                }
                if include_serials && rec_len >= 8 {
                    let sn = sanitize_firmware_string(smbios_str(&strs, formatted[7]));
                    if !sn.is_empty() && out.system_serial.is_empty() {
                        out.system_serial = sn;
                    }
                }
                if include_serials && rec_len >= 0x18 && out.system_uuid.is_empty() {
                    let u = &formatted[8..24];
                    let all_zero = u.iter().all(|&b| b == 0);
                    let all_ff = u.iter().all(|&b| b == 0xFF);
                    if !all_zero && !all_ff {
                        out.system_uuid = format!(
                            "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
                            u[3], u[2], u[1], u[0],
                            u[5], u[4],
                            u[7], u[6],
                            u[8], u[9],
                            u[10], u[11], u[12], u[13], u[14], u[15]
                        );
                    }
                }
            }
            2 if rec_len >= 8 => {
                let v = sanitize_firmware_string(smbios_str(&strs, formatted[4]));
                if !v.is_empty() && out.board_vendor.is_empty() {
                    out.board_vendor = v;
                }
                let p = sanitize_firmware_string(smbios_str(&strs, formatted[5]));
                if !p.is_empty() && out.board_name.is_empty() {
                    out.board_name = p;
                }
                let ver = sanitize_firmware_string(smbios_str(&strs, formatted[6]));
                if !ver.is_empty() && out.board_version.is_empty() {
                    out.board_version = ver;
                }
                if include_serials {
                    let sn = sanitize_firmware_string(smbios_str(&strs, formatted[7]));
                    if !sn.is_empty() && out.board_serial.is_empty() {
                        out.board_serial = sn;
                    }
                }
            }
            4 if rec_len >= 0x18 => {
                // Only count populated processor sockets (status byte 0x18 bit 6 if present)
                let populated = rec_len <= 0x18 || (formatted[0x18] & 0x40) != 0;
                if populated {
                    out.cpu_sockets += 1;
                    let v = sanitize_firmware_string(smbios_str(&strs, formatted[0x07]));
                    if !v.is_empty() && out.cpu_vendor.is_empty() {
                        out.cpu_vendor = v;
                    }
                    let m = sanitize_firmware_string(smbios_str(&strs, formatted[0x10]));
                    if !m.is_empty() && out.cpu_model.is_empty() {
                        out.cpu_model = m;
                    }
                    let max_mhz = u16::from_le_bytes([formatted[0x14], formatted[0x15]]) as u64;
                    if max_mhz > 0 && out.cpu_max_mhz == 0 {
                        out.cpu_max_mhz = max_mhz;
                    }
                    if rec_len >= 0x26 {
                        let core_count = if formatted[0x23] == 0xFF && rec_len >= 0x2C {
                            u16::from_le_bytes([formatted[0x2A], formatted[0x2B]]) as usize
                        } else {
                            formatted[0x23] as usize
                        };
                        let thread_count = if formatted[0x25] == 0xFF && rec_len >= 0x30 {
                            u16::from_le_bytes([formatted[0x2E], formatted[0x2F]]) as usize
                        } else {
                            formatted[0x25] as usize
                        };
                        out.cpu_cores += core_count;
                        out.cpu_threads += thread_count;
                    }
                }
            }
            17 => {
                slot_idx += 1;
                if let Some(m) =
                    parse_smbios_memory_device(formatted, &strs, slot_idx, source, include_serials)
                {
                    out.modules.push(m);
                }
            }
            127 => break,
            _ => {}
        }
        offset = next_off;
    }

    out
}

fn read_smbios_strings(raw: &[u8], start: usize) -> (Vec<String>, usize, bool) {
    if start + 2 > raw.len() {
        return (vec![], raw.len(), false);
    }
    if raw[start] == 0 && raw[start + 1] == 0 {
        return (vec![], start + 2, true);
    }
    let mut strs = Vec::new();
    let mut cur = start;
    while cur < raw.len() {
        if raw[cur] == 0 {
            return (strs, cur + 1, true);
        }
        let mut end = cur;
        while end < raw.len() && raw[end] != 0 {
            end += 1;
        }
        if end >= raw.len() {
            return (strs, raw.len(), false);
        }
        strs.push(String::from_utf8_lossy(&raw[cur..end]).into_owned());
        cur = end + 1;
    }
    (strs, raw.len(), false)
}

fn smbios_str(strs: &[String], idx: u8) -> &str {
    if idx == 0 || (idx as usize) > strs.len() {
        return "";
    }
    strs[(idx as usize) - 1].trim()
}

fn parse_smbios_memory_device(
    formatted: &[u8],
    strs: &[String],
    slot_idx: usize,
    source: &str,
    include_serials: bool,
) -> Option<MemoryModule> {
    if formatted.len() < 0x15 {
        return None;
    }
    let size_field = u16::from_le_bytes([formatted[0x0C], formatted[0x0D]]);
    if size_field == 0 || size_field == 0xFFFF {
        return None;
    }
    let capacity_bytes = if size_field == 0x7FFF && formatted.len() >= 0x20 {
        let ext_mb = u32::from_le_bytes([
            formatted[0x1C],
            formatted[0x1D],
            formatted[0x1E],
            formatted[0x1F],
        ]) & 0x7FFF_FFFF;
        (ext_mb as u64) * 1024 * 1024
    } else if (size_field & 0x8000) != 0 {
        ((size_field & 0x7FFF) as u64) * 1024
    } else {
        (size_field as u64) * 1024 * 1024
    };
    if capacity_bytes == 0 {
        return None;
    }

    let dev_loc = sanitize_firmware_string(smbios_str(strs, formatted[0x10]));
    let bank_loc = sanitize_firmware_string(smbios_str(strs, formatted[0x11]));
    let slot_key = if !bank_loc.is_empty()
        && !dev_loc.is_empty()
        && !bank_loc.eq_ignore_ascii_case(&dev_loc)
    {
        format!("{bank_loc}/{dev_loc}")
    } else if !dev_loc.is_empty() {
        dev_loc
    } else {
        format!("slot-{slot_idx}")
    };

    let memory_type = match formatted[0x12] {
        0x12 => "DDR",
        0x13 => "DDR2",
        0x18 => "DDR3",
        0x1A => "DDR4",
        0x1B => "LPDDR",
        0x1C => "LPDDR2",
        0x1D => "LPDDR3",
        0x1E => "LPDDR4",
        0x22 => "DDR5",
        0x23 => "LPDDR5",
        _ => "",
    }
    .to_string();

    let mut speed_mts = if formatted.len() >= 0x17 {
        let v = u16::from_le_bytes([formatted[0x15], formatted[0x16]]);
        if v == 0xFFFF { 0 } else { v as u32 }
    } else {
        0
    };
    if formatted.len() >= 0x22 {
        let cfg = u16::from_le_bytes([formatted[0x20], formatted[0x21]]);
        if cfg > 0 && cfg != 0xFFFF {
            speed_mts = cfg as u32;
        }
    }

    let (manufacturer, serial_no, part_number) = if formatted.len() >= 0x1B {
        (
            sanitize_firmware_string(smbios_str(strs, formatted[0x17])),
            if include_serials {
                sanitize_firmware_string(smbios_str(strs, formatted[0x18]))
            } else {
                String::new()
            },
            sanitize_firmware_string(smbios_str(strs, formatted[0x1A])),
        )
    } else {
        (String::new(), String::new(), String::new())
    };

    Some(MemoryModule {
        slot_key,
        capacity_bytes,
        memory_type,
        speed_mts,
        manufacturer,
        part_number,
        serial_no,
        source: source.to_string(),
        quality: QUALITY_OBSERVED.to_string(),
    })
}

fn compute_completeness(s: &Sections) -> String {
    let qs = [
        s.os.quality.as_str(),
        s.cpu.quality.as_str(),
        s.memory.quality.as_str(),
        s.disks.quality.as_str(),
    ];
    let observed = qs.iter().filter(|&&q| q == QUALITY_OBSERVED).count();
    if observed == 0 {
        return COMPLETENESS_FAILED.to_string();
    }
    if observed == qs.len()
        && s.memory
            .value
            .as_ref()
            .is_some_and(|m| m.os_visible_quality == QUALITY_OBSERVED && m.physical_quality == QUALITY_OBSERVED)
    {
        return COMPLETENESS_COMPLETE.to_string();
    }
    COMPLETENESS_PARTIAL.to_string()
}

pub fn collect(opts: CollectOptions) -> Snapshot {
    #[cfg(target_os = "linux")]
    {
        collect_linux_from_root(Path::new("/"), opts)
    }
    #[cfg(windows)]
    {
        windows::collect(opts)
    }
    #[cfg(target_os = "macos")]
    {
        macos::collect(opts)
    }
    #[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
    {
        collect_fallback(opts)
    }
}

#[cfg(any(not(target_os = "linux"), test))]
fn collect_fallback(opts: CollectOptions) -> Snapshot {
    let now = Utc::now().to_rfc3339();
    let snapshot_id = if opts.snapshot_id.trim().is_empty() {
        uuid::Uuid::new_v4().to_string()
    } else {
        opts.snapshot_id.trim().to_string()
    };
    let trigger = if opts.trigger.trim().is_empty() {
        "manual".to_string()
    } else {
        opts.trigger.trim().to_string()
    };
    let sections = Sections {
        windows_fixed_volumes: None,
        os: Section {
            quality: QUALITY_OBSERVED.into(),
            source: "runtime:std_env".into(),
            observed_at: now.clone(),
            error: String::new(),
            value: Some(OsInfo {
                os_name: std::env::consts::OS.into(),
                os_id: std::env::consts::OS.into(),
                version: String::new(),
                kernel_version: String::new(),
                architecture: std::env::consts::ARCH.into(),
                platform: std::env::consts::OS.into(),
                host_model: String::new(),
                host_model_source: String::new(),
                in_container: false,
            }),
        },
        cpu: Section {
            quality: QUALITY_UNSUPPORTED.into(),
            source: "runtime:unsupported".into(),
            observed_at: now.clone(),
            error: "native non-linux rust collector pending target OS verification".into(),
            value: None,
        },
        memory: Section {
            quality: QUALITY_UNSUPPORTED.into(),
            source: "runtime:unsupported".into(),
            observed_at: now.clone(),
            error: "native non-linux rust collector pending target OS verification".into(),
            value: None,
        },
        disks: Section {
            quality: QUALITY_UNSUPPORTED.into(),
            source: "runtime:unsupported".into(),
            observed_at: now.clone(),
            error: "native non-linux rust collector pending target OS verification".into(),
            value: None,
        },
        gpus: None,
        motherboard: None,
        nics: None,
        monitors: None,
        optical_drives: None,
        printers: None,
        usb_devices: None,
    };
    let completeness = compute_completeness(&sections);
    Snapshot {
        schema_version: SCHEMA_VERSION,
        snapshot_id,
        collected_at: now,
        trigger,
        completeness,
        client_core: opts.client_core,
        client_gui: opts.client_gui,
        client_version: opts.client_version,
        sections,
    }
}

#[cfg(target_os = "linux")]
pub fn collect_linux_from_root(root: &Path, opts: CollectOptions) -> Snapshot {
    let now = Utc::now().to_rfc3339();
    let snapshot_id = if opts.snapshot_id.trim().is_empty() {
        uuid::Uuid::new_v4().to_string()
    } else {
        opts.snapshot_id.trim().to_string()
    };
    let trigger = if opts.trigger.trim().is_empty() {
        "manual".to_string()
    } else {
        opts.trigger.trim().to_string()
    };

    let sections = Sections {
        windows_fixed_volumes: None,
        os: collect_linux_os(root, &now),
        cpu: collect_linux_cpu(root, &now),
        memory: collect_linux_memory(root, &now, opts.include_serials),
        disks: collect_linux_disks(root, &now, opts.include_serials),
        gpus: Some(extras::collect_linux_gpus(root, &now)),
        motherboard: Some(extras::collect_linux_motherboard(root, &now, opts.include_serials)),
        nics: Some(extras::collect_linux_nics(root, &now)),
        monitors: Some(extras::collect_linux_monitors(root, &now, opts.include_serials)),
        optical_drives: Some(extras::collect_linux_optical_drives(root, &now)),
        printers: Some(extras::collect_linux_printers(root, &now)),
        usb_devices: Some(extras::collect_linux_usb_devices(root, &now, opts.include_serials)),
    };
    let completeness = compute_completeness(&sections);
    Snapshot {
        schema_version: SCHEMA_VERSION,
        snapshot_id,
        collected_at: now,
        trigger,
        completeness,
        client_core: opts.client_core,
        client_gui: opts.client_gui,
        client_version: opts.client_version,
        sections,
    }
}

#[cfg(target_os = "linux")]
fn classify_io_err(e: &std::io::Error) -> &'static str {
    match e.kind() {
        ErrorKind::PermissionDenied => QUALITY_PERMISSION_DENIED,
        ErrorKind::NotFound => QUALITY_UNSUPPORTED,
        _ => QUALITY_TRANSIENT_ERROR,
    }
}

#[cfg(target_os = "linux")]
fn read_trimmed(path: &Path) -> String {
    fs::read_to_string(path)
        .map(|s| s.trim().to_string())
        .unwrap_or_default()
}

#[cfg(target_os = "linux")]
fn collect_linux_os(root: &Path, now: &str) -> Section<OsInfo> {
    let mut info = OsInfo {
        os_name: String::new(),
        os_id: String::new(),
        version: String::new(),
        kernel_version: String::new(),
        architecture: std::env::consts::ARCH.to_string(),
        platform: "linux".to_string(),
        host_model: String::new(),
        host_model_source: String::new(),
        in_container: detect_linux_container(root),
    };
    let mut sources = Vec::new();
    let os_rel = fs::read_to_string(root.join("etc/os-release"))
        .or_else(|_| fs::read_to_string(root.join("usr/lib/os-release")));
    if let Ok(content) = os_rel {
        let (name, id, ver) = parse_os_release(&content);
        info.os_name = name;
        info.os_id = id;
        info.version = ver;
        sources.push("linux:etc_os_release");
    }
    if let Ok(rel) = fs::read_to_string(root.join("proc/sys/kernel/osrelease")) {
        let trimmed = rel.trim();
        if !trimmed.is_empty() {
            info.kernel_version = trimmed.to_string();
            sources.push("linux:proc_osrelease");
        }
    }
    let prod = sanitize_firmware_string(&read_trimmed(&root.join("sys/class/dmi/id/product_name")));
    let vendor = sanitize_firmware_string(&read_trimmed(&root.join("sys/class/dmi/id/sys_vendor")));
    if !prod.is_empty() {
        info.host_model = if !vendor.is_empty()
            && !prod
                .to_ascii_lowercase()
                .starts_with(&vendor.to_ascii_lowercase())
        {
            format!("{vendor} {prod}")
        } else {
            prod
        };
        info.host_model_source = "linux:sysfs_dmi".into();
    } else if let Ok(dt) = fs::read_to_string(root.join("proc/device-tree/model")) {
        let cleaned = sanitize_firmware_string(&dt);
        if !cleaned.is_empty() {
            info.host_model = cleaned;
            info.host_model_source = "linux:device_tree".into();
        }
    }

    if info.os_name.is_empty() && info.kernel_version.is_empty() {
        return Section {
            quality: QUALITY_TRANSIENT_ERROR.into(),
            source: "linux:etc_os_release".into(),
            observed_at: now.into(),
            error: "unable to read os-release or kernel version".into(),
            value: None,
        };
    }
    if info.os_name.is_empty() {
        info.os_name = "Linux".into();
    }
    Section {
        quality: QUALITY_OBSERVED.into(),
        source: sources.join("+"),
        observed_at: now.into(),
        error: String::new(),
        value: Some(info),
    }
}

#[cfg(target_os = "linux")]
fn parse_os_release(content: &str) -> (String, String, String) {
    let mut pretty = String::new();
    let mut name = String::new();
    let mut ver = String::new();
    let mut id = String::new();
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = trimmed.split_once('=') {
            let val = v.trim().trim_matches(|c| c == '"' || c == '\'').to_string();
            match k.trim() {
                "PRETTY_NAME" => pretty = val,
                "NAME" => name = val,
                "VERSION_ID" => ver = val,
                "ID" => id = val.to_ascii_lowercase(),
                _ => {}
            }
        }
    }
    let os_name = if !pretty.is_empty() {
        pretty
    } else if !name.is_empty() {
        format!("{name} {ver}").trim().to_string()
    } else {
        id.clone()
    };
    (os_name, id, ver)
}

#[cfg(target_os = "linux")]
fn detect_linux_container(root: &Path) -> bool {
    if root.join(".dockerenv").exists() || root.join("run/.containerenv").exists() {
        return true;
    }
    if let Ok(cg) = fs::read_to_string(root.join("proc/1/cgroup")) {
        let lower = cg.to_ascii_lowercase();
        if lower.contains("docker")
            || lower.contains("kubepods")
            || lower.contains("containerd")
            || lower.contains("lxc")
        {
            return true;
        }
    }
    false
}

#[cfg(target_os = "linux")]
fn collect_linux_cpu(root: &Path, now: &str) -> Section<CpuInfo> {
    let mut info = CpuInfo {
        model_name: String::new(),
        vendor: String::new(),
        architecture: std::env::consts::ARCH.to_string(),
        sockets: 0,
        physical_cores: 0,
        logical_cores: 0,
        max_freq_mhz: 0,
    };
    let mut sources = Vec::new();

    let cpu_dir = root.join("sys/devices/system/cpu");
    if let Ok(entries) = fs::read_dir(&cpu_dir) {
        let mut sockets = BTreeSet::new();
        let mut cores = BTreeSet::new();
        let mut logical = 0usize;
        let mut max_khz = 0u64;
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if let Some(rest) = name.strip_prefix("cpu") {
                if rest.parse::<u32>().is_ok() {
                    logical += 1;
                    let topo = entry.path().join("topology");
                    let pkg = read_trimmed(&topo.join("physical_package_id"));
                    let core = read_trimmed(&topo.join("core_id"));
                    if !pkg.is_empty() {
                        sockets.insert(pkg.clone());
                        if !core.is_empty() {
                            cores.insert(format!("{pkg}:{core}"));
                        }
                    }
                    if let Ok(khz) =
                        read_trimmed(&entry.path().join("cpufreq/cpuinfo_max_freq")).parse::<u64>()
                    {
                        if khz > max_khz {
                            max_khz = khz;
                        }
                    }
                }
            }
        }
        if logical > 0 {
            info.logical_cores = logical;
            info.sockets = sockets.len().max(1);
            info.physical_cores = if cores.is_empty() { logical } else { cores.len() };
            info.max_freq_mhz = max_khz / 1000;
            sources.push("linux:sysfs_cpu_topology");
        }
    }

    if let Ok(raw) = fs::read_to_string(root.join("proc/cpuinfo")) {
        let mut proc_logical = 0usize;
        for line in raw.lines() {
            let Some((k, v)) = line.split_once(':') else {
                continue;
            };
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim();
            match key.as_str() {
                "processor" => proc_logical += 1,
                "model name" | "cpu model" | "hardware" => {
                    if info.model_name.is_empty() && !val.is_empty() {
                        info.model_name = val.to_string();
                    }
                }
                "vendor_id" | "cpu implementer" => {
                    if info.vendor.is_empty() && !val.is_empty() {
                        info.vendor = match val.to_ascii_lowercase().as_str() {
                            "0x70" => "Phytium".into(),
                            "0x48" => "HiSilicon".into(),
                            "0x41" => "ARM".into(),
                            _ => val.to_string(),
                        };
                    }
                }
                "cpu mhz" => {
                    if info.max_freq_mhz == 0 {
                        if let Ok(f) = val.parse::<f64>() {
                            if f > 0.0 {
                                info.max_freq_mhz = f as u64;
                            }
                        }
                    }
                }
                _ => {}
            }
        }
        if info.logical_cores == 0 && proc_logical > 0 {
            info.logical_cores = proc_logical;
            info.physical_cores = proc_logical;
            info.sockets = 1;
        }
        sources.push("linux:proc_cpuinfo");
    }

    if info.logical_cores == 0 && info.model_name.is_empty() {
        return Section {
            quality: QUALITY_TRANSIENT_ERROR.into(),
            source: "linux:sysfs_cpu_topology+proc_cpuinfo".into(),
            observed_at: now.into(),
            error: "unable to read CPU topology or /proc/cpuinfo".into(),
            value: None,
        };
    }
    if info.sockets == 0 {
        info.sockets = 1;
    }
    Section {
        quality: QUALITY_OBSERVED.into(),
        source: sources.join("+"),
        observed_at: now.into(),
        error: String::new(),
        value: Some(info),
    }
}

#[cfg(target_os = "linux")]
fn collect_linux_memory(root: &Path, now: &str, include_serials: bool) -> Section<MemoryInfo> {
    let mut mem = MemoryInfo {
        os_visible_bytes: None,
        os_visible_source: String::new(),
        os_visible_quality: QUALITY_TRANSIENT_ERROR.into(),
        os_visible_error: String::new(),
        physical_installed_bytes: None,
        physical_source: String::new(),
        physical_quality: QUALITY_UNSUPPORTED.into(),
        physical_error: String::new(),
        modules: Vec::new(),
    };
    let mut sources = Vec::new();

    match fs::read_to_string(root.join("proc/meminfo")) {
        Ok(raw) => {
            if let Some(total) = parse_mem_total_bytes(&raw) {
                mem.os_visible_bytes = Some(total);
                mem.os_visible_source = "linux:proc_meminfo".into();
                mem.os_visible_quality = QUALITY_OBSERVED.into();
                sources.push("linux:proc_meminfo");
            } else {
                mem.os_visible_error = "MemTotal missing in /proc/meminfo".into();
            }
        }
        Err(e) => {
            mem.os_visible_quality = classify_io_err(&e).into();
            mem.os_visible_error = e.to_string();
        }
    }

    match fs::read(root.join("sys/firmware/dmi/tables/DMI")) {
        Ok(raw_dmi) if !raw_dmi.is_empty() => {
            let sm = parse_smbios_table(&raw_dmi, "linux:smbios_dmi_table", include_serials);
            if !sm.modules.is_empty() {
                let total: u64 = sm.modules.iter().map(|m| m.capacity_bytes).sum();
                mem.physical_installed_bytes = Some(total);
                mem.physical_source = "linux:smbios_dmi_table".into();
                mem.physical_quality = QUALITY_OBSERVED.into();
                mem.modules = sm.modules;
                sources.push("linux:smbios_dmi_table");
            } else {
                mem.physical_quality = QUALITY_UNSUPPORTED.into();
                mem.physical_error = "SMBIOS table contains no populated Type 17 modules".into();
            }
        }
        Ok(_) => {
            mem.physical_quality = QUALITY_UNSUPPORTED.into();
        }
        Err(e) => {
            mem.physical_quality = classify_io_err(&e).into();
            mem.physical_error = e.to_string();
        }
    }

    let sec_quality = if mem.os_visible_quality == QUALITY_OBSERVED
        || mem.physical_quality == QUALITY_OBSERVED
    {
        QUALITY_OBSERVED
    } else if mem.os_visible_quality == QUALITY_PERMISSION_DENIED {
        QUALITY_PERMISSION_DENIED
    } else {
        QUALITY_TRANSIENT_ERROR
    };
    let source = if sources.is_empty() {
        "linux:proc_meminfo".to_string()
    } else {
        sources.join("+")
    };
    Section {
        quality: sec_quality.into(),
        source,
        observed_at: now.into(),
        error: String::new(),
        value: Some(mem),
    }
}

#[cfg(target_os = "linux")]
fn parse_mem_total_bytes(content: &str) -> Option<u64> {
    for line in content.lines() {
        let Some((k, rest)) = line.split_once(':') else {
            continue;
        };
        if k.trim() != "MemTotal" {
            continue;
        }
        let mut parts = rest.split_whitespace();
        let num = parts.next()?.parse::<u64>().ok()?;
        let unit = parts.next().unwrap_or("");
        return Some(if unit.eq_ignore_ascii_case("kB") {
            num.saturating_mul(1024)
        } else {
            num
        });
    }
    None
}

#[cfg(target_os = "linux")]
fn collect_linux_disks(root: &Path, now: &str, include_serials: bool) -> Section<Vec<DiskInfo>> {
    let block_dir = root.join("sys/block");
    let entries = match fs::read_dir(&block_dir) {
        Ok(e) => e,
        Err(e) => {
            return Section {
                quality: classify_io_err(&e).into(),
                source: "linux:sysfs_block".into(),
                observed_at: now.into(),
                error: e.to_string(),
                value: None,
            }
        }
    };

    let mut used_udev = false;
    let mut disks = Vec::new();
    for entry in entries.flatten() {
        let dev = entry.file_name().to_string_lossy().into_owned();
        if is_ignored_block_dev(&dev) {
            continue;
        }
        let dev_path = entry.path();
        if dev_path.join("partition").exists() {
            continue;
        }
        let sectors = match read_trimmed(&dev_path.join("size")).parse::<u64>() {
            Ok(s) if s > 0 => s,
            _ => continue,
        };
        let capacity_bytes = sectors.saturating_mul(512);

        let udev = read_udev_block_props(root, &dev_path);
        if !udev.is_empty() {
            used_udev = true;
        }

        let model = sanitize_firmware_string(
            udev.get("ID_MODEL")
                .map(String::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or(&read_trimmed(&dev_path.join("device/model"))),
        );
        let vendor = sanitize_firmware_string(
            udev.get("ID_VENDOR")
                .map(String::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or(&read_trimmed(&dev_path.join("device/vendor"))),
        );
        let wwn = sanitize_firmware_string(
            udev.get("ID_WWN")
                .map(String::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or(&read_trimmed(&dev_path.join("device/wwid"))),
        );
        let raw_serial = sanitize_firmware_string(
            udev.get("ID_SERIAL_SHORT")
                .map(String::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or(&read_trimmed(&dev_path.join("device/serial"))),
        );
        let bus = detect_linux_bus(&dev, &dev_path, udev.get("ID_BUS").map(String::as_str));
        // Removable USB storage is inventoried under sections.usb_devices (usb_storage)
        // to match Windows behavior and prevent duplicate disk + usb_storage audit events.
        if bus == "USB" {
            continue;
        }
        let media = if bus == "NVMe" {
            "NVMe"
        } else if udev.get("ID_SSD").is_some_and(|v| v == "1") {
            "SSD"
        } else {
            match read_trimmed(&dev_path.join("queue/rotational")).as_str() {
                "0" => "SSD",
                "1" => "HDD",
                _ => "Unknown",
            }
        }
        .to_string();

        let combined = format!("{vendor} {model}").to_ascii_lowercase();
        let is_virtual = bus == "VirtIO"
            || dev.starts_with("vd")
            || dev.starts_with("xvd")
            || ["qemu", "virtio", "vmware", "vbox", "virtual disk", "xen"]
                .iter()
                .any(|m| combined.contains(m));

        let disk_key = if !wwn.is_empty() {
            format!("wwn:{}", wwn.to_ascii_lowercase().replace(' ', "_"))
        } else if !raw_serial.is_empty() {
            format!(
                "serial:{}:{}",
                bus.to_ascii_lowercase(),
                raw_serial.to_ascii_lowercase().replace(' ', "_")
            )
        } else if !model.is_empty() {
            format!(
                "sysfs:{}:{}",
                dev,
                model.to_ascii_lowercase().replace(' ', "_")
            )
        } else {
            format!("sysfs:{dev}")
        };

        disks.push(DiskInfo {
            disk_key,
            device_name: dev,
            model,
            vendor,
            bus_type: bus,
            media_type: media,
            capacity_bytes,
            serial_no: if include_serials { raw_serial } else { String::new() },
            wwn,
            is_virtual,
            source: if udev.is_empty() {
                "linux:sysfs_block".into()
            } else {
                "linux:sysfs_block+udev_db".into()
            },
            quality: QUALITY_OBSERVED.into(),
        });
    }
    disks.sort_by(|a, b| {
        a.disk_key
            .cmp(&b.disk_key)
            .then_with(|| a.device_name.cmp(&b.device_name))
    });
    Section {
        quality: QUALITY_OBSERVED.into(),
        source: if used_udev {
            "linux:sysfs_block+udev_db".into()
        } else {
            "linux:sysfs_block".into()
        },
        observed_at: now.into(),
        error: String::new(),
        value: Some(disks),
    }
}

#[cfg(target_os = "linux")]
fn is_ignored_block_dev(dev: &str) -> bool {
    const PREFIXES: &[&str] = &[
        "loop", "ram", "zram", "dm-", "md", "sr", "fd", "nbd", "mtd", "bcache",
    ];
    PREFIXES.iter().any(|p| dev.starts_with(p))
        || (dev.starts_with("mmcblk") && dev.contains("boot"))
}

#[cfg(target_os = "linux")]
pub(crate) fn read_udev_props(root: &Path, kind: char, dev_num: &str) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    let trimmed = dev_num.trim();
    if !trimmed.contains(':') {
        return map;
    }
    let Ok(raw) = fs::read_to_string(root.join("run/udev/data").join(format!("{kind}{trimmed}")))
    else {
        return map;
    };
    for line in raw.lines() {
        if let Some(rest) = line.strip_prefix("E:") {
            if let Some((k, v)) = rest.split_once('=') {
                map.insert(k.trim().to_string(), v.trim().to_string());
            }
        }
    }
    map
}

#[cfg(target_os = "linux")]
fn read_udev_block_props(root: &Path, dev_path: &Path) -> BTreeMap<String, String> {
    let dev_num = read_trimmed(&dev_path.join("dev"));
    read_udev_props(root, 'b', &dev_num)
}

#[cfg(target_os = "linux")]
fn detect_linux_bus(dev: &str, dev_path: &Path, udev_bus: Option<&str>) -> String {
    if let Some(b) = udev_bus {
        match b.trim().to_ascii_lowercase().as_str() {
            "nvme" => return "NVMe".into(),
            "ata" | "sata" => return "SATA".into(),
            "usb" => return "USB".into(),
            "scsi" => return "SCSI".into(),
            "mmc" => return "MMC".into(),
            _ => {}
        }
    }
    if dev.starts_with("nvme") {
        return "NVMe".into();
    }
    if dev.starts_with("vd") {
        return "VirtIO".into();
    }
    if dev.starts_with("mmcblk") {
        return "MMC".into();
    }
    if let Ok(target) = fs::read_link(dev_path) {
        let lower = target.to_string_lossy().to_ascii_lowercase();
        if lower.contains("nvme") {
            return "NVMe".into();
        }
        if lower.contains("virtio") {
            return "VirtIO".into();
        }
        if lower.contains("usb") {
            return "USB".into();
        }
        if lower.contains("ata") {
            return "SATA".into();
        }
        if lower.contains("mmc") {
            return "MMC".into();
        }
    }
    "SCSI".into()
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn write_fixture(root: &Path, rel: &str, data: &[u8]) {
        let p = root.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, data).unwrap();
    }

    fn build_smbios_dimms(mibs: &[u16]) -> Vec<u8> {
        let mut out = Vec::new();
        for (i, &mib) in mibs.iter().enumerate() {
            let mut rec = vec![0u8; 0x22];
            rec[0] = 17;
            rec[1] = 0x22;
            rec[0x0C..0x0E].copy_from_slice(&mib.to_le_bytes());
            rec[0x10] = 1;
            rec[0x11] = 2;
            rec[0x12] = 0x1A; // DDR4
            rec[0x15..0x17].copy_from_slice(&3200u16.to_le_bytes());
            rec[0x17] = 3;
            rec[0x18] = 4;
            rec[0x1A] = 5;
            rec[0x20..0x22].copy_from_slice(&3200u16.to_le_bytes());
            out.extend_from_slice(&rec);
            let s = format!("DIMM_A{}\0BANK 0\0Samsung\0SYNTHSN{}\0M471A\0\0", i + 1, i + 1);
            out.extend_from_slice(s.as_bytes());
        }
        out.extend_from_slice(&[127, 4, 0, 0, 0, 0]);
        out
    }

    #[test]
    fn linux_fixture_separates_memory_and_excludes_partitions() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        write_fixture(
            root,
            "etc/os-release",
            b"PRETTY_NAME=\"Kylin Linux Advanced Server V10\"\nID=kylin\nVERSION_ID=\"V10\"\n",
        );
        write_fixture(root, "proc/sys/kernel/osrelease", b"4.19.90-ky10.aarch64\n");
        write_fixture(root, "proc/device-tree/model", b"Phytium FT-2000/4\0");
        write_fixture(root, "proc/cpuinfo", b"processor\t: 0\nCPU implementer\t: 0x70\nHardware\t: Phytium,FT-2000/4\n");
        write_fixture(root, "proc/meminfo", b"MemTotal:       16464032 kB\n");
        write_fixture(root, "sys/firmware/dmi/tables/DMI", &build_smbios_dimms(&[8192, 8192]));
        write_fixture(root, "sys/block/nvme0n1/size", b"1000215216\n");
        write_fixture(root, "sys/block/nvme0n1/dev", b"259:0\n");
        write_fixture(root, "sys/block/nvme0n1/device/model", b"YMTC PC300\n");
        write_fixture(root, "run/udev/data/b259:0", b"E:ID_BUS=nvme\nE:ID_WWN=eui.0025385a01234567\n");
        write_fixture(root, "sys/block/sda1/size", b"204800\n");
        write_fixture(root, "sys/block/sda1/partition", b"1\n");
        write_fixture(root, "sys/block/loop0/size", b"102400\n");

        let snap = collect_linux_from_root(
            root,
            CollectOptions {
                snapshot_id: "rs-snap-01".into(),
                trigger: "manual".into(),
                client_core: "rust".into(),
                client_gui: "cpui".into(),
                client_version: "0.1.0".into(),
                include_serials: false,
            },
        );
        assert_eq!(snap.schema_version, SCHEMA_VERSION);
        assert_eq!(snap.completeness, COMPLETENESS_COMPLETE);
        let mem = snap.sections.memory.value.as_ref().unwrap();
        assert_eq!(mem.os_visible_bytes, Some(16464032 * 1024));
        assert_eq!(mem.physical_installed_bytes, Some(16 * 1024 * 1024 * 1024));
        assert_eq!(mem.modules.len(), 2);
        let disks = snap.sections.disks.value.as_ref().unwrap();
        assert_eq!(disks.len(), 1);
        assert_eq!(disks[0].device_name, "nvme0n1");
        assert!(!disks[0].is_virtual);
    }

    #[test]
    fn permission_denied_smbios_marks_partial_without_fabricating_physical() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        write_fixture(root, "etc/os-release", b"PRETTY_NAME=\"Test Linux\"\nID=test\n");
        write_fixture(root, "proc/cpuinfo", b"processor\t: 0\nmodel name\t: Test CPU\n");
        write_fixture(root, "proc/meminfo", b"MemTotal:        4194304 kB\n");
        write_fixture(root, "sys/firmware/dmi/tables/DMI", &[1, 2, 3]);
        fs::create_dir_all(root.join("sys/block")).unwrap();
        let dmi = root.join("sys/firmware/dmi/tables/DMI");
        fs::set_permissions(&dmi, fs::Permissions::from_mode(0o000)).unwrap();

        let snap = collect_linux_from_root(root, CollectOptions::default());
        let _ = fs::set_permissions(&dmi, fs::Permissions::from_mode(0o600));
        let mem = snap.sections.memory.value.as_ref().unwrap();
        assert_eq!(mem.os_visible_bytes, Some(4194304 * 1024));
        assert_eq!(mem.physical_installed_bytes, None);
        assert_eq!(snap.completeness, COMPLETENESS_PARTIAL);
    }

    fn build_smbios_extended_ddr5() -> Vec<u8> {
        let mut out = Vec::new();
        // Type 17 #1: 64 GiB extended size (0x7FFF -> 65536 MiB) DDR5 @ 4800 MT/s
        let mut ext = vec![0u8; 0x22];
        ext[0] = 17;
        ext[1] = 0x22;
        ext[0x0C..0x0E].copy_from_slice(&0x7FFFu16.to_le_bytes());
        ext[0x10] = 1;
        ext[0x11] = 2;
        ext[0x12] = 0x22; // DDR5
        ext[0x15..0x17].copy_from_slice(&4800u16.to_le_bytes());
        ext[0x17] = 3;
        ext[0x18] = 4;
        ext[0x1A] = 5;
        ext[0x1C..0x20].copy_from_slice(&65536u32.to_le_bytes());
        ext[0x20..0x22].copy_from_slice(&4800u16.to_le_bytes());
        out.extend_from_slice(&ext);
        out.extend_from_slice(b"DIMM_B1\0NODE 0\0SK Hynix\0SN-DDR5-64G-01\0HMCG94\0\0");

        // Type 17 #2: 16 GiB standard DDR5
        let mut std_mod = vec![0u8; 0x22];
        std_mod[0] = 17;
        std_mod[1] = 0x22;
        std_mod[0x0C..0x0E].copy_from_slice(&16384u16.to_le_bytes());
        std_mod[0x10] = 1;
        std_mod[0x11] = 2;
        std_mod[0x12] = 0x22;
        std_mod[0x15..0x17].copy_from_slice(&4800u16.to_le_bytes());
        std_mod[0x17] = 3;
        std_mod[0x18] = 4;
        std_mod[0x1A] = 5;
        std_mod[0x20..0x22].copy_from_slice(&4800u16.to_le_bytes());
        out.extend_from_slice(&std_mod);
        out.extend_from_slice(b"DIMM_B2\0NODE 1\0Micron\0SN-DDR5-16G-02\0MTC8C1\0\0");

        // Type 17 #3: Unknown size (0xFFFF) MUST be ignored
        let mut unk = vec![0u8; 0x1B];
        unk[0] = 17;
        unk[1] = 0x1B;
        unk[0x0C..0x0E].copy_from_slice(&0xFFFFu16.to_le_bytes());
        out.extend_from_slice(&unk);
        out.extend_from_slice(&[0, 0]);

        // End-of-table
        out.extend_from_slice(&[127, 4, 0, 0, 0, 0]);
        out
    }

    #[test]
    fn linux_fixture_multi_socket_extended_smbios_and_serial_opt_in() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();

        write_fixture(
            root,
            "etc/os-release",
            b"NAME=\"UnionTech OS Server\"\nVERSION_ID=\"20\"\nID=\"uos\"\nPRETTY_NAME=\"UnionTech OS Server 20 (1060e)\"\n",
        );
        write_fixture(root, "proc/sys/kernel/osrelease", b"5.10.0-74.uel20.x86_64\n");
        write_fixture(root, "sys/class/dmi/id/sys_vendor", b"Hygon\n");
        write_fixture(root, "sys/class/dmi/id/product_name", b"W5280 Workstation\n");

        // 2 sockets x 2 physical cores x 2 threads = 8 logical CPUs
        for (id, pkg, core) in [
            ("0", "0", "0"),
            ("1", "0", "0"),
            ("2", "0", "1"),
            ("3", "0", "1"),
            ("4", "1", "0"),
            ("5", "1", "0"),
            ("6", "1", "1"),
            ("7", "1", "1"),
        ] {
            write_fixture(
                root,
                &format!("sys/devices/system/cpu/cpu{id}/topology/physical_package_id"),
                format!("{pkg}\n").as_bytes(),
            );
            write_fixture(
                root,
                &format!("sys/devices/system/cpu/cpu{id}/topology/core_id"),
                format!("{core}\n").as_bytes(),
            );
            write_fixture(
                root,
                &format!("sys/devices/system/cpu/cpu{id}/cpufreq/cpuinfo_max_freq"),
                b"3400000\n",
            );
        }
        write_fixture(
            root,
            "proc/cpuinfo",
            b"processor\t: 0\nvendor_id\t: HygonGenuine\nmodel name\t: Hygon C86 7285 32-core Processor\n",
        );

        write_fixture(root, "proc/meminfo", b"MemTotal:       82313216 kB\n");
        write_fixture(root, "sys/firmware/dmi/tables/DMI", &build_smbios_extended_ddr5());

        // Disks: SATA SSD (udev), SATA HDD (sysfs), VMware virtual disk, plus ignored pseudo-devices
        write_fixture(root, "sys/block/sda/size", b"1953525168\n");
        write_fixture(root, "sys/block/sda/dev", b"8:0\n");
        write_fixture(root, "sys/block/sda/queue/rotational", b"0\n");
        write_fixture(root, "sys/block/sda/device/model", b"Samsung SSD 870 EVO 1TB\n");
        write_fixture(
            root,
            "run/udev/data/b8:0",
            b"E:ID_BUS=ata\nE:ID_SSD=1\nE:ID_SERIAL_SHORT=SN-SATA-EVO-01\n",
        );
        write_fixture(root, "sys/block/sdb/size", b"7814037168\n");
        write_fixture(root, "sys/block/sdb/queue/rotational", b"1\n");
        write_fixture(root, "sys/block/sdb/device/model", b"WDC WD40EFAX\n");
        write_fixture(root, "sys/block/sdc/size", b"209715200\n");
        write_fixture(root, "sys/block/sdc/queue/rotational", b"0\n");
        write_fixture(root, "sys/block/sdc/device/vendor", b"VMware\n");
        write_fixture(root, "sys/block/sdc/device/model", b"Virtual disk\n");
        // Ignored entries
        write_fixture(root, "sys/block/zram0/size", b"16777216\n");
        write_fixture(root, "sys/block/sr0/size", b"2048\n");
        write_fixture(root, "sys/block/mmcblk0boot0/size", b"8192\n");
        write_fixture(root, "sys/block/nvme0n1p1/size", b"204800\n");
        write_fixture(root, "sys/block/nvme0n1p1/partition", b"1\n");
        write_fixture(root, "sys/block/sdd/size", b"0\n");

        let snap_no_serial = collect_linux_from_root(
            root,
            CollectOptions {
                snapshot_id: "rs-uos-noserial".into(),
                trigger: "scheduled".into(),
                client_core: "rust".into(),
                client_gui: "cpui".into(),
                client_version: "0.1.0-qa".into(),
                include_serials: false,
            },
        );
        assert_eq!(snap_no_serial.completeness, COMPLETENESS_COMPLETE);
        let os = snap_no_serial.sections.os.value.as_ref().unwrap();
        assert_eq!(os.host_model, "Hygon W5280 Workstation");
        assert_eq!(os.host_model_source, "linux:sysfs_dmi");

        let cpu = snap_no_serial.sections.cpu.value.as_ref().unwrap();
        assert_eq!(cpu.sockets, 2);
        assert_eq!(cpu.physical_cores, 4);
        assert_eq!(cpu.logical_cores, 8);
        assert_eq!(cpu.max_freq_mhz, 3400);

        let mem = snap_no_serial.sections.memory.value.as_ref().unwrap();
        assert_eq!(mem.physical_installed_bytes, Some(80 * 1024 * 1024 * 1024));
        assert_eq!(mem.modules.len(), 2);
        assert_eq!(mem.modules[0].memory_type, "DDR5");
        assert_eq!(mem.modules[0].speed_mts, 4800);
        assert_eq!(mem.modules[0].slot_key, "NODE 0/DIMM_B1");
        assert!(mem.modules[0].serial_no.is_empty());

        let disks = snap_no_serial.sections.disks.value.as_ref().unwrap();
        assert_eq!(disks.len(), 3);
        let sda = disks.iter().find(|d| d.device_name == "sda").unwrap();
        assert_eq!(sda.disk_key, "serial:sata:sn-sata-evo-01");
        assert_eq!(sda.media_type, "SSD");
        assert!(sda.serial_no.is_empty());
        assert!(!sda.is_virtual);
        let sdb = disks.iter().find(|d| d.device_name == "sdb").unwrap();
        assert_eq!(sdb.media_type, "HDD");
        let sdc = disks.iter().find(|d| d.device_name == "sdc").unwrap();
        assert!(sdc.is_virtual);

        let snap_with_serial = collect_linux_from_root(
            root,
            CollectOptions {
                snapshot_id: "rs-uos-serial".into(),
                trigger: "manual".into(),
                client_core: "rust".into(),
                client_gui: "cpui".into(),
                client_version: "0.1.0-qa".into(),
                include_serials: true,
            },
        );
        assert_eq!(
            snap_with_serial.sections.memory.value.as_ref().unwrap().modules[0].serial_no,
            "SN-DDR5-64G-01"
        );
        let sda_s = snap_with_serial
            .sections
            .disks
            .value
            .as_ref()
            .unwrap()
            .iter()
            .find(|d| d.device_name == "sda")
            .unwrap();
        assert_eq!(sda_s.serial_no, "SN-SATA-EVO-01");

        // Verify JSON wire format matches Go/server camelCase contract.
        let json_val = serde_json::to_value(&snap_no_serial).unwrap();
        assert_eq!(json_val["schemaVersion"], SCHEMA_VERSION);
        assert_eq!(json_val["snapshotId"], "rs-uos-noserial");
        assert_eq!(json_val["sections"]["memory"]["value"]["physicalInstalledBytes"], 80u64 * 1024 * 1024 * 1024);
    }

    #[test]
    fn linux_empty_root_marks_failed_completeness() {
        let tmp = tempfile::tempdir().unwrap();
        let snap = collect_linux_from_root(tmp.path(), CollectOptions::default());
        assert_eq!(snap.completeness, COMPLETENESS_FAILED);
        assert_ne!(snap.sections.os.quality, QUALITY_OBSERVED);
        assert_ne!(snap.sections.cpu.quality, QUALITY_OBSERVED);
        assert_ne!(snap.sections.memory.quality, QUALITY_OBSERVED);
        assert_eq!(snap.sections.disks.quality, QUALITY_UNSUPPORTED);
    }

    #[test]
    fn smbios_truncated_and_placeholder_inputs_safe() {
        for raw in [
            &[][..],
            &[17, 2][..],
            &[17, 0x22, 1, 2][..],
            &[1, 6, 0, 0, 1, 2, b'A', b'B'][..],
        ] {
            let info = parse_smbios_table(raw, "test:smbios", true);
            assert!(info.modules.is_empty());
        }
        for placeholder in [
            "To Be Filled By O.E.M.",
            "Default string",
            "00000000",
            "FFFFFFFF",
            "Not Specified",
        ] {
            assert!(sanitize_firmware_string(placeholder).is_empty());
        }
    }

    #[test]
    fn local_linux_host_smoke() {
        let snap = collect(CollectOptions {
            trigger: "manual".into(),
            client_core: "rust".into(),
            client_gui: "cpui".into(),
            client_version: "0.1.0-qa".into(),
            ..Default::default()
        });
        assert_eq!(snap.schema_version, SCHEMA_VERSION);
        assert_eq!(snap.sections.os.quality, QUALITY_OBSERVED);
        assert_eq!(snap.sections.cpu.quality, QUALITY_OBSERVED);
        let mem = snap.sections.memory.value.as_ref().unwrap();
        assert!(mem.os_visible_bytes.unwrap_or(0) > 0);
    }
}

mod extras;
pub mod hotplug;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(any(windows, test))]
mod windows;
