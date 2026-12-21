//! macOS native hardware & peripheral collector using sysctl, getifaddrs, and CUPS.

#[cfg(target_os = "macos")]
use super::*;

#[cfg(target_os = "macos")]
pub(super) fn collect(opts: CollectOptions) -> Snapshot {
    let mut snap = collect_fallback(opts.clone());
    let now = snap.collected_at.clone();

    let cpu_brand = sysctl_string("machdep.cpu.brand_string").unwrap_or_default();
    let phys_cores = sysctl_u32("hw.physicalcpu").unwrap_or(0) as usize;
    let log_cores = sysctl_u32("hw.logicalcpu").unwrap_or(0) as usize;
    let mem_bytes = sysctl_u64("hw.memsize").unwrap_or(0);
    let host_model = sysctl_string("hw.model").unwrap_or_default();
    let os_ver = sysctl_string("kern.osproductversion").unwrap_or_default();
    let kernel_ver = sysctl_string("kern.osrelease").unwrap_or_default();

    if let Some(os) = &mut snap.sections.os.value {
        os.os_name = if os_ver.is_empty() {
            "macOS".into()
        } else {
            format!("macOS {os_ver}")
        };
        os.os_id = "macos".into();
        os.version = os_ver;
        os.kernel_version = kernel_ver;
        os.host_model = host_model.clone();
        os.host_model_source = "darwin:sysctl".into();
        snap.sections.os.source = "darwin:sysctl".into();
    }

    if !cpu_brand.is_empty() || log_cores > 0 {
        snap.sections.cpu = Section {
            quality: QUALITY_OBSERVED.into(),
            source: "darwin:sysctl".into(),
            observed_at: now.clone(),
            error: String::new(),
            value: Some(CpuInfo {
                model_name: cpu_brand,
                vendor: if std::env::consts::ARCH == "aarch64" {
                    "Apple".into()
                } else {
                    String::new()
                },
                architecture: std::env::consts::ARCH.into(),
                sockets: 1,
                physical_cores: phys_cores,
                logical_cores: log_cores,
                max_freq_mhz: 0,
            }),
        };
    }

    if mem_bytes > 0 {
        snap.sections.memory = Section {
            quality: QUALITY_OBSERVED.into(),
            source: "darwin:sysctl".into(),
            observed_at: now.clone(),
            error: String::new(),
            value: Some(MemoryInfo {
                os_visible_bytes: Some(mem_bytes),
                os_visible_source: "darwin:sysctl:hw.memsize".into(),
                os_visible_quality: QUALITY_OBSERVED.into(),
                os_visible_error: String::new(),
                physical_installed_bytes: Some(mem_bytes),
                physical_source: "darwin:sysctl:hw.memsize".into(),
                physical_quality: QUALITY_OBSERVED.into(),
                physical_error: String::new(),
                modules: vec![],
            }),
        };
    }

    if !host_model.is_empty() {
        snap.sections.motherboard = Some(Section {
            quality: QUALITY_OBSERVED.into(),
            source: "darwin:sysctl".into(),
            observed_at: now.clone(),
            error: String::new(),
            value: Some(MotherboardInfo {
                system_vendor: "Apple".into(),
                system_model: host_model,
                ..Default::default()
            }),
        });
    }

    // Network adapters via getifaddrs
    let ip_map = extras::read_unix_interface_ips();
    let nics: Vec<NicInfo> = ip_map
        .into_iter()
        .map(|(name, (ipv4_addrs, ipv6_addrs))| {
            let is_virtual = name.starts_with("utun")
                || name.starts_with("bridge")
                || name.starts_with("awdl")
                || name.starts_with("llw");
            NicInfo {
                nic_key: format!("iface:{name}"),
                name,
                description: String::new(),
                mac_address: String::new(),
                speed_mbps: 0,
                link_up: !ipv4_addrs.is_empty() || !ipv6_addrs.is_empty(),
                is_virtual,
                ipv4_addrs,
                ipv6_addrs,
                driver: String::new(),
                source: "darwin:getifaddrs".into(),
                quality: QUALITY_OBSERVED.into(),
            }
        })
        .collect();
    snap.sections.nics = Some(Section {
        quality: QUALITY_OBSERVED.into(),
        source: "darwin:getifaddrs".into(),
        observed_at: now.clone(),
        error: String::new(),
        value: Some(nics),
    });

    if let Ok(conf) = fs::read_to_string("/etc/cups/printers.conf") {
        snap.sections.printers = Some(Section {
            quality: QUALITY_OBSERVED.into(),
            source: "darwin:cups_conf".into(),
            observed_at: now,
            error: String::new(),
            value: Some(extras::parse_cups_printers_conf(&conf, "darwin:cups_conf")),
        });
    }

    snap.completeness = compute_completeness(&snap.sections);
    snap
}

#[cfg(target_os = "macos")]
fn sysctl_string(name: &str) -> Option<String> {
    let cname = std::ffi::CString::new(name).ok()?;
    let mut len: libc::size_t = 0;
    unsafe {
        if libc::sysctlbyname(cname.as_ptr(), std::ptr::null_mut(), &mut len, std::ptr::null_mut(), 0) != 0 || len == 0 {
            return None;
        }
        let mut buf = vec![0u8; len];
        if libc::sysctlbyname(cname.as_ptr(), buf.as_mut_ptr() as *mut _, &mut len, std::ptr::null_mut(), 0) != 0 {
            return None;
        }
        while buf.last() == Some(&0) {
            buf.pop();
        }
        Some(String::from_utf8_lossy(&buf).trim().to_string())
    }
}

#[cfg(target_os = "macos")]
fn sysctl_u32(name: &str) -> Option<u32> {
    let cname = std::ffi::CString::new(name).ok()?;
    let mut val: u32 = 0;
    let mut len = std::mem::size_of::<u32>() as libc::size_t;
    unsafe {
        (libc::sysctlbyname(cname.as_ptr(), &mut val as *mut _ as *mut _, &mut len, std::ptr::null_mut(), 0) == 0).then_some(val)
    }
}

#[cfg(target_os = "macos")]
fn sysctl_u64(name: &str) -> Option<u64> {
    let cname = std::ffi::CString::new(name).ok()?;
    let mut val: u64 = 0;
    let mut len = std::mem::size_of::<u64>() as libc::size_t;
    unsafe {
        (libc::sysctlbyname(cname.as_ptr(), &mut val as *mut _ as *mut _, &mut len, std::ptr::null_mut(), 0) == 0).then_some(val)
    }
}
