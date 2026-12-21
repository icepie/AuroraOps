use super::*;

const CPU_SOURCE: &str = "win32:IsWow64Process2+GetActiveProcessorCount";
const VISIBLE_SOURCE: &str = "win32:GlobalMemoryStatusEx";
const INSTALLED_SOURCE: &str = "win32:GetPhysicallyInstalledSystemMemory";
const VOLUME_SOURCE: &str = "win32:GetDiskFreeSpaceExW:caller-visible-fixed-volume";

#[derive(Default)]
struct Readings {
    architecture: Option<&'static str>,
    logical: u32,
    physical_cores: usize,
    sockets: usize,
    cpu_model: String,
    cpu_vendor: String,
    cpu_max_mhz: u64,
    os_name: String,
    os_version: String,
    kernel_version: String,
    visible_memory: Option<u64>,
    installed_memory_kib: Option<u64>,
    memory_modules: Vec<MemoryModule>,
    motherboard: Option<MotherboardInfo>,
    disks: Option<Vec<DiskInfo>>,
    gpus: Option<Vec<GpuInfo>>,
    nics: Option<Vec<NicInfo>>,
    monitors: Option<Vec<MonitorInfo>>,
    optical_drives: Option<Vec<OpticalDriveInfo>>,
    printers: Option<Vec<PrinterInfo>>,
    usb_devices: Option<Vec<UsbDeviceInfo>>,
    volumes: Option<Vec<FixedVolume>>,
    incomplete_volumes: bool,
}

#[cfg(windows)]
pub(super) fn collect(opts: CollectOptions) -> Snapshot {
    let include_serials = opts.include_serials;
    snapshot(opts, native::read(include_serials))
}

