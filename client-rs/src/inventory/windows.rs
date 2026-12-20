use super::*;

const CPU_SOURCE: &str = "win32:IsWow64Process2+GetActiveProcessorCount";
const VISIBLE_SOURCE: &str = "win32:GlobalMemoryStatusEx";
const INSTALLED_SOURCE: &str = "win32:GetPhysicallyInstalledSystemMemory";
const VOLUME_SOURCE: &str = "win32:GetDiskFreeSpaceExW:caller-visible-fixed-volume";

#[derive(Default)]
struct Readings {
    architecture: Option<&'static str>,
    logical: u32,
    visible_memory: Option<u64>,
    installed_memory_kib: Option<u64>,
    volumes: Option<Vec<FixedVolume>>,
    incomplete_volumes: bool,
}

#[cfg(windows)]
pub(super) fn collect(opts: CollectOptions) -> Snapshot {
    snapshot(opts, native::read())
}

fn snapshot(opts: CollectOptions, data: Readings) -> Snapshot {
    let mut snapshot = collect_fallback(opts);
    let s = &mut snapshot.sections;
    let now = snapshot.collected_at.clone();
    s.os.source = CPU_SOURCE.into();
    if let Some(os) = &mut s.os.value {
        os.os_name = "Windows".into();
        os.os_id = "windows".into();
        os.platform = "windows".into();
        os.architecture = data.architecture.unwrap_or("unknown").into();
    }
    s.cpu.source = CPU_SOURCE.into();
    if let Some(architecture) = data.architecture {
        s.cpu.quality = QUALITY_OBSERVED.into();
        s.cpu.error = if data.logical == 0 {
            "logical processor count unavailable; model and physical topology not collected"
        } else {
            "model and physical topology not collected"
        }
        .into();
        s.cpu.value = Some(CpuInfo {
            model_name: String::new(),
            vendor: String::new(),
            architecture: architecture.into(),
            sockets: 0,
            physical_cores: 0,
            logical_cores: data.logical as usize,
            max_freq_mhz: 0,
        });
    } else {
        s.cpu.quality = QUALITY_TRANSIENT_ERROR.into();
        s.cpu.error = "native CPU architecture unavailable or unrecognized".into();
    }
    let visible = data.visible_memory.filter(|&value| value != 0);
    let installed = data
        .installed_memory_kib
        .and_then(|kib| kib.checked_mul(1024))
        .filter(|&value| value != 0 && visible.is_none_or(|smaller| value >= smaller));
    let quality = |n: Option<u64>| {
        if n.is_some() {
            QUALITY_OBSERVED
        } else {
            QUALITY_TRANSIENT_ERROR
        }
        .to_string()
    };
    let reason = |n: Option<u64>, message: &str| {
        if n.is_some() {
            String::new()
        } else {
            message.into()
        }
    };
    s.memory = Section {
        quality: if visible.is_some() || installed.is_some() {
            QUALITY_OBSERVED
        } else {
            QUALITY_TRANSIENT_ERROR
        }
        .into(),
        source: "win32:physical-memory-totals".into(),
        observed_at: now.clone(),
        error: String::new(),
        value: Some(MemoryInfo {
            os_visible_bytes: visible,
            os_visible_source: VISIBLE_SOURCE.into(),
            os_visible_quality: quality(visible),
            os_visible_error: reason(visible, "OS-visible physical RAM total unavailable"),
            physical_installed_bytes: installed,
            physical_source: INSTALLED_SOURCE.into(),
            physical_quality: quality(installed),
            physical_error: reason(installed, "firmware RAM total unavailable or inconsistent"),
            modules: vec![],
        }),
    };
    s.disks.source = "win32:physical-disk-not-collected".into();
    s.disks.error = "logical volumes do not identify physical disks".into();
    let (volume_quality, volume_error) = if data.volumes.is_none() {
        (QUALITY_TRANSIENT_ERROR, "logical drive mask unavailable")
    } else if data.incomplete_volumes {
        (
            QUALITY_TRANSIENT_ERROR,
            "one or more fixed volumes could not be measured",
        )
    } else {
        (QUALITY_OBSERVED, "")
    };
    s.windows_fixed_volumes = Some(Section {
        quality: volume_quality.into(),
        source: VOLUME_SOURCE.into(),
        observed_at: now,
        error: volume_error.into(),
        value: data.volumes,
    });
    snapshot.completeness = compute_completeness(s);
    snapshot
}

fn native_arch(machine: u16) -> Option<&'static str> {
    match machine {
        0x014c => Some("x86"),
        0x8664 => Some("x86_64"),
        0xaa64 => Some("aarch64"),
        0x01c4 => Some("arm"),
        _ => None,
    }
}