fn snapshot(opts: CollectOptions, data: Readings) -> Snapshot {
    let mut snapshot = collect_fallback(opts);
    let s = &mut snapshot.sections;
    let now = snapshot.collected_at.clone();

    s.os.source = if data.os_name.is_empty() {
        CPU_SOURCE.into()
    } else {
        "win32:registry_current_version+IsWow64Process2".into()
    };
    if let Some(os) = &mut s.os.value {
        os.os_name = if data.os_name.is_empty() {
            "Windows".into()
        } else {
            data.os_name.clone()
        };
        os.os_id = "windows".into();
        os.version = data.os_version.clone();
        os.kernel_version = data.kernel_version.clone();
        os.platform = "windows".into();
        os.architecture = data.architecture.unwrap_or("unknown").into();
        if let Some(mb) = &data.motherboard {
            let model = [mb.system_vendor.as_str(), mb.system_model.as_str()]
                .into_iter()
                .filter(|v| !v.is_empty())
                .collect::<Vec<_>>()
                .join(" ");
            if !model.is_empty() {
                os.host_model = model;
                os.host_model_source = "win32:smbios_rsmb".into();
            }
        }
    }

    s.cpu.source = if !data.cpu_model.is_empty() {
        "win32:smbios+registry+GetActiveProcessorCount".into()
    } else {
        CPU_SOURCE.into()
    };
    if let Some(architecture) = data.architecture {
        s.cpu.quality = QUALITY_OBSERVED.into();
        s.cpu.error = if data.logical == 0 {
            "logical processor count unavailable; model and physical topology not collected"
        } else if data.cpu_model.is_empty() {
            "model and physical topology not collected"
        } else {
            ""
        }
        .into();
        s.cpu.value = Some(CpuInfo {
            model_name: data.cpu_model.clone(),
            vendor: data.cpu_vendor.clone(),
            architecture: architecture.into(),
            sockets: data.sockets,
            physical_cores: data.physical_cores,
            logical_cores: data.logical as usize,
            max_freq_mhz: data.cpu_max_mhz,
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
        source: if data.memory_modules.is_empty() {
            "win32:physical-memory-totals".into()
        } else {
            "win32:physical-memory-totals+smbios_rsmb".into()
        },
        observed_at: now.clone(),
        error: String::new(),
        value: Some(MemoryInfo {
            os_visible_bytes: visible,
            os_visible_source: VISIBLE_SOURCE.into(),
            os_visible_quality: quality(visible),
            os_visible_error: reason(visible, "OS-visible physical RAM total unavailable"),
            physical_installed_bytes: installed,
            physical_source: if data.memory_modules.is_empty() {
                INSTALLED_SOURCE.into()
            } else {
                "win32:GetPhysicallyInstalledSystemMemory+smbios_rsmb".into()
            },
            physical_quality: quality(installed),
            physical_error: reason(installed, "firmware RAM total unavailable or inconsistent"),
            modules: data.memory_modules,
        }),
    };

    if let Some(disks) = data.disks {
        s.disks = Section {
            quality: QUALITY_OBSERVED.into(),
            source: "win32:setupdi_disk+ioctl_storage".into(),
            observed_at: now.clone(),
            error: String::new(),
            value: Some(disks),
        };
    } else {
        s.disks.source = "win32:physical-disk-not-collected".into();
        s.disks.error = "logical volumes do not identify physical disks".into();
    }

    if let Some(mb) = data.motherboard {
        s.motherboard = Some(Section {
            quality: QUALITY_OBSERVED.into(),
            source: "win32:smbios_rsmb".into(),
            observed_at: now.clone(),
            error: String::new(),
            value: Some(mb),
        });
    }
    if let Some(gpus) = data.gpus {
        s.gpus = Some(Section {
            quality: QUALITY_OBSERVED.into(),
            source: "win32:dxgi".into(),
            observed_at: now.clone(),
            error: String::new(),
            value: Some(gpus),
        });
    }
    if let Some(nics) = data.nics {
        s.nics = Some(Section {
            quality: QUALITY_OBSERVED.into(),
            source: "win32:iphlpapi".into(),
            observed_at: now.clone(),
            error: String::new(),
            value: Some(nics),
        });
    }
    if let Some(monitors) = data.monitors {
        s.monitors = Some(Section {
            quality: QUALITY_OBSERVED.into(),
            source: "win32:display_edid".into(),
            observed_at: now.clone(),
            error: String::new(),
            value: Some(monitors),
        });
    }
    if let Some(ods) = data.optical_drives {
        s.optical_drives = Some(Section {
            quality: QUALITY_OBSERVED.into(),
            source: "win32:setupdi_cdrom".into(),
            observed_at: now.clone(),
            error: String::new(),
            value: Some(ods),
        });
    }
    if let Some(printers) = data.printers {
        s.printers = Some(Section {
            quality: QUALITY_OBSERVED.into(),
            source: "win32:winspool".into(),
            observed_at: now.clone(),
            error: String::new(),
            value: Some(printers),
        });
    }
    if let Some(usbs) = data.usb_devices {
        s.usb_devices = Some(Section {
            quality: QUALITY_OBSERVED.into(),
            source: "win32:setupdi_usb".into(),
            observed_at: now.clone(),
            error: String::new(),
            value: Some(usbs),
        });
    }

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
    use std::ffi::c_void;
    use std::{mem::size_of, ptr::null_mut};
    use windows_sys::Win32::{
        Foundation::{CloseHandle, INVALID_HANDLE_VALUE},
        Storage::FileSystem::{
            CreateFileW, GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives,
            GetVolumeNameForVolumeMountPointW, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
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

    const DRIVE_CDROM: u32 = 5;

    pub(super) fn read(include_serials: bool) -> Readings {
        let (mut guest, mut host, mut installed_kib) = (0, 0, 0);
        let mut memory: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
        memory.dwLength = size_of::<MEMORYSTATUSEX>() as u32;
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

        // 1. SMBIOS (unprivileged native Win32 GetSystemFirmwareTable)
        let smbios = read_smbios(include_serials);
        let (reg_cpu_model, reg_cpu_vendor, reg_cpu_mhz) = read_cpu_registry();
        let (os_name, os_version, kernel_version) = read_os_version_registry();

        let cpu_model = if !reg_cpu_model.is_empty() {
            reg_cpu_model
        } else {
            smbios.cpu_model.clone()
        };
        let cpu_vendor = if !reg_cpu_vendor.is_empty() {
            reg_cpu_vendor
        } else {
            smbios.cpu_vendor.clone()
        };
        let cpu_max_mhz = if smbios.cpu_max_mhz > 0 {
            smbios.cpu_max_mhz
        } else {
            reg_cpu_mhz
        };
        let physical_cores = if smbios.cpu_cores > 0 {
            smbios.cpu_cores
        } else {
            0
        };
        let sockets = if smbios.cpu_sockets > 0 {
            smbios.cpu_sockets
        } else if !cpu_model.is_empty() {
            1
        } else {
            0
        };

        let motherboard = {
            let mb = MotherboardInfo {
                board_vendor: smbios.board_vendor.clone(),
                board_name: smbios.board_name.clone(),
                board_version: smbios.board_version.clone(),
                board_serial: smbios.board_serial.clone(),
                bios_vendor: smbios.bios_vendor.clone(),
                bios_version: smbios.bios_version.clone(),
                bios_date: smbios.bios_date.clone(),
                system_vendor: smbios.system_vendor.clone(),
                system_model: smbios.system_model.clone(),
                system_serial: smbios.system_serial.clone(),
                system_uuid: smbios.system_uuid.clone(),
            };
            let has_any = !mb.board_name.is_empty()
                || !mb.bios_version.is_empty()
                || !mb.system_model.is_empty();
            has_any.then_some(mb)
        };

        // 2. Physical disks & USB removable storage via SetupDi + IOCTL_STORAGE_QUERY_PROPERTY
        let (disks, usb_storage_list) = read_physical_disks(include_serials);

        // 3. Optical drives (CD/DVD/BD)
        let optical_drives = Some(read_optical_drives(include_serials));

        // 4. GPUs via DXGI
        let gpus = Some(read_dxgi_gpus());

        // 5. NICs via IPHelper
        let nics = Some(read_nics());

        // 6. Printers via winspool.drv
        let printers = Some(read_printers());

        // 7. USB peripherals via SetupDi (merged with USB removable storage capacities)
        let usb_devices = Some(read_usb_devices(include_serials, usb_storage_list));

        // 8. Monitors via EnumDisplayDevicesW + Registry EDID
        let monitors = Some(read_monitors(include_serials));

        Readings {
            architecture,
            logical,
            physical_cores,
            sockets,
            cpu_model,
            cpu_vendor,
            cpu_max_mhz,
            os_name,
            os_version,
            kernel_version,
            visible_memory,
            installed_memory_kib,
            memory_modules: smbios.modules,
            motherboard,
            disks,
            gpus,
            nics,
            monitors,
            optical_drives,
            printers,
            usb_devices,
            volumes,
            incomplete_volumes,
        }
    }

    fn read_smbios(include_serials: bool) -> SmbiosInfo {
        let Ok(lib) = (unsafe { libloading::Library::new("kernel32.dll") }) else {
            return SmbiosInfo::default();
        };
        type GetFirmwareTableFn = unsafe extern "system" fn(u32, u32, *mut u8, u32) -> u32;
        let Ok(func) = (unsafe { lib.get::<GetFirmwareTableFn>(b"GetSystemFirmwareTable\0") })
        else {
            return SmbiosInfo::default();
        };
        const RSMB: u32 = 0x5253_4D42; // 'RSMB'
        let size = unsafe { func(RSMB, 0, null_mut(), 0) };
        if size <= 8 || size > 4 * 1024 * 1024 {
            return SmbiosInfo::default();
        }
        let mut buf = vec![0u8; size as usize];
        let written = unsafe { func(RSMB, 0, buf.as_mut_ptr(), size) };
        if written <= 8 {
            return SmbiosInfo::default();
        }
        let table_len = u32::from_le_bytes([buf[4], buf[5], buf[6], buf[7]]) as usize;
        let end = (8 + table_len).min(written as usize);
        parse_smbios_table(&buf[8..end], "win32:smbios_rsmb", include_serials)
    }

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn from_wide_ptr(ptr: *const u16) -> String {
        if ptr.is_null() {
            return String::new();
        }
        let mut len = 0usize;
        unsafe {
            while *ptr.add(len) != 0 && len < 1024 {
                len += 1;
            }
            String::from_utf16_lossy(std::slice::from_raw_parts(ptr, len))
                .trim()
                .to_string()
        }
    }

    fn from_wide_slice(buf: &[u16]) -> String {
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..end]).trim().to_string()
    }

    const HKEY_LOCAL_MACHINE: isize = -2147483646; // 0x80000002
    const KEY_READ: u32 = 0x20019;

    fn reg_query_string(subkey: &str, value_name: &str) -> Option<String> {
        let lib = unsafe { libloading::Library::new("advapi32.dll") }.ok()?;
        type RegOpenKeyExW =
            unsafe extern "system" fn(isize, *const u16, u32, u32, *mut isize) -> i32;
        type RegQueryValueExW = unsafe extern "system" fn(
            isize,
            *const u16,
            *mut u32,
            *mut u32,
            *mut u8,
            *mut u32,
        ) -> i32;
        type RegCloseKey = unsafe extern "system" fn(isize) -> i32;
        let open = unsafe { lib.get::<RegOpenKeyExW>(b"RegOpenKeyExW\0") }.ok()?;
        let query = unsafe { lib.get::<RegQueryValueExW>(b"RegQueryValueExW\0") }.ok()?;
        let close = unsafe { lib.get::<RegCloseKey>(b"RegCloseKey\0") }.ok()?;

        let mut hkey: isize = 0;
        let sk = to_wide(subkey);
        if unsafe { open(HKEY_LOCAL_MACHINE, sk.as_ptr(), 0, KEY_READ, &mut hkey) } != 0 {
            return None;
        }
        let vn = to_wide(value_name);
        let mut ty: u32 = 0;
        let mut sz: u32 = 0;
        let rc = unsafe { query(hkey, vn.as_ptr(), null_mut(), &mut ty, null_mut(), &mut sz) };
        if rc != 0 || sz == 0 || sz > 65536 {
            unsafe { close(hkey) };
            return None;
        }
        let mut buf = vec![0u8; sz as usize];
        let rc2 = unsafe {
            query(
                hkey,
                vn.as_ptr(),
                null_mut(),
                &mut ty,
                buf.as_mut_ptr(),
                &mut sz,
            )
        };
        unsafe { close(hkey) };
        if rc2 != 0 {
            return None;
        }
        let words: Vec<u16> = buf
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        let s = from_wide_slice(&words);
        (!s.is_empty()).then_some(s)
    }

    fn reg_query_dword(subkey: &str, value_name: &str) -> Option<u32> {
        let lib = unsafe { libloading::Library::new("advapi32.dll") }.ok()?;
        type RegOpenKeyExW =
            unsafe extern "system" fn(isize, *const u16, u32, u32, *mut isize) -> i32;
        type RegQueryValueExW = unsafe extern "system" fn(
            isize,
            *const u16,
            *mut u32,
            *mut u32,
            *mut u8,
            *mut u32,
        ) -> i32;
        type RegCloseKey = unsafe extern "system" fn(isize) -> i32;
        let open = unsafe { lib.get::<RegOpenKeyExW>(b"RegOpenKeyExW\0") }.ok()?;
        let query = unsafe { lib.get::<RegQueryValueExW>(b"RegQueryValueExW\0") }.ok()?;
        let close = unsafe { lib.get::<RegCloseKey>(b"RegCloseKey\0") }.ok()?;

        let mut hkey: isize = 0;
        let sk = to_wide(subkey);
        if unsafe { open(HKEY_LOCAL_MACHINE, sk.as_ptr(), 0, KEY_READ, &mut hkey) } != 0 {
            return None;
        }
        let vn = to_wide(value_name);
        let mut ty: u32 = 0;
        let mut val: u32 = 0;
        let mut sz: u32 = 4;
        let rc = unsafe {
            query(
                hkey,
                vn.as_ptr(),
                null_mut(),
                &mut ty,
                &mut val as *mut u32 as *mut u8,
                &mut sz,
            )
        };
        unsafe { close(hkey) };
        (rc == 0 && sz == 4).then_some(val)
    }

    fn reg_query_binary(subkey: &str, value_name: &str) -> Option<Vec<u8>> {
        let lib = unsafe { libloading::Library::new("advapi32.dll") }.ok()?;
        type RegOpenKeyExW =
            unsafe extern "system" fn(isize, *const u16, u32, u32, *mut isize) -> i32;
        type RegQueryValueExW = unsafe extern "system" fn(
            isize,
            *const u16,
            *mut u32,
            *mut u32,
            *mut u8,
            *mut u32,
        ) -> i32;
        type RegCloseKey = unsafe extern "system" fn(isize) -> i32;
        let open = unsafe { lib.get::<RegOpenKeyExW>(b"RegOpenKeyExW\0") }.ok()?;
        let query = unsafe { lib.get::<RegQueryValueExW>(b"RegQueryValueExW\0") }.ok()?;
        let close = unsafe { lib.get::<RegCloseKey>(b"RegCloseKey\0") }.ok()?;

        let mut hkey: isize = 0;
        let sk = to_wide(subkey);
        if unsafe { open(HKEY_LOCAL_MACHINE, sk.as_ptr(), 0, KEY_READ, &mut hkey) } != 0 {
            return None;
        }
        let vn = to_wide(value_name);
        let mut ty: u32 = 0;
        let mut sz: u32 = 0;
        let rc = unsafe { query(hkey, vn.as_ptr(), null_mut(), &mut ty, null_mut(), &mut sz) };
        if rc != 0 || sz == 0 || sz > 65536 {
            unsafe { close(hkey) };
            return None;
        }
        let mut buf = vec![0u8; sz as usize];
        let rc2 = unsafe {
            query(
                hkey,
                vn.as_ptr(),
                null_mut(),
                &mut ty,
                buf.as_mut_ptr(),
                &mut sz,
            )
        };
        unsafe { close(hkey) };
        (rc2 == 0).then_some(buf)
    }

    fn read_cpu_registry() -> (String, String, u64) {
        let key = r"HARDWARE\DESCRIPTION\System\CentralProcessor\0";
        let model = reg_query_string(key, "ProcessorNameString").unwrap_or_default();
        let vendor = reg_query_string(key, "VendorIdentifier").unwrap_or_default();
        let mhz = reg_query_dword(key, "~MHz").unwrap_or(0) as u64;
        (model, vendor, mhz)
    }

    fn read_os_version_registry() -> (String, String, String) {
        let key = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion";
        let mut product = reg_query_string(key, "ProductName").unwrap_or_else(|| "Windows".into());
        let display_ver = reg_query_string(key, "DisplayVersion")
            .or_else(|| reg_query_string(key, "ReleaseId"))
            .unwrap_or_default();
        let build_str = reg_query_string(key, "CurrentBuildNumber").unwrap_or_default();
        let build_num: u32 = build_str.parse().unwrap_or(0);
        let ubr = reg_query_dword(key, "UBR").unwrap_or(0);
        if build_num >= 22000 && product.contains("Windows 10") {
            product = product.replace("Windows 10", "Windows 11");
        }
        let full_name = if !display_ver.is_empty() {
            format!("{product} {display_ver}")
        } else {
            product
        };
        let kernel = if build_num > 0 {
            if ubr > 0 {
                format!("10.0.{build_num}.{ubr}")
            } else {
                format!("10.0.{build_num}")
            }
        } else {
            String::new()
        };
        (full_name, display_ver, kernel)
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Guid {
        data1: u32,
        data2: u16,
        data3: u16,
        data4: [u8; 8],
    }

    const GUID_DEVINTERFACE_DISK: Guid = Guid {
        data1: 0x53F56307,
        data2: 0xB6BF,
        data3: 0x11D0,
        data4: [0x94, 0xF2, 0x00, 0xA0, 0xC9, 0x1E, 0xFB, 0x8B],
    };
    const GUID_DEVINTERFACE_CDROM: Guid = Guid {
        data1: 0x53F56308,
        data2: 0xB6BF,
        data3: 0x11D0,
        data4: [0x94, 0xF2, 0x00, 0xA0, 0xC9, 0x1E, 0xFB, 0x8B],
    };

    const DIGCF_PRESENT: u32 = 0x0000_0002;
    const DIGCF_ALLCLASSES: u32 = 0x0000_0004;
    const DIGCF_DEVICEINTERFACE: u32 = 0x0000_0010;

    #[repr(C)]
    struct SpDeviceInterfaceData {
        cb_size: u32,
        interface_class_guid: Guid,
        flags: u32,
        reserved: usize,
    }

    #[repr(C)]
    struct SpDevinfoData {
        cb_size: u32,
        class_guid: Guid,
        dev_inst: u32,
        reserved: usize,
    }

    #[repr(C)]
    struct StoragePropertyQuery {
        property_id: u32,
        query_type: u32,
        additional_parameters: [u8; 4],
    }

    const IOCTL_STORAGE_QUERY_PROPERTY: u32 = 0x002D_1400;
    const IOCTL_DISK_GET_DRIVE_GEOMETRY_EX: u32 = 0x0007_00A0;
    const IOCTL_DISK_GET_LENGTH_INFO: u32 = 0x0007_405C;

    fn enumerate_device_interface_paths(guid: &Guid) -> Vec<String> {
        let Ok(lib) = (unsafe { libloading::Library::new("setupapi.dll") }) else {
            return vec![];
        };
        type GetClassDevsW =
            unsafe extern "system" fn(*const Guid, *const u16, isize, u32) -> isize;
        type EnumInterfaces = unsafe extern "system" fn(
            isize,
            *const c_void,
            *const Guid,
            u32,
            *mut SpDeviceInterfaceData,
        ) -> i32;
        type GetInterfaceDetailW = unsafe extern "system" fn(
            isize,
            *mut SpDeviceInterfaceData,
            *mut u8,
            u32,
            *mut u32,
            *mut SpDevinfoData,
        ) -> i32;
        type DestroyList = unsafe extern "system" fn(isize) -> i32;

        let Ok(get_devs) = (unsafe { lib.get::<GetClassDevsW>(b"SetupDiGetClassDevsW\0") }) else {
            return vec![];
        };
        let Ok(enum_if) =
            (unsafe { lib.get::<EnumInterfaces>(b"SetupDiEnumDeviceInterfaces\0") })
        else {
            return vec![];
        };
        let Ok(get_detail) =
            (unsafe { lib.get::<GetInterfaceDetailW>(b"SetupDiGetDeviceInterfaceDetailW\0") })
        else {
            return vec![];
        };
        let Ok(destroy) = (unsafe { lib.get::<DestroyList>(b"SetupDiDestroyDeviceInfoList\0") })
        else {
            return vec![];
        };

        let hdev = unsafe {
            get_devs(
                guid as *const Guid,
                std::ptr::null(),
                0,
                DIGCF_PRESENT | DIGCF_DEVICEINTERFACE,
            )
        };
        if hdev == -1 || hdev == 0 {
            return vec![];
        }

        let mut paths = Vec::new();
        let mut idx = 0u32;
        loop {
            let mut if_data: SpDeviceInterfaceData = unsafe { std::mem::zeroed() };
            if_data.cb_size = size_of::<SpDeviceInterfaceData>() as u32;
            if unsafe { enum_if(hdev, std::ptr::null(), guid as *const Guid, idx, &mut if_data) }
                == 0
            {
                break;
            }
            idx += 1;

            let mut req_size = 0u32;
            unsafe {
                get_detail(
                    hdev,
                    &mut if_data,
                    null_mut(),
                    0,
                    &mut req_size,
                    null_mut(),
                );
            }
            if req_size < 8 || req_size > 16384 {
                continue;
            }
            let mut detail_buf = vec![0u8; req_size as usize];
            // SP_DEVICE_INTERFACE_DETAIL_DATA_W.cbSize is 8 on 64-bit Windows, 6 on 32-bit
            let cb: u32 = if size_of::<usize>() == 8 { 8 } else { 6 };
            detail_buf[..4].copy_from_slice(&cb.to_le_bytes());
            if unsafe {
                get_detail(
                    hdev,
                    &mut if_data,
                    detail_buf.as_mut_ptr(),
                    req_size,
                    null_mut(),
                    null_mut(),
                )
            } != 0
            {
                let words: Vec<u16> = detail_buf[4..]
                    .chunks_exact(2)
                    .map(|c| u16::from_le_bytes([c[0], c[1]]))
                    .collect();
                let path = from_wide_slice(&words);
                if !path.is_empty() {
                    paths.push(path);
                }
            }
        }
        unsafe { destroy(hdev) };
        paths
    }

    fn device_io_control(
        handle: *mut c_void,
        code: u32,
        in_buf: Option<&[u8]>,
        out_buf: &mut [u8],
    ) -> Option<usize> {
        let lib = unsafe { libloading::Library::new("kernel32.dll") }.ok()?;
        type DeviceIoControlFn = unsafe extern "system" fn(
            *mut c_void,
            u32,
            *const c_void,
            u32,
            *mut c_void,
            u32,
            *mut u32,
            *mut c_void,
        ) -> i32;
        let func = unsafe { lib.get::<DeviceIoControlFn>(b"DeviceIoControl\0") }.ok()?;
        let mut returned = 0u32;
        let (in_ptr, in_len) = match in_buf {
            Some(b) => (b.as_ptr() as *const c_void, b.len() as u32),
            None => (std::ptr::null(), 0),
        };
        let ok = unsafe {
            func(
                handle,
                code,
                in_ptr,
                in_len,
                out_buf.as_mut_ptr() as *mut c_void,
                out_buf.len() as u32,
                &mut returned,
                null_mut(),
            )
        };
        (ok != 0).then_some(returned as usize)
    }

    fn cstr_at(buf: &[u8], off: u32) -> String {
        let o = off as usize;
        if o == 0 || o >= buf.len() {
            return String::new();
        }
        let slice = &buf[o..];
        let end = slice.iter().position(|&b| b == 0).unwrap_or(slice.len());
        sanitize_firmware_string(&String::from_utf8_lossy(&slice[..end]))
    }

    fn storage_bus_name(code: u32) -> &'static str {
        match code {
            1 => "SCSI",
            2 => "ATAPI",
            3 => "ATA",
            7 => "USB",
            8 => "RAID",
            9 => "iSCSI",
            10 => "SAS",
            11 => "SATA",
            12 => "SD",
            13 => "MMC",
            14 | 15 => "Virtual",
            17 => "NVMe",
            _ => "",
        }
    }

    struct StorageDescriptor {
        vendor: String,
        model: String,
        rev: String,
        serial: String,
        bus_type: String,
        removable: bool,
        is_ssd: Option<bool>,
        capacity_bytes: u64,
    }

    fn query_storage_device(path: &str, include_serials: bool) -> Option<StorageDescriptor> {
        let wpath = to_wide(path);
        let handle = unsafe {
            CreateFileW(
                wpath.as_ptr(),
                0, // zero access allows property & geometry queries without admin rights!
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                std::ptr::null(),
                OPEN_EXISTING,
                0,
                null_mut(),
            )
        };
        if handle == INVALID_HANDLE_VALUE || handle.is_null() {
            return None;
        }

        let query = StoragePropertyQuery {
            property_id: 0, // StorageDeviceProperty
            query_type: 0,  // PropertyStandardQuery
            additional_parameters: [0; 4],
        };
        let query_bytes = unsafe {
            std::slice::from_raw_parts(
                &query as *const StoragePropertyQuery as *const u8,
                size_of::<StoragePropertyQuery>(),
            )
        };
        let mut out = vec![0u8; 4096];
        let desc = if let Some(n) =
            device_io_control(handle, IOCTL_STORAGE_QUERY_PROPERTY, Some(query_bytes), &mut out)
        {
            if n >= 36 {
                let removable = out[10] != 0;
                let vendor_off = u32::from_le_bytes([out[12], out[13], out[14], out[15]]);
                let product_off = u32::from_le_bytes([out[16], out[17], out[18], out[19]]);
                let rev_off = u32::from_le_bytes([out[20], out[21], out[22], out[23]]);
                let serial_off = u32::from_le_bytes([out[24], out[25], out[26], out[27]]);
                let bus_code = u32::from_le_bytes([out[28], out[29], out[30], out[31]]);

                // Query seek penalty (SSD vs HDD)
                let sp_query = StoragePropertyQuery {
                    property_id: 7, // StorageDeviceSeekPenaltyProperty
                    query_type: 0,
                    additional_parameters: [0; 4],
                };
                let sp_bytes = unsafe {
                    std::slice::from_raw_parts(
                        &sp_query as *const StoragePropertyQuery as *const u8,
                        size_of::<StoragePropertyQuery>(),
                    )
                };
                let mut sp_out = [0u8; 32];
                let is_ssd = device_io_control(
                    handle,
                    IOCTL_STORAGE_QUERY_PROPERTY,
                    Some(sp_bytes),
                    &mut sp_out,
                )
                .filter(|&sz| sz >= 12)
                .map(|_| sp_out[8] == 0);

                // Query disk capacity via GEOMETRY_EX (offset 24 = i64 DiskSize) or GET_LENGTH_INFO
                let mut geom_out = [0u8; 256];
                let mut capacity_bytes = device_io_control(
                    handle,
                    IOCTL_DISK_GET_DRIVE_GEOMETRY_EX,
                    None,
                    &mut geom_out,
                )
                .filter(|&sz| sz >= 32)
                .map(|_| {
                    let v = i64::from_le_bytes([
                        geom_out[24],
                        geom_out[25],
                        geom_out[26],
                        geom_out[27],
                        geom_out[28],
                        geom_out[29],
                        geom_out[30],
                        geom_out[31],
                    ]);
                    v.max(0) as u64
                })
                .unwrap_or(0);
                if capacity_bytes == 0 {
                    let mut len_out = [0u8; 16];
                    if let Some(sz) =
                        device_io_control(handle, IOCTL_DISK_GET_LENGTH_INFO, None, &mut len_out)
                    {
                        if sz >= 8 {
                            let v = i64::from_le_bytes([
                                len_out[0], len_out[1], len_out[2], len_out[3], len_out[4],
                                len_out[5], len_out[6], len_out[7],
                            ]);
                            capacity_bytes = v.max(0) as u64;
                        }
                    }
                }

                Some(StorageDescriptor {
                    vendor: cstr_at(&out[..n], vendor_off),
                    model: cstr_at(&out[..n], product_off),
                    rev: cstr_at(&out[..n], rev_off),
                    serial: if include_serials {
                        cstr_at(&out[..n], serial_off)
                    } else {
                        String::new()
                    },
                    bus_type: storage_bus_name(bus_code).into(),
                    removable,
                    is_ssd,
                    capacity_bytes,
                })
            } else {
                None
            }
        } else {
            None
        };

        unsafe { CloseHandle(handle) };
        desc
    }

    fn read_physical_disks(include_serials: bool) -> (Option<Vec<DiskInfo>>, Vec<UsbDeviceInfo>) {
        let paths = enumerate_device_interface_paths(&GUID_DEVINTERFACE_DISK);
        if paths.is_empty() {
            return (None, vec![]);
        }
        let mut fixed_disks = Vec::new();
        let mut usb_storage = Vec::new();
        for (idx, path) in paths.into_iter().enumerate() {
            let Some(d) = query_storage_device(&path, include_serials) else {
                continue;
            };
            let is_usb = d.bus_type.eq_ignore_ascii_case("USB") || d.removable;
            let full_model = [d.vendor.as_str(), d.model.as_str()]
                .into_iter()
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(" ");
            let model_clean = if full_model.is_empty() {
                format!("PhysicalDrive{idx}")
            } else {
                full_model
            };
            if is_usb {
                let usb_key = if !d.serial.is_empty() {
                    format!("usbdisk:{}", d.serial)
                } else {
                    format!("usbdisk:{idx}:{model_clean}")
                };
                usb_storage.push(UsbDeviceInfo {
                    usb_key,
                    sub_category: "usb_storage".into(),
                    name: model_clean.clone(),
                    manufacturer: d.vendor,
                    product: d.model,
                    vendor_id: String::new(),
                    product_id: String::new(),
                    serial_no: d.serial,
                    bus_path: format!("PhysicalDrive{idx}"),
                    speed_mbps: 0,
                    usb_class: "08".into(),
                    capacity_bytes: d.capacity_bytes,
                    block_device: format!("PhysicalDrive{idx}"),
                    is_removable: true,
                    source: "win32:setupdi_disk+ioctl_storage".into(),
                    quality: QUALITY_OBSERVED.into(),
                });
                continue;
            }
            if d.capacity_bytes == 0 {
                continue;
            }
            let media_type = if d.bus_type == "NVMe" {
                "NVMe"
            } else if d.is_ssd == Some(true) {
                "SSD"
            } else if d.is_ssd == Some(false) {
                "HDD"
            } else {
                ""
            }
            .to_string();
            let lower_model = model_clean.to_ascii_lowercase();
            let is_virtual = d.bus_type == "Virtual"
                || lower_model.contains("qemu")
                || lower_model.contains("vmware")
                || lower_model.contains("virtual")
                || lower_model.contains("virtio");
            let disk_key = if !d.serial.is_empty() {
                format!("serial:{}", d.serial)
            } else {
                format!("win-disk:{idx}:{model_clean}")
            };
            fixed_disks.push(DiskInfo {
                disk_key,
                device_name: format!("PhysicalDrive{idx}"),
                model: model_clean,
                vendor: d.vendor,
                bus_type: d.bus_type,
                media_type,
                capacity_bytes: d.capacity_bytes,
                serial_no: d.serial,
                wwn: String::new(),
                is_virtual,
                source: "win32:setupdi_disk+ioctl_storage".into(),
                quality: QUALITY_OBSERVED.into(),
            });
        }
        (Some(fixed_disks), usb_storage)
    }

    fn read_optical_drives(include_serials: bool) -> Vec<OpticalDriveInfo> {
        let mut letters = Vec::new();
        let mask = unsafe { GetLogicalDrives() };
        for i in 0..26u8 {
            if mask & (1u32 << i) != 0 {
                let ch = (b'A' + i) as char;
                let root = [ch as u16, b':' as u16, b'\\' as u16, 0];
                if unsafe { GetDriveTypeW(root.as_ptr()) } == DRIVE_CDROM {
                    letters.push(format!("{ch}:"));
                }
            }
        }
        let paths = enumerate_device_interface_paths(&GUID_DEVINTERFACE_CDROM);
        let mut out = Vec::new();
        for (idx, path) in paths.into_iter().enumerate() {
            let dev_name = letters
                .get(idx)
                .cloned()
                .unwrap_or_else(|| format!("CdRom{idx}"));
            if let Some(d) = query_storage_device(&path, include_serials) {
                let key = if !d.serial.is_empty() {
                    format!("cdrom:{}", d.serial)
                } else {
                    format!("cdrom:{idx}:{}", dev_name)
                };
                out.push(OpticalDriveInfo {
                    drive_key: key,
                    device_name: dev_name,
                    vendor: d.vendor,
                    model: d.model,
                    firmware_rev: d.rev,
                    bus_type: d.bus_type,
                    media_types: vec!["CD/DVD".into()],
                    serial_no: d.serial,
                    source: "win32:setupdi_cdrom".into(),
                    quality: QUALITY_OBSERVED.into(),
                });
            }
        }
        out
    }

    #[repr(C)]
    struct DxgiAdapterDesc1 {
        description: [u16; 128],
        vendor_id: u32,
        device_id: u32,
        sub_sys_id: u32,
        revision: u32,
        dedicated_video_memory: usize,
        dedicated_system_memory: usize,
        shared_system_memory: usize,
        adapter_luid: [u32; 2],
        flags: u32,
    }

    fn read_dxgi_gpus() -> Vec<GpuInfo> {
        let Ok(lib) = (unsafe { libloading::Library::new("dxgi.dll") }) else {
            return vec![];
        };
        type CreateFactory1Fn = unsafe extern "system" fn(*const Guid, *mut *mut c_void) -> i32;
        let Ok(create_factory) = (unsafe { lib.get::<CreateFactory1Fn>(b"CreateDXGIFactory1\0") })
        else {
            return vec![];
        };
        const IID_IDXGIFACTORY1: Guid = Guid {
            data1: 0x770aae78,
            data2: 0xf26f,
            data3: 0x4dba,
            data4: [0xa8, 0x29, 0x25, 0x3c, 0x83, 0xd1, 0xb3, 0x87],
        };
        let mut factory: *mut c_void = null_mut();
        if unsafe { create_factory(&IID_IDXGIFACTORY1, &mut factory) } < 0 || factory.is_null() {
            return vec![];
        }

        type ReleaseFn = unsafe extern "system" fn(*mut c_void) -> u32;
        type EnumAdapters1Fn =
            unsafe extern "system" fn(*mut c_void, u32, *mut *mut c_void) -> i32;
        type GetDesc1Fn =
            unsafe extern "system" fn(*mut c_void, *mut DxgiAdapterDesc1) -> i32;

        let mut hw_gpus = Vec::new();
        let mut sw_gpus = Vec::new();
        let mut seen_hw_counts: std::collections::HashMap<(u32, u32, u32), usize> =
            std::collections::HashMap::new();
        let mut seen_sw_ids: std::collections::HashSet<(u32, u32, String)> =
            std::collections::HashSet::new();
        unsafe {
            let f_vtable = *(factory as *const *const *const c_void);
            let enum_adapters1: EnumAdapters1Fn = std::mem::transmute(*f_vtable.add(12));
            let factory_release: ReleaseFn = std::mem::transmute(*f_vtable.add(2));

            let mut idx = 0u32;
            loop {
                let mut adapter: *mut c_void = null_mut();
                if enum_adapters1(factory, idx, &mut adapter) < 0 || adapter.is_null() {
                    break;
                }
                idx += 1;
                let a_vtable = *(adapter as *const *const *const c_void);
                let get_desc1: GetDesc1Fn = std::mem::transmute(*a_vtable.add(10));
                let adapter_release: ReleaseFn = std::mem::transmute(*a_vtable.add(2));

                let mut desc: DxgiAdapterDesc1 = std::mem::zeroed();
                if get_desc1(adapter, &mut desc) >= 0 {
                    let name = from_wide_slice(&desc.description);
                    if !name.is_empty() {
                        // DXGI_ADAPTER_FLAG_SOFTWARE (2) or Microsoft Basic Render Driver (1414:008c)
                        let is_software = (desc.flags & 2) != 0
                            || (desc.vendor_id == 0x1414 && desc.device_id == 0x008c)
                            || name.eq_ignore_ascii_case("Microsoft Basic Render Driver");
                        let vendor = extras::pci_vendor_name(&format!("{:04x}", desc.vendor_id))
                            .to_string();
                        if is_software {
                            if seen_sw_ids.insert((desc.vendor_id, desc.device_id, name.clone())) {
                                sw_gpus.push(GpuInfo {
                                    gpu_key: format!(
                                        "dxgi:sw:{:04x}:{:04x}",
                                        desc.vendor_id, desc.device_id
                                    ),
                                    name,
                                    vendor,
                                    memory_bytes: desc.dedicated_video_memory as u64,
                                    cores: 0,
                                    driver_version: String::new(),
                                    bus_type: "Virtual".into(),
                                    source: "win32:dxgi".into(),
                                    quality: QUALITY_OBSERVED.into(),
                                });
                            }
                        } else {
                            let id_key = (desc.vendor_id, desc.device_id, desc.sub_sys_id);
                            let ord = seen_hw_counts.entry(id_key).or_insert(0);
                            let gpu_key = format!(
                                "dxgi:{:04x}:{:04x}:{:08x}:{}",
                                desc.vendor_id, desc.device_id, desc.sub_sys_id, *ord
                            );
                            *ord += 1;
                            hw_gpus.push(GpuInfo {
                                gpu_key,
                                name,
                                vendor,
                                memory_bytes: desc.dedicated_video_memory as u64,
                                cores: 0,
                                driver_version: String::new(),
                                bus_type: "PCIe".into(),
                                source: "win32:dxgi".into(),
                                quality: QUALITY_OBSERVED.into(),
                            });
                        }
                    }
                }
                adapter_release(adapter);
            }
            factory_release(factory);
        }
        if !hw_gpus.is_empty() {
            hw_gpus
        } else {
            sw_gpus
        }
    }

    #[repr(C)]
    struct SocketAddress {
        lp_sockaddr: *const u8,
        i_sockaddr_length: i32,
    }

    #[repr(C)]
    struct IpAdapterUnicastAddressLh {
        length: u32,
        flags: u32,
        next: *const IpAdapterUnicastAddressLh,
        address: SocketAddress,
    }

    #[repr(C)]
    struct IpAdapterAddressesLh {
        length: u32,
        if_index: u32,
        next: *const IpAdapterAddressesLh,
        adapter_name: *const u8,
        first_unicast_address: *const IpAdapterUnicastAddressLh,
        first_anycast_address: *const c_void,
        first_multicast_address: *const c_void,
        first_dns_server_address: *const c_void,
        dns_suffix: *const u16,
        description: *const u16,
        friendly_name: *const u16,
        physical_address: [u8; 8],
        physical_address_length: u32,
        flags: u32,
        mtu: u32,
        if_type: u32,
        oper_status: u32,
        ipv6_if_index: u32,
        zone_indices: [u32; 16],
        first_prefix: *const c_void,
        transmit_link_speed: u64,
        receive_link_speed: u64,
    }

    fn read_nics() -> Vec<NicInfo> {
        let Ok(lib) = (unsafe { libloading::Library::new("iphlpapi.dll") }) else {
            return vec![];
        };
        type GetAdaptersAddressesFn =
            unsafe extern "system" fn(u32, u32, *mut c_void, *mut u8, *mut u32) -> u32;
        let Ok(func) = (unsafe { lib.get::<GetAdaptersAddressesFn>(b"GetAdaptersAddresses\0") })
        else {
            return vec![];
        };
        let mut sz = 32768u32;
        let mut buf = vec![0u8; sz as usize];
        let mut rc = unsafe { func(0, 0x0010, null_mut(), buf.as_mut_ptr(), &mut sz) };
        if rc == 111 && sz > 0 && sz <= 4 * 1024 * 1024 {
            buf.resize(sz as usize, 0);
            rc = unsafe { func(0, 0x0010, null_mut(), buf.as_mut_ptr(), &mut sz) };
        }
        if rc != 0 {
            return vec![];
        }

        let mut nics = Vec::new();
        let mut cur = buf.as_ptr() as *const IpAdapterAddressesLh;
        unsafe {
            while !cur.is_null() {
                let a = &*cur;
                // Skip software loopback (24) and tunnel (131)
                if a.if_type != 24 && a.if_type != 131 {
                    let friendly = from_wide_ptr(a.friendly_name);
                    let desc = from_wide_ptr(a.description);
                    let mac_len = (a.physical_address_length as usize).min(8);
                    let mac = if mac_len == 6 {
                        format!(
                            "{:02x}:{:02x}:{:02x}:{:02x}:{:02x}:{:02x}",
                            a.physical_address[0],
                            a.physical_address[1],
                            a.physical_address[2],
                            a.physical_address[3],
                            a.physical_address[4],
                            a.physical_address[5]
                        )
                    } else {
                        String::new()
                    };
                    let lower_desc = desc.to_ascii_lowercase();
                    let is_virtual = lower_desc.contains("virtual")
                        || lower_desc.contains("hyper-v")
                        || lower_desc.contains("loopback")
                        || lower_desc.contains("tap-windows")
                        || lower_desc.contains("wintun")
                        || lower_desc.contains("vmware")
                        || lower_desc.contains("bluetooth");
                    let mut ipv4 = Vec::new();
                    let mut ipv6 = Vec::new();
                    let mut u = a.first_unicast_address;
                    while !u.is_null() {
                        let ua = &*u;
                        if !ua.address.lp_sockaddr.is_null() && ua.address.i_sockaddr_length >= 8 {
                            let fam = u16::from_ne_bytes([
                                *ua.address.lp_sockaddr,
                                *ua.address.lp_sockaddr.add(1),
                            ]);
                            if fam == 2 && ua.address.i_sockaddr_length >= 8 {
                                let ip = std::net::Ipv4Addr::new(
                                    *ua.address.lp_sockaddr.add(4),
                                    *ua.address.lp_sockaddr.add(5),
                                    *ua.address.lp_sockaddr.add(6),
                                    *ua.address.lp_sockaddr.add(7),
                                );
                                if !ip.is_loopback() && !ip.is_link_local() {
                                    ipv4.push(ip.to_string());
                                }
                            } else if fam == 23 && ua.address.i_sockaddr_length >= 24 {
                                let mut oct = [0u8; 16];
                                std::ptr::copy_nonoverlapping(
                                    ua.address.lp_sockaddr.add(8),
                                    oct.as_mut_ptr(),
                                    16,
                                );
                                let ip = std::net::Ipv6Addr::from(oct);
                                if !ip.is_loopback() && !ip.is_unicast_link_local() {
                                    ipv6.push(ip.to_string());
                                }
                            }
                        }
                        u = ua.next;
                    }
                    let speed_bps = a.transmit_link_speed.max(a.receive_link_speed);
                    let speed_mbps = if speed_bps != u64::MAX && speed_bps >= 1_000_000 {
                        speed_bps / 1_000_000
                    } else {
                        0
                    };
                    let nic_key = if !mac.is_empty() {
                        format!("mac:{mac}")
                    } else {
                        format!("win-nic:{friendly}")
                    };
                    nics.push(NicInfo {
                        nic_key,
                        name: if friendly.is_empty() {
                            desc.clone()
                        } else {
                            friendly
                        },
                        description: desc,
                        mac_address: mac,
                        speed_mbps,
                        link_up: a.oper_status == 1, // IfOperStatusUp
                        is_virtual,
                        ipv4_addrs: ipv4,
                        ipv6_addrs: ipv6,
                        driver: String::new(),
                        source: "win32:iphlpapi".into(),
                        quality: QUALITY_OBSERVED.into(),
                    });
                }
                cur = a.next;
            }
        }
        nics
    }

    #[repr(C)]
    struct PrinterInfo2W {
        server_name: *const u16,
        printer_name: *const u16,
        share_name: *const u16,
        port_name: *const u16,
        driver_name: *const u16,
        comment: *const u16,
        location: *const u16,
        dev_mode: *const c_void,
        sep_file: *const u16,
        print_processor: *const u16,
        datatype: *const u16,
        parameters: *const u16,
        security_descriptor: *const c_void,
        attributes: u32,
        priority: u32,
        default_priority: u32,
        start_time: u32,
        until_time: u32,
        status: u32,
        c_jobs: u32,
        average_ppm: u32,
    }

    fn read_printers() -> Vec<PrinterInfo> {
        let Ok(lib) = (unsafe { libloading::Library::new("winspool.drv") }) else {
            return vec![];
        };
        type EnumPrintersWFn = unsafe extern "system" fn(
            u32,
            *const u16,
            u32,
            *mut u8,
            u32,
            *mut u32,
            *mut u32,
        ) -> i32;
        type GetDefaultPrinterWFn = unsafe extern "system" fn(*mut u16, *mut u32) -> i32;
        let Ok(enum_fn) = (unsafe { lib.get::<EnumPrintersWFn>(b"EnumPrintersW\0") }) else {
            return vec![];
        };
        let default_name = unsafe {
            if let Ok(def_fn) = lib.get::<GetDefaultPrinterWFn>(b"GetDefaultPrinterW\0") {
                let mut len = 512u32;
                let mut buf = vec![0u16; len as usize];
                if def_fn(buf.as_mut_ptr(), &mut len) != 0 {
                    from_wide_slice(&buf)
                } else {
                    String::new()
                }
            } else {
                String::new()
            }
        };

        const PRINTER_ENUM_LOCAL: u32 = 2;
        const PRINTER_ENUM_CONNECTIONS: u32 = 4;
        let flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
        let mut needed = 0u32;
        let mut returned = 0u32;
        unsafe {
            enum_fn(flags, std::ptr::null(), 2, null_mut(), 0, &mut needed, &mut returned);
        }
        if needed == 0 || needed > 8 * 1024 * 1024 {
            return vec![];
        }
        let mut buf = vec![0u8; needed as usize];
        if unsafe {
            enum_fn(
                flags,
                std::ptr::null(),
                2,
                buf.as_mut_ptr(),
                needed,
                &mut needed,
                &mut returned,
            )
        } == 0
        {
            return vec![];
        }

        let mut out = Vec::new();
        let infos = unsafe {
            std::slice::from_raw_parts(buf.as_ptr() as *const PrinterInfo2W, returned as usize)
        };
        for p in infos {
            let name = from_wide_ptr(p.printer_name);
            if name.is_empty() {
                continue;
            }
            let driver = from_wide_ptr(p.driver_name);
            let port = from_wide_ptr(p.port_name);
            let location = from_wide_ptr(p.location);
            let share = from_wide_ptr(p.share_name);
            let (conn, is_virtual) = extras::classify_windows_printer_connection(&port, &driver);
            let state = if (p.status & 0x0000_0001) != 0 {
                "paused"
            } else if (p.status & 0x0000_0002) != 0 {
                "error"
            } else if (p.status & 0x0000_0080) != 0 {
                "offline"
            } else if (p.status & 0x0000_0400) != 0 {
                "printing"
            } else {
                "idle"
            }
            .to_string();
            out.push(PrinterInfo {
                printer_key: format!("winspool:{}", name.to_ascii_lowercase()),
                is_default: !default_name.is_empty() && name.eq_ignore_ascii_case(&default_name),
                name,
                driver_name: driver,
                port_name: port,
                connection_type: conn.into(),
                location,
                share_name: share,
                state,
                is_virtual,
                source: "win32:winspool".into(),
                quality: QUALITY_OBSERVED.into(),
            });
        }
        out
    }

    fn read_usb_devices(
        include_serials: bool,
        usb_storage_from_disk: Vec<UsbDeviceInfo>,
    ) -> Vec<UsbDeviceInfo> {
        let mut out = usb_storage_from_disk;
        let mut seen_serials: BTreeSet<String> = out
            .iter()
            .filter(|u| !u.serial_no.is_empty())
            .map(|u| u.serial_no.to_ascii_lowercase())
            .collect();

        let Ok(lib) = (unsafe { libloading::Library::new("setupapi.dll") }) else {
            return out;
        };
        type GetClassDevsW =
            unsafe extern "system" fn(*const Guid, *const u16, isize, u32) -> isize;
        type EnumDeviceInfo = unsafe extern "system" fn(isize, u32, *mut SpDevinfoData) -> i32;
        type GetRegistryPropW = unsafe extern "system" fn(
            isize,
            *mut SpDevinfoData,
            u32,
            *mut u32,
            *mut u8,
            u32,
            *mut u32,
        ) -> i32;
        type GetInstanceIdW =
            unsafe extern "system" fn(isize, *mut SpDevinfoData, *mut u16, u32, *mut u32) -> i32;
        type DestroyList = unsafe extern "system" fn(isize) -> i32;

        let Ok(get_devs) = (unsafe { lib.get::<GetClassDevsW>(b"SetupDiGetClassDevsW\0") }) else {
            return out;
        };
        let Ok(enum_info) = (unsafe { lib.get::<EnumDeviceInfo>(b"SetupDiEnumDeviceInfo\0") })
        else {
            return out;
        };
        let Ok(get_prop) =
            (unsafe { lib.get::<GetRegistryPropW>(b"SetupDiGetDeviceRegistryPropertyW\0") })
        else {
            return out;
        };
        let Ok(get_inst) =
            (unsafe { lib.get::<GetInstanceIdW>(b"SetupDiGetDeviceInstanceIdW\0") })
        else {
            return out;
        };
        let Ok(destroy) = (unsafe { lib.get::<DestroyList>(b"SetupDiDestroyDeviceInfoList\0") })
        else {
            return out;
        };

        let enumerator = to_wide("USB");
        let hdev = unsafe {
            get_devs(
                std::ptr::null(),
                enumerator.as_ptr(),
                0,
                DIGCF_PRESENT | DIGCF_ALLCLASSES,
            )
        };
        if hdev == -1 || hdev == 0 {
            return out;
        }

        let read_prop = |hdev: isize, dev: &mut SpDevinfoData, prop: u32| -> String {
            let mut buf = [0u8; 1024];
            let mut req = 0u32;
            if unsafe {
                get_prop(
                    hdev,
                    dev,
                    prop,
                    null_mut(),
                    buf.as_mut_ptr(),
                    buf.len() as u32,
                    &mut req,
                )
            } != 0
                && req >= 2
            {
                let words: Vec<u16> = buf[..req as usize]
                    .chunks_exact(2)
                    .map(|c| u16::from_le_bytes([c[0], c[1]]))
                    .collect();
                from_wide_slice(&words)
            } else {
                String::new()
            }
        };

        let mut idx = 0u32;
        loop {
            let mut dev: SpDevinfoData = unsafe { std::mem::zeroed() };
            dev.cb_size = size_of::<SpDevinfoData>() as u32;
            if unsafe { enum_info(hdev, idx, &mut dev) } == 0 {
                break;
            }
            idx += 1;

            let mut inst_buf = [0u16; 512];
            if unsafe {
                get_inst(
                    hdev,
                    &mut dev,
                    inst_buf.as_mut_ptr(),
                    inst_buf.len() as u32,
                    null_mut(),
                )
            } == 0
            {
                continue;
            }
            let inst_id = from_wide_slice(&inst_buf);
            let upper_inst = inst_id.to_ascii_uppercase();
            // Strictly filter out Root Hubs and composite sub-interfaces (MI_xx)
            if !upper_inst.starts_with("USB\\VID_") || upper_inst.contains("&MI_") {
                continue;
            }

            let desc = read_prop(hdev, &mut dev, 0x0000_0000); // SPDRP_DEVICEDESC
            let friendly = read_prop(hdev, &mut dev, 0x0000_000C); // SPDRP_FRIENDLYNAME
            let mfg = read_prop(hdev, &mut dev, 0x0000_000B); // SPDRP_MFG
            let setup_class = read_prop(hdev, &mut dev, 0x0000_0007); // SPDRP_CLASS

            let name = if !friendly.is_empty() {
                friendly
            } else if !desc.is_empty() {
                desc.clone()
            } else {
                inst_id.clone()
            };
            let lower_name = name.to_ascii_lowercase();
            if lower_name.contains("root hub") || lower_name.contains("host controller") {
                continue;
            }

            let (vid, pid, raw_sn) = parse_windows_usb_instance(&upper_inst);
            let serial_no = if include_serials {
                raw_sn
            } else {
                String::new()
            };
            if !serial_no.is_empty() && seen_serials.contains(&serial_no.to_ascii_lowercase()) {
                // Already captured with capacity via GUID_DEVINTERFACE_DISK (usb_storage)
                continue;
            }
            let sub_category = match setup_class.to_ascii_lowercase().as_str() {
                "usbstor" | "diskdrive" => "usb_storage",
                "printer" | "printqueue" => "printer",
                "cdrom" => "optical",
                "smartcardreader" | "smartcard" => "smartcard",
                "camera" | "image" => "camera",
                "media" | "audioendpoint" => "audio",
                "hidclass" | "keyboard" | "mouse" => "hid",
                "bluetooth" | "net" => "wireless",
                _ if lower_name.contains("mass storage") => "usb_storage",
                _ if lower_name.contains("hub") => "hub",
                _ if lower_name.contains("camera") || lower_name.contains("webcam") => "camera",
                _ if lower_name.contains("audio") || lower_name.contains("headset") => "audio",
                _ if lower_name.contains("printer") => "printer",
                _ => "other",
            };
            if sub_category == "hub" && lower_name.starts_with("generic") {
                continue;
            }

            let usb_key = if !serial_no.is_empty() {
                seen_serials.insert(serial_no.to_ascii_lowercase());
                format!("{vid}:{pid}:{serial_no}")
            } else {
                format!("{vid}:{pid}:{idx}")
            };

            out.push(UsbDeviceInfo {
                usb_key,
                sub_category: sub_category.into(),
                name,
                manufacturer: sanitize_firmware_string(&mfg),
                product: desc,
                vendor_id: vid,
                product_id: pid,
                serial_no,
                bus_path: inst_id,
                speed_mbps: 0,
                usb_class: setup_class,
                capacity_bytes: 0,
                block_device: String::new(),
                is_removable: sub_category == "usb_storage",
                source: "win32:setupdi_usb".into(),
                quality: QUALITY_OBSERVED.into(),
            });
        }
        unsafe { destroy(hdev) };
        out
    }

    fn parse_windows_usb_instance(upper: &str) -> (String, String, String) {
        let mut vid = String::new();
        let mut pid = String::new();
        let mut sn = String::new();
        let parts: Vec<&str> = upper.split('\\').collect();
        if parts.len() >= 2 {
            for seg in parts[1].split('&') {
                if let Some(v) = seg.strip_prefix("VID_") {
                    vid = v.to_ascii_lowercase();
                } else if let Some(p) = seg.strip_prefix("PID_") {
                    pid = p.to_ascii_lowercase();
                }
            }
        }
        if parts.len() >= 3 {
            let candidate = parts[2].trim();
            // Windows auto-generated non-serial instance IDs contain '&' (e.g. "6&1A2B3C&0&2")
            if !candidate.is_empty() && !candidate.contains('&') {
                sn = sanitize_firmware_string(candidate);
            }
        }
        (vid, pid, sn)
    }

    #[repr(C)]
    struct DisplayDeviceW {
        cb: u32,
        device_name: [u16; 32],
        device_string: [u16; 128],
        state_flags: u32,
        device_id: [u16; 128],
        device_key: [u16; 128],
    }

    fn read_monitors(include_serials: bool) -> Vec<MonitorInfo> {
        let Ok(lib) = (unsafe { libloading::Library::new("user32.dll") }) else {
            return vec![];
        };
        type EnumDisplayDevicesWFn =
            unsafe extern "system" fn(*const u16, u32, *mut DisplayDeviceW, u32) -> i32;
        let Ok(enum_disp) =
            (unsafe { lib.get::<EnumDisplayDevicesWFn>(b"EnumDisplayDevicesW\0") })
        else {
            return vec![];
        };

        let mut monitors = Vec::new();
        let mut adapter_idx = 0u32;
        loop {
            let mut adapter: DisplayDeviceW = unsafe { std::mem::zeroed() };
            adapter.cb = size_of::<DisplayDeviceW>() as u32;
            if unsafe { enum_disp(std::ptr::null(), adapter_idx, &mut adapter, 0) } == 0 {
                break;
            }
            adapter_idx += 1;
            if (adapter.state_flags & 1) == 0 {
                continue; // DISPLAY_DEVICE_ATTACHED_TO_DESKTOP
            }

            let mut mon_idx = 0u32;
            loop {
                let mut mon: DisplayDeviceW = unsafe { std::mem::zeroed() };
                mon.cb = size_of::<DisplayDeviceW>() as u32;
                if unsafe { enum_disp(adapter.device_name.as_ptr(), mon_idx, &mut mon, 0) } == 0 {
                    break;
                }
                mon_idx += 1;
                let dev_id = from_wide_slice(&mon.device_id);
                let mon_str = from_wide_slice(&mon.device_string);
                // DeviceID shape: "MONITOR\DEL41A0\{4d36e96e-...}\0001"
                let edid = extract_monitor_edid_from_registry(&dev_id);
                let (manufacturer, model, serial_no, w, h, diag) = match edid {
                    Some(e) => (
                        e.manufacturer,
                        if e.model.is_empty() {
                            mon_str.clone()
                        } else {
                            e.model
                        },
                        if include_serials {
                            e.serial_no
                        } else {
                            String::new()
                        },
                        e.width_px,
                        e.height_px,
                        e.diagonal_inches,
                    ),
                    None => (String::new(), mon_str.clone(), String::new(), 0, 0, 0.0),
                };
                if model.is_empty() && manufacturer.is_empty() {
                    continue;
                }
                let display_name = [manufacturer.as_str(), model.as_str()]
                    .into_iter()
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
                    .join(" ");
                let mon_key = if !serial_no.is_empty() {
                    format!("edid:{manufacturer}:{model}:{serial_no}")
                } else {
                    format!("win-mon:{adapter_idx}:{mon_idx}:{display_name}")
                };
                monitors.push(MonitorInfo {
                    monitor_key: mon_key,
                    name: display_name,
                    manufacturer,
                    model,
                    serial_no,
                    width_px: w,
                    height_px: h,
                    diagonal_inches: diag,
                    interface_type: String::new(),
                    source: "win32:display_edid".into(),
                    quality: QUALITY_OBSERVED.into(),
                });
            }
        }
        monitors
    }

    fn extract_monitor_edid_from_registry(device_id: &str) -> Option<extras::ParsedEdid> {
        let parts: Vec<&str> = device_id.split('\\').collect();
        if parts.len() < 2 {
            return None;
        }
        let hw_id = parts[1];
        let base_key = format!(r"SYSTEM\CurrentControlSet\Enum\DISPLAY\{hw_id}");
        let lib = unsafe { libloading::Library::new("advapi32.dll") }.ok()?;
        type RegOpenKeyExW =
            unsafe extern "system" fn(isize, *const u16, u32, u32, *mut isize) -> i32;
        type RegEnumKeyExW = unsafe extern "system" fn(
            isize,
            u32,
            *mut u16,
            *mut u32,
            *mut u32,
            *mut u16,
            *mut u32,
            *mut c_void,
        ) -> i32;
        type RegCloseKey = unsafe extern "system" fn(isize) -> i32;
        let open = unsafe { lib.get::<RegOpenKeyExW>(b"RegOpenKeyExW\0") }.ok()?;
        let enum_key = unsafe { lib.get::<RegEnumKeyExW>(b"RegEnumKeyExW\0") }.ok()?;
        let close = unsafe { lib.get::<RegCloseKey>(b"RegCloseKey\0") }.ok()?;

        let mut hkey: isize = 0;
        let sk = to_wide(&base_key);
        if unsafe { open(HKEY_LOCAL_MACHINE, sk.as_ptr(), 0, KEY_READ, &mut hkey) } != 0 {
            return None;
        }
        let mut found = None;
        for idx in 0..8u32 {
            let mut name_buf = [0u16; 256];
            let mut name_len = name_buf.len() as u32;
            if unsafe {
                enum_key(
                    hkey,
                    idx,
                    name_buf.as_mut_ptr(),
                    &mut name_len,
                    null_mut(),
                    null_mut(),
                    null_mut(),
                    null_mut(),
                )
            } != 0
            {
                break;
            }
            let inst = from_wide_slice(&name_buf[..name_len as usize]);
            let param_key = format!(r"{base_key}\{inst}\Device Parameters");
            if let Some(raw) = reg_query_binary(&param_key, "EDID") {
                if let Some(parsed) = extras::parse_edid(&raw) {
                    found = Some(parsed);
                    break;
                }
            }
        }
        unsafe { close(hkey) };
        found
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
                ..Default::default()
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
    fn full_windows_hardware_and_peripheral_readings_serialize_cleanly() {
        let s = snapshot(
            CollectOptions {
                include_serials: true,
                ..Default::default()
            },
            Readings {
                architecture: Some("x86_64"),
                logical: 8,
                physical_cores: 4,
                sockets: 1,
                cpu_model: "Intel(R) Core(TM) i5-12400".into(),
                cpu_vendor: "GenuineIntel".into(),
                cpu_max_mhz: 4400,
                os_name: "Windows 11 Pro 24H2".into(),
                os_version: "24H2".into(),
                kernel_version: "10.0.26200.1".into(),
                visible_memory: Some(16 << 30),
                installed_memory_kib: Some(16 << 20),
                disks: Some(vec![DiskInfo {
                    disk_key: "serial:WD123".into(),
                    device_name: "PhysicalDrive0".into(),
                    model: "WD SN770 1TB".into(),
                    vendor: "WD".into(),
                    bus_type: "NVMe".into(),
                    media_type: "NVMe".into(),
                    capacity_bytes: 1000 << 30,
                    serial_no: "WD123".into(),
                    wwn: String::new(),
                    is_virtual: false,
                    source: "win32:setupdi_disk+ioctl_storage".into(),
                    quality: QUALITY_OBSERVED.into(),
                }]),
                gpus: Some(vec![GpuInfo {
                    gpu_key: "dxgi:10de:2504".into(),
                    name: "NVIDIA GeForce RTX 3060".into(),
                    vendor: "NVIDIA".into(),
                    memory_bytes: 12 << 30,
                    cores: 0,
                    driver_version: String::new(),
                    bus_type: "PCIe".into(),
                    source: "win32:dxgi".into(),
                    quality: QUALITY_OBSERVED.into(),
                }]),
                printers: Some(vec![PrinterInfo {
                    printer_key: "winspool:hp".into(),
                    name: "HP LaserJet".into(),
                    driver_name: "HP".into(),
                    port_name: "USB001".into(),
                    connection_type: "usb".into(),
                    location: String::new(),
                    share_name: String::new(),
                    state: "idle".into(),
                    is_default: true,
                    is_virtual: false,
                    source: "win32:winspool".into(),
                    quality: QUALITY_OBSERVED.into(),
                }]),
                volumes: Some(vec![]),
                ..Default::default()
            },
        );
        assert_eq!(s.completeness, COMPLETENESS_COMPLETE);
        let val = serde_json::to_value(s).unwrap();
        assert_eq!(val["sections"]["cpu"]["value"]["modelName"], "Intel(R) Core(TM) i5-12400");
        assert_eq!(val["sections"]["gpus"]["value"][0]["name"], "NVIDIA GeForce RTX 3060");
        assert_eq!(val["sections"]["printers"]["value"][0]["connectionType"], "usb");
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