// A fixed drive may still be a DOS alias. Only submit a volume GUID path
// returned by the OS, using the documented \\?\Volume{GUID}\ shape.
fn is_local_volume_guid(path: &[u16]) -> bool {
    let prefix = r"\\?\Volume{";
    let tail = [b'}' as u16, b'\\' as u16];
    if path.len() != prefix.len() + 36 + 2
        || !path
            .iter()
            .take(prefix.len())
            .copied()
            .eq(prefix.encode_utf16())
        || !path.ends_with(&tail)
    {
        return false;
    }
    path[prefix.len()..prefix.len() + 36]
        .iter()
        .enumerate()
        .all(|(i, &v)| {
            u8::try_from(v).is_ok_and(|ascii| {
                if matches!(i, 8 | 13 | 18 | 23) {
                    ascii == b'-'
                } else {
                    ascii.is_ascii_hexdigit()
                }
            })
        })
}

#[cfg(windows)]
mod native {
    use super::*;
    use std::{mem::size_of, ptr::null_mut};
    use windows_sys::Win32::{
        Storage::FileSystem::{
            GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives, GetVolumeNameForVolumeMountPointW,
        },
        System::{
            SystemInformation::{
                GetPhysicallyInstalledSystemMemory, GlobalMemoryStatusEx, MEMORYSTATUSEX,
            },
            Threading::{
                GetActiveProcessorCount, GetCurrentProcess, IsWow64Process2, ALL_PROCESSOR_GROUPS,
            },
            WindowsProgramming::DRIVE_FIXED,
        },
    };

    pub(super) fn read() -> Readings {
        let (mut guest, mut host, mut installed_kib) = (0, 0, 0);
        // All out pointers refer to correctly-sized writable stack data.
        let mut memory: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
        memory.dwLength = size_of::<MEMORYSTATUSEX>() as u32;
        // GetCurrentProcess returns a process pseudohandle and needs no close.
        let architecture =
            if unsafe { IsWow64Process2(GetCurrentProcess(), &mut guest, &mut host) } != 0 {
                native_arch(host)
            } else {
                None
            };
        let logical = unsafe { GetActiveProcessorCount(ALL_PROCESSOR_GROUPS) };
        let visible_memory =
            (unsafe { GlobalMemoryStatusEx(&mut memory) } != 0).then_some(memory.ullTotalPhys);
        let installed_memory_kib =
            (unsafe { GetPhysicallyInstalledSystemMemory(&mut installed_kib) } != 0)
                .then_some(installed_kib);
        let (volumes, incomplete_volumes) = fixed_volumes();
        Readings {
            architecture,
            logical,
            visible_memory,
            installed_memory_kib,
            volumes,
            incomplete_volumes,
        }
    }

    fn fixed_volumes() -> (Option<Vec<FixedVolume>>, bool) {
        let mask = unsafe { GetLogicalDrives() };
        if mask == 0 {
            return (None, false);
        }
        let mut rows = Vec::new();
        let mut incomplete = false;
        let mut seen = std::collections::BTreeSet::new();
        for index in 0..26u8 {
            if mask & (1u32 << index) == 0 {
                continue;
            }
            let drive = b'A' + index;
            let root = [drive as u16, b':' as u16, b'\\' as u16, 0];
            // Only fixed-class mounts qualify; never measure network, optical, or removable types.
            if unsafe { GetDriveTypeW(root.as_ptr()) } != DRIVE_FIXED {
                continue;
            }
            let mut path = [0u16; 64];
            if unsafe {
                GetVolumeNameForVolumeMountPointW(
                    root.as_ptr(),
                    path.as_mut_ptr(),
                    path.len() as u32,
                )
            } == 0
            {
                incomplete = true;
                continue;
            }
            let Some(end) = path.iter().position(|&x| x == 0) else {
                incomplete = true;
                continue;
            };
            if !is_local_volume_guid(&path[..end]) {
                incomplete = true;
                continue;
            }
            if !seen.insert(
                path[..end]
                    .iter()
                    .map(|&v| (v as u8).to_ascii_lowercase())
                    .collect::<Vec<_>>(),
            ) {
                continue;
            }
            let mut total = 0;
            // Windows can return a quota-adjusted amount. Do not present it as raw disk capacity.
            if unsafe { GetDiskFreeSpaceExW(path.as_ptr(), null_mut(), &mut total, null_mut()) }
                == 0
                || total == 0
            {
                incomplete = true;
                continue;
            }
            rows.push(FixedVolume {
                mount_point: format!("{}:", drive as char),
                caller_visible_total_bytes: total,
            });
        }
        (Some(rows), incomplete)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_architecture_and_guid_paths_are_strict() {
        assert_eq!(native_arch(0xaa64), Some("aarch64"));
        assert_eq!(native_arch(0x8664), Some("x86_64"));
        assert_eq!(native_arch(0), None);
        let accepted = r"\\?\Volume{12345678-1234-DEAD-1234-123456789abc}\";
        assert!(is_local_volume_guid(
            &accepted.encode_utf16().collect::<Vec<_>>()
        ));
        for invalid in [
            r"\\server\share",
            r"\\?\UNC\server\share",
            r"C:\",
            r"\\?\Volume{12345678-1234-DEAX-1234-123456789abc}\",
        ] {
            assert!(!is_local_volume_guid(
                &invalid.encode_utf16().collect::<Vec<_>>()
            ));
        }
    }

    #[test]
    fn standalone_volume_totals_never_turn_into_physical_disk_reports() {
        let s = snapshot(
            CollectOptions::default(),
            Readings {
                architecture: Some("aarch64"),
                logical: 8,
                visible_memory: Some(4096),
                installed_memory_kib: Some(8),
                volumes: Some(vec![FixedVolume {
                    mount_point: "C:".into(),
                    caller_visible_total_bytes: 4096,
                }]),
                incomplete_volumes: true,
            },
        );
        let value = serde_json::to_value(s).unwrap();
        let sections = &value["sections"];
        assert_eq!(sections["os"]["value"]["architecture"], "aarch64");
        assert_eq!(sections["cpu"]["value"]["logicalCores"], 8);
        assert_eq!(sections["memory"]["value"]["osVisibleBytes"], 4096);
        assert_eq!(sections["memory"]["value"]["physicalInstalledBytes"], 8192);
        assert_eq!(sections["disks"]["quality"], QUALITY_UNSUPPORTED);
        assert!(sections["disks"].get("value").is_none());
        assert_eq!(
            sections["windowsFixedVolumes"]["quality"],
            QUALITY_TRANSIENT_ERROR
        );
        assert_eq!(
            sections["windowsFixedVolumes"]["value"][0]["callerVisibleTotalBytes"],
            4096
        );
        assert_eq!(value["completeness"], COMPLETENESS_PARTIAL);
    }

    #[test]
    fn unavailable_volume_list_is_omitted_but_successful_empty_list_is_explicit() {
        let missing = snapshot(CollectOptions::default(), Readings::default());
        let empty = snapshot(
            CollectOptions::default(),
            Readings {
                volumes: Some(vec![]),
                ..Default::default()
            },
        );
        let missing = serde_json::to_value(missing).unwrap();
        let empty = serde_json::to_value(empty).unwrap();
        assert!(missing["sections"]["windowsFixedVolumes"]
            .get("value")
            .is_none());
        assert_eq!(
            empty["sections"]["windowsFixedVolumes"]["value"],
            serde_json::json!([])
        );
        assert_eq!(
            missing["sections"]["windowsFixedVolumes"]["quality"],
            QUALITY_TRANSIENT_ERROR
        );
        assert_eq!(
            empty["sections"]["windowsFixedVolumes"]["quality"],
            QUALITY_OBSERVED
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_native_inventory_smoke() {
        let result = super::super::collect(CollectOptions::default());
        assert_eq!(result.sections.os.value.as_ref().unwrap().os_id, "windows");
        assert_ne!(
            result.sections.os.value.as_ref().unwrap().architecture,
            "unknown"
        );
        assert!(result
            .sections
            .memory
            .value
            .unwrap()
            .os_visible_bytes
            .is_some());
        assert!(result.sections.disks.value.is_none());
        if let Some(volumes) = result.sections.windows_fixed_volumes.unwrap().value {
            assert!(volumes.iter().all(|v| v.caller_visible_total_bytes > 0));
        }
    }

    #[test]
    fn absent_or_inconsistent_firmware_total_is_never_substituted() {
        for installed_memory_kib in [None, Some(0), Some(1), Some(u64::MAX)] {
            let s = snapshot(
                CollectOptions::default(),
                Readings {
                    visible_memory: Some(4096),
                    installed_memory_kib,
                    ..Default::default()
                },
            );
            let m = s.sections.memory.value.unwrap();
            assert_eq!(m.os_visible_bytes, Some(4096));
            assert_eq!(m.physical_installed_bytes, None);
            assert_eq!(m.physical_quality, QUALITY_TRANSIENT_ERROR);
            assert!(s.sections.cpu.value.is_none());
            assert!(s.sections.windows_fixed_volumes.unwrap().value.is_none());
        }
    }
}
