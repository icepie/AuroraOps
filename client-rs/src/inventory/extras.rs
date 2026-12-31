//! Cross-platform hardware & peripheral parsers (EDID, USB classes, PCI IDs, CUPS IPP)
//! and Linux native sysfs/procfs/DRM/USB/CUPS collectors.

use super::*;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct ParsedEdid {
    pub manufacturer: String,
    pub product_code: String,
    pub model: String,
    pub serial_no: String,
    pub width_px: u32,
    pub height_px: u32,
    pub diagonal_inches: f64,
}

/// Pure-Rust EDID 1.3/1.4 128-byte parser (shared by Linux DRM and Windows Registry EDID).
pub fn parse_edid(raw: &[u8]) -> Option<ParsedEdid> {
    if raw.len() < 128 {
        return None;
    }
    const HEADER: [u8; 8] = [0x00, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x00];
    if raw[..8] != HEADER {
        return None;
    }

    // 3-character compressed PnP ID in bytes 8..10 (big-endian 5-bit ASCII offset by 'A' - 1)
    let mfg_word = u16::from_be_bytes([raw[8], raw[9]]);
    let c1 = (((mfg_word >> 10) & 0x1F) as u8).saturating_add(b'@') as char;
    let c2 = (((mfg_word >> 5) & 0x1F) as u8).saturating_add(b'@') as char;
    let c3 = ((mfg_word & 0x1F) as u8).saturating_add(b'@') as char;
    let pnp = format!("{c1}{c2}{c3}");
    let manufacturer = pnp_vendor_name(&pnp).unwrap_or(&pnp).to_string();

    let prod_code = u16::from_le_bytes([raw[10], raw[11]]);
    let product_code = format!("{prod_code:04X}");

    let serial_num = u32::from_le_bytes([raw[12], raw[13], raw[14], raw[15]]);
    let mut serial_no = if serial_num != 0 && serial_num != 0x0101_0101 {
        serial_num.to_string()
    } else {
        String::new()
    };

    // Physical screen size in cm (bytes 21, 22)
    let h_cm = raw[21] as f64;
    let v_cm = raw[22] as f64;
    let diagonal_inches = if h_cm > 0.0 && v_cm > 0.0 {
        let diag_cm = (h_cm * h_cm + v_cm * v_cm).sqrt();
        (diag_cm / 2.54 * 10.0).round() / 10.0
    } else {
        0.0
    };

    let mut width_px = 0u32;
    let mut height_px = 0u32;
    let mut model = String::new();

    // Four 18-byte descriptor blocks starting at offset 54
    for idx in 0..4 {
        let off = 54 + idx * 18;
        let block = &raw[off..off + 18];
        if block[0] == 0 && block[1] == 0 && block[2] == 0 {
            let tag = block[3];
            let text = String::from_utf8_lossy(&block[5..18])
                .trim_matches(|c: char| c == '\n' || c == '\r' || c == '\0' || c == ' ')
                .to_string();
            match tag {
                0xFC if !text.is_empty() => model = text,
                0xFF if !text.is_empty() => serial_no = text,
                _ => {}
            }
        } else if width_px == 0 {
            // Detailed Timing Descriptor (preferred mode)
            let h_active = (block[2] as u32) | (((block[4] as u32) & 0xF0) << 4);
            let v_active = (block[5] as u32) | (((block[7] as u32) & 0xF0) << 4);
            if h_active >= 320 && v_active >= 200 {
                width_px = h_active;
                height_px = v_active;
            }
        }
    }

    Some(ParsedEdid {
        manufacturer,
        product_code,
        model,
        serial_no,
        width_px,
        height_px,
        diagonal_inches,
    })
}

fn pnp_vendor_name(code: &str) -> Option<&'static str> {
    Some(match code {
        "ACI" | "AUS" => "ASUS",
        "ACR" => "Acer",
        "AOC" => "AOC",
        "APP" => "Apple",
        "AUO" => "AUO",
        "BNQ" => "BenQ",
        "BOE" => "BOE",
        "CMN" => "Innolux",
        "CSO" => "CSOT",
        "DEL" => "Dell",
        "EIZ" => "EIZO",
        "GSM" | "LGD" => "LG",
        "HKC" => "HKC",
        "HPN" | "HWP" => "HP",
        "HUA" | "HWE" => "Huawei",
        "IVM" => "Iiyama",
        "LEN" => "Lenovo",
        "MSI" => "MSI",
        "NEC" => "NEC",
        "PHL" => "Philips",
        "SAM" | "SDC" => "Samsung",
        "SHP" => "Sharp",
        "SKY" => "Skyworth",
        "SNY" => "Sony",
        "VSC" => "ViewSonic",
        "XMI" => "Xiaomi",
        _ => return None,
    })
}

pub fn pci_vendor_name(hex_vendor: &str) -> &'static str {
    match hex_vendor
        .trim()
        .trim_start_matches("0x")
        .trim_start_matches("0X")
        .to_ascii_lowercase()
        .as_str()
    {
        "10de" => "NVIDIA",
        "1002" | "1022" => "AMD",
        "8086" => "Intel",
        "1ed5" => "Moore Threads",
        "0731" => "Jingjia Micro",
        "6766" => "Glenfly",
        "19e5" => "Huawei",
        "1db7" => "Phytium",
        "1a03" => "ASPEED",
        "102b" => "Matrox",
        "1af4" | "1b36" => "Red Hat / VirtIO",
        "1234" => "QEMU",
        "15ad" => "VMware",
        "1414" => "Microsoft",
        "106b" => "Apple",
        _ => "",
    }
}

pub fn classify_usb_class_hex(class_hex: &str) -> &'static str {
    match class_hex.trim().to_ascii_lowercase().as_str() {
        "08" => "usb_storage",
        "07" => "printer",
        "0b" => "smartcard",
        "06" => "mtp_ptp",
        "02" | "0a" => "usb_network",
        "0e" => "camera",
        "01" => "audio",
        "03" => "hid",
        "09" => "hub",
        "e0" => "bluetooth",
        _ => "other",
    }
}

#[cfg(target_os = "linux")]
fn classify_usb_descriptor(
    dev_class: &str,
    iface_descriptors: &[(String, String, String, String)],
    manufacturer: &str,
    product: &str,
    has_block_dev: bool,
) -> (&'static str, String) {
    if has_block_dev {
        return ("usb_storage", "08".into());
    }
    let lower_text = format!("{manufacturer} {product}").to_ascii_lowercase();

    // Check explicit interface class + subclass/protocol signals first for high precision.
    for (cls, sub, proto, iface_name) in iface_descriptors {
        let iface_lower = iface_name.to_ascii_lowercase();
        if cls == "08" {
            return ("usb_storage", "08".into());
        }
        if cls == "07" {
            return ("printer", "07".into());
        }
        if cls == "0b" {
            return ("smartcard", "0b".into());
        }
        // RNDIS / CDC-ECM / CDC-NCM / USB Ethernet / mobile tethering
        if matches!(cls.as_str(), "02" | "0a")
            || (cls == "e0" && sub == "01" && proto == "03")
            || (cls == "ef" && sub == "04")
            || iface_lower.contains("rndis")
            || iface_lower.contains("ethernet")
            || iface_lower.contains("ecm")
            || iface_lower.contains("ncm")
        {
            return ("usb_network", cls.clone());
        }
        // MTP / PTP phones & media transfer
        if cls == "06"
            || iface_lower.contains("mtp")
            || iface_lower.contains("ptp")
            || (cls == "ff" && sub == "ff" && proto == "00" && iface_lower.contains("mtp"))
            || (cls == "ff" && sub == "42" && proto == "01")
        {
            return ("mtp_ptp", cls.clone());
        }
        // Bluetooth radio (class E0, subclass 01, protocol 01)
        if cls == "e0" && sub == "01" && proto == "01" {
            return ("bluetooth", "e0".into());
        }
    }

    // Priority fallback across standard USB device/interface classes
    for preferred in ["08", "07", "0b", "06", "02", "0a", "0e", "01", "e0", "03", "09"] {
        if iface_descriptors.iter().any(|(c, _, _, _)| c == preferred) || dev_class == preferred {
            return (classify_usb_class_hex(preferred), preferred.into());
        }
    }

    // Name heuristic for vendor-specific (0xFF) phones, modems, scanners, fingerprint/UKey
    if ["mtp", "android", "iphone", "ipad", "huawei", "xiaomi", "oppo", "vivo", "honor"]
        .iter()
        .any(|kw| lower_text.contains(kw))
    {
        return ("mtp_ptp", dev_class.to_string());
    }
    if ["rndis", "ethernet", "lan", "wifi", "wi-fi", "802.11", "wlan", "4g", "5g"]
        .iter()
        .any(|kw| lower_text.contains(kw))
    {
        return ("usb_network", dev_class.to_string());
    }
    if lower_text.contains("bluetooth") {
        return ("bluetooth", dev_class.to_string());
    }
    if lower_text.contains("camera") || lower_text.contains("webcam") {
        return ("camera", dev_class.to_string());
    }
    if lower_text.contains("ukey")
        || lower_text.contains("smart card")
        || lower_text.contains("smartcard")
        || lower_text.contains("token")
    {
        return ("smartcard", dev_class.to_string());
    }

    ("other", dev_class.to_string())
}

pub fn classify_windows_printer_connection(port_name: &str, driver_name: &str) -> (&'static str, bool) {
    let port = port_name.trim().to_ascii_uppercase();
    let drv = driver_name.trim().to_ascii_lowercase();
    if port.starts_with("PORTPROMPT")
        || port.starts_with("SHRFAX")
        || port.starts_with("NUL")
        || port.starts_with("FILE:")
        || drv.contains("print to pdf")
        || drv.contains("xps document")
        || drv.contains("onenote")
        || drv.contains("microsoft shared fax")
        || drv.contains("pdf")
    {
        return ("virtual", true);
    }
    if port.starts_with("USB") {
        return ("usb", false);
    }
    if port.starts_with("IP_")
        || port.starts_with("WSD")
        || port.starts_with("\\\\")
        || port.contains("://")
        || port.starts_with("TCP")
    {
        return ("network", false);
    }
    ("local", false)
}

/// Pure-Rust IPP (RFC 8010/8011) response parser for `CUPS-Get-Printers`.
/// Extracts printer name, info/make-model, device-uri, location, and state.
pub fn parse_ipp_printers(body: &[u8], source: &str) -> Vec<PrinterInfo> {
    if body.len() < 9 {
        return vec![];
    }
    let mut off = 8usize; // skip version(2) + status(2) + request-id(4)
    let mut printers = Vec::new();
    let mut cur: Option<BTreeMap<String, String>> = None;

    while off < body.len() {
        let tag = body[off];
        off += 1;
        if tag == 0x03 {
            // end-of-attributes-tag
            break;
        }
        if tag <= 0x0F {
            // delimiter tag (0x04 = printer-attributes-tag)
            if let Some(attrs) = cur.take() {
                if let Some(p) = build_cups_printer(attrs, source) {
                    printers.push(p);
                }
            }
            if tag == 0x04 {
                cur = Some(BTreeMap::new());
            }
            continue;
        }
        if off + 2 > body.len() {
            break;
        }
        let name_len = u16::from_be_bytes([body[off], body[off + 1]]) as usize;
        off += 2;
        if off + name_len + 2 > body.len() {
            break;
        }
        let name = String::from_utf8_lossy(&body[off..off + name_len]).into_owned();
        off += name_len;
        let val_len = u16::from_be_bytes([body[off], body[off + 1]]) as usize;
        off += 2;
        if off + val_len > body.len() {
            break;
        }
        let val_bytes = &body[off..off + val_len];
        off += val_len;

        if let Some(map) = cur.as_mut() {
            if !name.is_empty() {
                let val_str = match tag {
                    0x21 | 0x23 if val_len == 4 => {
                        i32::from_be_bytes([val_bytes[0], val_bytes[1], val_bytes[2], val_bytes[3]])
                            .to_string()
                    }
                    0x22 if val_len == 1 => if val_bytes[0] != 0 { "true" } else { "false" }.into(),
                    _ => String::from_utf8_lossy(val_bytes).trim().to_string(),
                };
                map.entry(name).or_insert(val_str);
            }
        }
    }
    if let Some(attrs) = cur.take() {
        if let Some(p) = build_cups_printer(attrs, source) {
            printers.push(p);
        }
    }
    printers
}

fn build_cups_printer(attrs: BTreeMap<String, String>, source: &str) -> Option<PrinterInfo> {
    let name = attrs
        .get("printer-name")
        .or_else(|| attrs.get("printer-info"))
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())?
        .to_string();
    let uri = attrs.get("device-uri").cloned().unwrap_or_default();
    let uri_lower = uri.to_ascii_lowercase();
    let driver = attrs
        .get("printer-make-and-model")
        .cloned()
        .unwrap_or_default();
    let (conn_type, is_virtual) = if uri_lower.starts_with("cups-pdf")
        || uri_lower.starts_with("file:")
        || driver.to_ascii_lowercase().contains("pdf")
    {
        ("virtual", true)
    } else if uri_lower.starts_with("usb:") {
        ("usb", false)
    } else if uri_lower.starts_with("ipp")
        || uri_lower.starts_with("socket:")
        || uri_lower.starts_with("lpd:")
        || uri_lower.starts_with("smb:")
        || uri_lower.starts_with("dnssd:")
    {
        ("network", false)
    } else {
        ("local", false)
    };
    let state = match attrs.get("printer-state").map(|s| s.as_str()) {
        Some("3") => "idle",
        Some("4") => "printing",
        Some("5") => "paused",
        _ => "idle",
    }
    .to_string();
    Some(PrinterInfo {
        printer_key: format!("cups:{}", name.to_ascii_lowercase()),
        name,
        driver_name: driver,
        port_name: uri,
        connection_type: conn_type.into(),
        location: attrs.get("printer-location").cloned().unwrap_or_default(),
        share_name: String::new(),
        state,
        is_default: false,
        is_virtual,
        source: source.into(),
        quality: QUALITY_OBSERVED.into(),
    })
}

pub fn parse_cups_printers_conf(conf: &str, source: &str) -> Vec<PrinterInfo> {
    let mut out = Vec::new();
    let mut cur_name = String::new();
    let mut is_default = false;
    let mut driver = String::new();
    let mut uri = String::new();
    let mut location = String::new();
    let mut state = "idle".to_string();

    let flush = |out: &mut Vec<PrinterInfo>,
                 name: &mut String,
                 is_def: &mut bool,
                 drv: &mut String,
                 uri: &mut String,
                 loc: &mut String,
                 st: &mut String| {
        if !name.is_empty() {
            let mut attrs = BTreeMap::new();
            attrs.insert("printer-name".into(), name.clone());
            attrs.insert("printer-make-and-model".into(), drv.clone());
            attrs.insert("device-uri".into(), uri.clone());
            attrs.insert("printer-location".into(), loc.clone());
            if let Some(mut p) = build_cups_printer(attrs, source) {
                p.is_default = *is_def;
                p.state = st.clone();
                out.push(p);
            }
        }
        name.clear();
        *is_def = false;
        drv.clear();
        uri.clear();
        loc.clear();
        *st = "idle".into();
    };

    for raw_line in conf.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(rest) = line
            .strip_prefix("<DefaultPrinter ")
            .or_else(|| line.strip_prefix("<Printer "))
        {
            flush(
                &mut out,
                &mut cur_name,
                &mut is_default,
                &mut driver,
                &mut uri,
                &mut location,
                &mut state,
            );
            is_default = line.starts_with("<DefaultPrinter ");
            cur_name = rest.trim_end_matches('>').trim().to_string();
        } else if line.starts_with("</DefaultPrinter>") || line.starts_with("</Printer>") {
            flush(
                &mut out,
                &mut cur_name,
                &mut is_default,
                &mut driver,
                &mut uri,
                &mut location,
                &mut state,
            );
        } else if !cur_name.is_empty() {
            if let Some(v) = line.strip_prefix("MakeModel ") {
                driver = v.trim().to_string();
            } else if let Some(v) = line.strip_prefix("DeviceURI ") {
                uri = v.trim().to_string();
            } else if let Some(v) = line.strip_prefix("Location ") {
                location = v.trim().to_string();
            } else if let Some(v) = line.strip_prefix("State ") {
                state = v.trim().to_ascii_lowercase();
            }
        }
    }
    flush(
        &mut out,
        &mut cur_name,
        &mut is_default,
        &mut driver,
        &mut uri,
        &mut location,
        &mut state,
    );
    out
}

#[cfg(target_os = "linux")]
pub fn collect_linux_motherboard(
    root: &Path,
    now: &str,
    include_serials: bool,
) -> Section<MotherboardInfo> {
    let dmi_dir = root.join("sys/class/dmi/id");
    let mut info = MotherboardInfo {
        board_vendor: sanitize_firmware_string(&read_trimmed(&dmi_dir.join("board_vendor"))),
        board_name: sanitize_firmware_string(&read_trimmed(&dmi_dir.join("board_name"))),
        board_version: sanitize_firmware_string(&read_trimmed(&dmi_dir.join("board_version"))),
        board_serial: if include_serials {
            sanitize_firmware_string(&read_trimmed(&dmi_dir.join("board_serial")))
        } else {
            String::new()
        },
        bios_vendor: sanitize_firmware_string(&read_trimmed(&dmi_dir.join("bios_vendor"))),
        bios_version: sanitize_firmware_string(&read_trimmed(&dmi_dir.join("bios_version"))),
        bios_date: sanitize_firmware_string(&read_trimmed(&dmi_dir.join("bios_date"))),
        system_vendor: sanitize_firmware_string(&read_trimmed(&dmi_dir.join("sys_vendor"))),
        system_model: sanitize_firmware_string(&read_trimmed(&dmi_dir.join("product_name"))),
        system_serial: if include_serials {
            sanitize_firmware_string(&read_trimmed(&dmi_dir.join("product_serial")))
        } else {
            String::new()
        },
        system_uuid: if include_serials {
            sanitize_firmware_string(&read_trimmed(&dmi_dir.join("product_uuid")))
        } else {
            String::new()
        },
    };
    let mut source = "linux:sysfs_dmi".to_string();

    if info.system_model.is_empty() {
        let dt_model = sanitize_firmware_string(&read_trimmed(&root.join("proc/device-tree/model")));
        if !dt_model.is_empty() {
            info.system_model = dt_model;
            source = "linux:sysfs_dmi+device_tree".into();
        }
    }

    if let Ok(raw) = fs::read(root.join("sys/firmware/dmi/tables/DMI")) {
        let sm = parse_smbios_table(&raw, "linux:smbios_dmi_table", include_serials);
        if info.board_vendor.is_empty() {
            info.board_vendor = sm.board_vendor;
        }
        if info.board_name.is_empty() {
            info.board_name = sm.board_name;
        }
        if info.board_version.is_empty() {
            info.board_version = sm.board_version;
        }
        if info.board_serial.is_empty() && include_serials {
            info.board_serial = sm.board_serial;
        }
        if info.bios_vendor.is_empty() {
            info.bios_vendor = sm.bios_vendor;
        }
        if info.bios_version.is_empty() {
            info.bios_version = sm.bios_version;
        }
        if info.bios_date.is_empty() {
            info.bios_date = sm.bios_date;
        }
        if info.system_vendor.is_empty() {
            info.system_vendor = sm.system_vendor;
        }
        if info.system_model.is_empty() {
            info.system_model = sm.system_model;
        }
        if info.system_serial.is_empty() && include_serials {
            info.system_serial = sm.system_serial;
        }
        source = "linux:sysfs_dmi+smbios".into();
    }

    let has_any = !info.board_name.is_empty()
        || !info.bios_version.is_empty()
        || !info.system_model.is_empty();
    Section {
        quality: if has_any {
            QUALITY_OBSERVED
        } else {
            QUALITY_UNSUPPORTED
        }
        .into(),
        source,
        observed_at: now.into(),
        error: if has_any {
            String::new()
        } else {
            "DMI/SMBIOS motherboard information unavailable".into()
        },
        value: has_any.then_some(info),
    }
}

#[cfg(target_os = "linux")]
pub fn collect_linux_gpus(root: &Path, now: &str) -> Section<Vec<GpuInfo>> {
    let drm_dir = root.join("sys/class/drm");
    let entries = match fs::read_dir(&drm_dir) {
        Ok(e) => e,
        Err(err) => {
            return Section {
                quality: classify_io_err(&err).into(),
                source: "linux:sysfs_drm".into(),
                observed_at: now.into(),
                error: err.to_string(),
                value: None,
            };
        }
    };

    let mut seen_keys = BTreeSet::new();
    let mut gpus = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.starts_with("card") || name.contains('-') {
            continue;
        }
        let dev_dir = entry.path().join("device");
        if !dev_dir.exists() {
            continue;
        }
        let vendor_hex = read_trimmed(&dev_dir.join("vendor"));
        let device_hex = read_trimmed(&dev_dir.join("device"));
        let uevent = fs::read_to_string(dev_dir.join("uevent")).unwrap_or_default();
        let mut driver = String::new();
        let mut pci_slot = String::new();
        for line in uevent.lines() {
            if let Some(v) = line.strip_prefix("DRIVER=") {
                driver = v.trim().to_string();
            } else if let Some(v) = line.strip_prefix("PCI_SLOT_NAME=") {
                pci_slot = v.trim().to_string();
            }
        }
        let gpu_key = if !pci_slot.is_empty() {
            format!("pci:{pci_slot}")
        } else {
            format!("drm:{name}")
        };
        if !seen_keys.insert(gpu_key.clone()) {
            continue;
        }
        let vendor = pci_vendor_name(&vendor_hex).to_string();
        let product_name = read_trimmed(&dev_dir.join("product_name"));
        let display_name = if !product_name.is_empty() {
            product_name
        } else if !vendor.is_empty() && !device_hex.is_empty() {
            let short_dev = device_hex.trim_start_matches("0x").to_ascii_uppercase();
            if !driver.is_empty() {
                format!("{vendor} GPU [{short_dev}] ({driver})")
            } else {
                format!("{vendor} GPU [{short_dev}]")
            }
        } else if !driver.is_empty() {
            format!("DRM Graphics ({driver})")
        } else {
            continue;
        };

        let vram_bytes = read_trimmed(&dev_dir.join("mem_info_vram_total"))
            .parse::<u64>()
            .unwrap_or(0);

        gpus.push(GpuInfo {
            gpu_key,
            name: display_name,
            vendor,
            memory_bytes: vram_bytes,
            cores: 0,
            driver_version: driver,
            bus_type: if pci_slot.is_empty() {
                "Platform".into()
            } else {
                "PCIe".into()
            },
            source: "linux:sysfs_drm".into(),
            quality: QUALITY_OBSERVED.into(),
        });
    }

    Section {
        quality: QUALITY_OBSERVED.into(),
        source: "linux:sysfs_drm".into(),
        observed_at: now.into(),
        error: String::new(),
        value: Some(gpus),
    }
}

#[cfg(target_os = "linux")]
pub fn collect_linux_nics(root: &Path, now: &str) -> Section<Vec<NicInfo>> {
    let net_dir = root.join("sys/class/net");
    let entries = match fs::read_dir(&net_dir) {
        Ok(e) => e,
        Err(err) => {
            return Section {
                quality: classify_io_err(&err).into(),
                source: "linux:sysfs_net".into(),
                observed_at: now.into(),
                error: err.to_string(),
                value: None,
            };
        }
    };

    let ip_map = read_unix_interface_ips();
    let mut nics = Vec::new();
    for entry in entries.flatten() {
        let iface = entry.file_name().to_string_lossy().into_owned();
        if iface == "lo" {
            continue;
        }
        let path = entry.path();
        let has_hw_device = path.join("device").exists();
        let is_virtual = !has_hw_device
            || iface.starts_with("docker")
            || iface.starts_with("veth")
            || iface.starts_with("br-")
            || iface.starts_with("virbr")
            || iface.starts_with("tun")
            || iface.starts_with("tap");
        let mac = read_trimmed(&path.join("address"));
        if mac == "00:00:00:00:00:00" && is_virtual {
            continue;
        }
        let speed_mbps = read_trimmed(&path.join("speed"))
            .parse::<i64>()
            .ok()
            .filter(|&v| v > 0)
            .unwrap_or(0) as u64;
        let link_up = read_trimmed(&path.join("operstate")).eq_ignore_ascii_case("up");
        let driver = fs::read_to_string(path.join("device/uevent"))
            .ok()
            .and_then(|s| {
                s.lines()
                    .find_map(|l| l.strip_prefix("DRIVER=").map(|v| v.trim().to_string()))
            })
            .unwrap_or_default();
        let (ipv4_addrs, ipv6_addrs) = ip_map.get(&iface).cloned().unwrap_or_default();
        let nic_key = if !mac.is_empty() && mac != "00:00:00:00:00:00" {
            format!("mac:{}", mac.to_ascii_lowercase())
        } else {
            format!("iface:{iface}")
        };
        nics.push(NicInfo {
            nic_key,
            name: iface,
            description: driver.clone(),
            mac_address: mac,
            speed_mbps,
            link_up,
            is_virtual,
            ipv4_addrs,
            ipv6_addrs,
            driver,
            source: "linux:sysfs_net".into(),
            quality: QUALITY_OBSERVED.into(),
        });
    }
    nics.sort_by(|a, b| a.is_virtual.cmp(&b.is_virtual).then(a.name.cmp(&b.name)));
    Section {
        quality: QUALITY_OBSERVED.into(),
        source: "linux:sysfs_net".into(),
        observed_at: now.into(),
        error: String::new(),
        value: Some(nics),
    }
}

#[cfg(unix)]
pub fn read_unix_interface_ips() -> BTreeMap<String, (Vec<String>, Vec<String>)> {
    let mut map: BTreeMap<String, (Vec<String>, Vec<String>)> = BTreeMap::new();
    unsafe {
        let mut ifap: *mut libc::ifaddrs = std::ptr::null_mut();
        if libc::getifaddrs(&mut ifap) != 0 {
            return map;
        }
        let mut cur = ifap;
        while !cur.is_null() {
            let ifa = &*cur;
            if !ifa.ifa_name.is_null() && !ifa.ifa_addr.is_null() {
                let name = std::ffi::CStr::from_ptr(ifa.ifa_name)
                    .to_string_lossy()
                    .into_owned();
                let family = (*ifa.ifa_addr).sa_family as i32;
                if family == libc::AF_INET {
                    let sa = &*(ifa.ifa_addr as *const libc::sockaddr_in);
                    let ip = std::net::Ipv4Addr::from(u32::from_be(sa.sin_addr.s_addr));
                    if !ip.is_loopback() {
                        let entry = map.entry(name).or_default();
                        let s = ip.to_string();
                        if !entry.0.contains(&s) {
                            entry.0.push(s);
                        }
                    }
                } else if family == libc::AF_INET6 {
                    let sa = &*(ifa.ifa_addr as *const libc::sockaddr_in6);
                    let ip = std::net::Ipv6Addr::from(sa.sin6_addr.s6_addr);
                    if !ip.is_loopback() && !ip.is_unicast_link_local() {
                        let entry = map.entry(name).or_default();
                        let s = ip.to_string();
                        if !entry.1.contains(&s) {
                            entry.1.push(s);
                        }
                    }
                }
            }
            cur = ifa.ifa_next;
        }
        libc::freeifaddrs(ifap);
    }
    map
}

#[cfg(target_os = "linux")]
pub fn collect_linux_monitors(
    root: &Path,
    now: &str,
    include_serials: bool,
) -> Section<Vec<MonitorInfo>> {
    let drm_dir = root.join("sys/class/drm");
    let entries = match fs::read_dir(&drm_dir) {
        Ok(e) => e,
        Err(err) => {
            return Section {
                quality: classify_io_err(&err).into(),
                source: "linux:sysfs_drm_edid".into(),
                observed_at: now.into(),
                error: err.to_string(),
                value: None,
            };
        }
    };

    let mut monitors = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.contains('-') {
            continue;
        }
        let path = entry.path();
        if !read_trimmed(&path.join("status")).eq_ignore_ascii_case("connected") {
            continue;
        }
        let iface = name
            .split_once('-')
            .map(|(_, rest)| rest.to_string())
            .unwrap_or_else(|| name.clone());
        let edid = fs::read(path.join("edid"))
            .ok()
            .and_then(|raw| parse_edid(&raw));
        let (mut width_px, mut height_px) = edid
            .as_ref()
            .map(|e| (e.width_px, e.height_px))
            .unwrap_or((0, 0));
        if width_px == 0 {
            if let Some(first_mode) = read_trimmed(&path.join("modes")).lines().next() {
                if let Some((w, h)) = first_mode.split_once('x') {
                    width_px = w.parse().unwrap_or(0);
                    height_px = h.parse().unwrap_or(0);
                }
            }
        }
        let (manufacturer, model, serial_no, diag) = match edid {
            Some(e) => (
                e.manufacturer,
                if e.model.is_empty() {
                    e.product_code
                } else {
                    e.model
                },
                if include_serials {
                    e.serial_no
                } else {
                    String::new()
                },
                e.diagonal_inches,
            ),
            None => (String::new(), iface.clone(), String::new(), 0.0),
        };
        let mon_key = if !serial_no.is_empty() {
            format!("edid:{manufacturer}:{model}:{serial_no}")
        } else {
            format!("drm:{name}")
        };
        let display_name = [manufacturer.as_str(), model.as_str()]
            .into_iter()
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(" ");
        monitors.push(MonitorInfo {
            monitor_key: mon_key,
            name: if display_name.is_empty() {
                iface.clone()
            } else {
                display_name
            },
            manufacturer,
            model,
            serial_no,
            width_px,
            height_px,
            diagonal_inches: diag,
            interface_type: iface,
            source: "linux:sysfs_drm_edid".into(),
            quality: QUALITY_OBSERVED.into(),
        });
    }

    Section {
        quality: QUALITY_OBSERVED.into(),
        source: "linux:sysfs_drm_edid".into(),
        observed_at: now.into(),
        error: String::new(),
        value: Some(monitors),
    }
}

#[cfg(target_os = "linux")]
pub fn collect_linux_optical_drives(root: &Path, now: &str) -> Section<Vec<OpticalDriveInfo>> {
    let block_dir = root.join("sys/class/block");
    let entries = match fs::read_dir(&block_dir) {
        Ok(e) => e,
        Err(err) => {
            return Section {
                quality: classify_io_err(&err).into(),
                source: "linux:sysfs_sr".into(),
                observed_at: now.into(),
                error: err.to_string(),
                value: None,
            };
        }
    };

    let cdrom_info = fs::read_to_string(root.join("proc/sys/dev/cdrom/info")).unwrap_or_default();
    let cdrom_caps = parse_linux_cdrom_capabilities(&cdrom_info);

    let mut drives = Vec::new();
    for entry in entries.flatten() {
        let dev_name = entry.file_name().to_string_lossy().into_owned();
        if !dev_name.starts_with("sr") {
            continue;
        }
        let path = entry.path();
        let vendor = sanitize_firmware_string(&read_trimmed(&path.join("device/vendor")));
        let model = sanitize_firmware_string(&read_trimmed(&path.join("device/model")));
        let rev = sanitize_firmware_string(&read_trimmed(&path.join("device/rev")));
        let canonical = fs::canonicalize(&path)
            .map(|p| p.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();
        let bus_type = if canonical.contains("/usb") {
            "USB"
        } else if canonical.contains("/ata") {
            "SATA"
        } else {
            "SCSI/ATAPI"
        }
        .to_string();
        let udev = super::read_udev_props(root, 'b', &read_trimmed(&path.join("dev")));
        let raw_serial = sanitize_firmware_string(
            udev.get("ID_SERIAL_SHORT")
                .map(String::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or(&read_trimmed(&path.join("device/serial"))),
        );
        let drive_key = if !raw_serial.is_empty() {
            format!("sr:serial:{}", raw_serial.to_ascii_lowercase().replace(' ', "_"))
        } else {
            format!("sr:{dev_name}")
        };
        let media_types = cdrom_caps.get(&dev_name).cloned().unwrap_or_default();
        drives.push(OpticalDriveInfo {
            drive_key,
            device_name: dev_name,
            vendor,
            model,
            firmware_rev: rev,
            bus_type,
            media_types,
            serial_no: raw_serial,
            source: if udev.is_empty() {
                "linux:sysfs_sr".into()
            } else {
                "linux:sysfs_sr+udev_db".into()
            },
            quality: QUALITY_OBSERVED.into(),
        });
    }
    drives.sort_by(|a, b| a.device_name.cmp(&b.device_name));
    Section {
        quality: QUALITY_OBSERVED.into(),
        source: "linux:sysfs_sr".into(),
        observed_at: now.into(),
        error: String::new(),
        value: Some(drives),
    }
}

#[cfg(target_os = "linux")]
fn parse_linux_cdrom_capabilities(raw: &str) -> BTreeMap<String, Vec<String>> {
    let mut drive_names: Vec<String> = Vec::new();
    let mut caps: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for line in raw.lines() {
        let Some((label, rest)) = line.split_once(':') else {
            continue;
        };
        let label = label.trim();
        let vals: Vec<&str> = rest.split_whitespace().collect();
        if label.eq_ignore_ascii_case("drive name") {
            drive_names = vals.into_iter().map(|s| s.to_string()).collect();
            for d in &drive_names {
                caps.entry(d.clone()).or_default();
            }
            continue;
        }
        let media = match label {
            "Can write CD-R" => Some("CD-R"),
            "Can write CD-RW" => Some("CD-RW"),
            "Can read DVD" => Some("DVD"),
            "Can write DVD-R" => Some("DVD-R"),
            "Can write DVD-RAM" => Some("DVD-RAM"),
            _ => None,
        };
        if let Some(tag) = media {
            for (idx, val) in vals.iter().enumerate() {
                if *val == "1" {
                    if let Some(dn) = drive_names.get(idx) {
                        caps.entry(dn.clone()).or_default().push(tag.to_string());
                    }
                }
            }
        }
    }
    caps
}

#[cfg(target_os = "linux")]
pub fn collect_linux_usb_devices(
    root: &Path,
    now: &str,
    include_serials: bool,
) -> Section<Vec<UsbDeviceInfo>> {
    let usb_dir = root.join("sys/bus/usb/devices");
    let entries = match fs::read_dir(&usb_dir) {
        Ok(e) => e,
        Err(err) => {
            return Section {
                quality: classify_io_err(&err).into(),
                source: "linux:sysfs_usb".into(),
                observed_at: now.into(),
                error: err.to_string(),
                value: None,
            };
        }
    };

    // Map USB sysfs bus path (e.g. "2-1.3") -> (block_dev_name, capacity_bytes)
    let usb_blocks = collect_linux_usb_block_map(root);
    let mut devices = Vec::new();

    for entry in entries.flatten() {
        let bus_path = entry.file_name().to_string_lossy().into_owned();
        if bus_path.starts_with("usb") || bus_path.contains(':') {
            continue;
        }
        let path = entry.path();
        let vid = read_trimmed(&path.join("idVendor")).to_ascii_lowercase();
        let pid = read_trimmed(&path.join("idProduct")).to_ascii_lowercase();
        if vid.is_empty() || pid.is_empty() {
            continue;
        }
        // Filter out internal Linux Foundation root hubs and empty bare hubs without product name
        let dev_class = read_trimmed(&path.join("bDeviceClass")).to_ascii_lowercase();
        if vid == "1d6b" {
            continue;
        }
        let udev = super::read_udev_props(root, 'c', &read_trimmed(&path.join("dev")));
        let manufacturer = sanitize_firmware_string(&read_trimmed(&path.join("manufacturer")));
        let manufacturer = if manufacturer.is_empty() {
            sanitize_firmware_string(
                udev.get("ID_VENDOR_FROM_DATABASE")
                    .or_else(|| udev.get("ID_VENDOR"))
                    .map(String::as_str)
                    .unwrap_or(""),
            )
        } else {
            manufacturer
        };
        let product = sanitize_firmware_string(&read_trimmed(&path.join("product")));
        let product = if product.is_empty() {
            sanitize_firmware_string(
                udev.get("ID_MODEL_FROM_DATABASE")
                    .or_else(|| udev.get("ID_MODEL"))
                    .map(String::as_str)
                    .unwrap_or(""),
            )
        } else {
            product
        };
        if dev_class == "09" && product.is_empty() && manufacturer.is_empty() {
            // Skip unnamed internal motherboard USB hub chips (e.g. Renesas 045b:0209/0210)
            continue;
        }

        // Determine effective class from interface descriptors when device class is 00 (per-interface)
        let mut iface_descriptors = Vec::new();
        if let Ok(sub_entries) = fs::read_dir(&path) {
            for sub in sub_entries.flatten() {
                let sname = sub.file_name().to_string_lossy().into_owned();
                if sname.contains(':') {
                    let cls = read_trimmed(&sub.path().join("bInterfaceClass")).to_ascii_lowercase();
                    let sub_cls = read_trimmed(&sub.path().join("bInterfaceSubClass")).to_ascii_lowercase();
                    let proto = read_trimmed(&sub.path().join("bInterfaceProtocol")).to_ascii_lowercase();
                    let iface_name = read_trimmed(&sub.path().join("interface"));
                    if !cls.is_empty() {
                        iface_descriptors.push((cls, sub_cls, proto, iface_name));
                    }
                }
            }
        }

        let (block_device, capacity_bytes) = usb_blocks
            .get(&bus_path)
            .cloned()
            .unwrap_or_else(|| (String::new(), 0));
        let (sub_category, primary_class) = classify_usb_descriptor(
            &dev_class,
            &iface_descriptors,
            &manufacturer,
            &product,
            capacity_bytes > 0 || !block_device.is_empty(),
        );

        let serial_no = if include_serials {
            let direct = sanitize_firmware_string(&read_trimmed(&path.join("serial")));
            if !direct.is_empty() {
                direct
            } else {
                sanitize_firmware_string(
                    udev.get("ID_SERIAL_SHORT")
                        .map(String::as_str)
                        .unwrap_or(""),
                )
            }
        } else {
            String::new()
        };
        let speed_mbps = read_trimmed(&path.join("speed"))
            .parse::<f64>()
            .ok()
            .map(|v| v.round() as u32)
            .unwrap_or(0);

        let is_removable = sub_category == "usb_storage" || !block_device.is_empty();

        let name = if !product.is_empty() {
            if !manufacturer.is_empty()
                && !product
                    .to_ascii_lowercase()
                    .starts_with(&manufacturer.to_ascii_lowercase())
            {
                format!("{manufacturer} {product}")
            } else {
                product.clone()
            }
        } else if !manufacturer.is_empty() {
            format!("{manufacturer} ({vid}:{pid})")
        } else {
            format!("USB {vid}:{pid}")
        };

        let usb_key = if !serial_no.is_empty() {
            format!("{vid}:{pid}:{serial_no}")
        } else {
            format!("{vid}:{pid}:{bus_path}")
        };

        devices.push(UsbDeviceInfo {
            usb_key,
            sub_category: sub_category.into(),
            name,
            manufacturer,
            product,
            vendor_id: vid,
            product_id: pid,
            serial_no,
            bus_path,
            speed_mbps,
            usb_class: primary_class,
            capacity_bytes,
            block_device,
            is_removable,
            source: "linux:sysfs_usb".into(),
            quality: QUALITY_OBSERVED.into(),
        });
    }

    devices.sort_by(|a, b| a.usb_key.cmp(&b.usb_key));
    Section {
        quality: QUALITY_OBSERVED.into(),
        source: "linux:sysfs_usb".into(),
        observed_at: now.into(),
        error: String::new(),
        value: Some(devices),
    }
}

#[cfg(target_os = "linux")]
fn collect_linux_usb_block_map(root: &Path) -> BTreeMap<String, (String, u64)> {
    let mut out = BTreeMap::new();
    let Ok(entries) = fs::read_dir(root.join("sys/class/block")) else {
        return out;
    };
    for entry in entries.flatten() {
        let dev = entry.file_name().to_string_lossy().into_owned();
        if dev.starts_with("loop") || dev.starts_with("ram") || dev.starts_with("dm-") || dev.starts_with("sr") {
            continue;
        }
        let p = entry.path();
        if p.join("partition").exists() {
            continue;
        }
        let Ok(canon) = fs::canonicalize(&p) else {
            continue;
        };
        let canon_str = canon.to_string_lossy();
        if !canon_str.contains("/usb") {
            continue;
        }
        let sectors = read_trimmed(&p.join("size")).parse::<u64>().unwrap_or(0);
        if sectors == 0 {
            continue;
        }
        // Extract USB port segment like "2-1.3" right before ":1.0"
        for comp in canon.components() {
            let s = comp.as_os_str().to_string_lossy();
            if let Some((bus_port, _)) = s.split_once(':') {
                if bus_port.contains('-') {
                    let bytes = sectors.saturating_mul(512);
                    out.entry(bus_port.to_string())
                        .and_modify(|(devs, total)| {
                            if !devs.split(',').any(|d| d == dev) {
                                devs.push(',');
                                devs.push_str(&dev);
                            }
                            *total = total.saturating_add(bytes);
                        })
                        .or_insert_with(|| (dev.clone(), bytes));
                    break;
                }
            }
        }
    }
    out
}

#[cfg(target_os = "linux")]
pub fn collect_linux_printers(root: &Path, now: &str) -> Section<Vec<PrinterInfo>> {
    // 1. Try local CUPS Unix socket via pure-Rust IPP CUPS-Get-Printers (non-root readable on Kylin/Ubuntu)
    if let Some(printers) = query_cups_unix_socket(&root.join("run/cups/cups.sock"))
        .or_else(|| query_cups_unix_socket(&root.join("var/run/cups/cups.sock")))
    {
        return Section {
            quality: QUALITY_OBSERVED.into(),
            source: "linux:cups_ipp".into(),
            observed_at: now.into(),
            error: String::new(),
            value: Some(printers),
        };
    }
    // 2. Fallback: parse /etc/cups/printers.conf if readable
    if let Ok(conf) = fs::read_to_string(root.join("etc/cups/printers.conf")) {
        return Section {
            quality: QUALITY_OBSERVED.into(),
            source: "linux:cups_conf".into(),
            observed_at: now.into(),
            error: String::new(),
            value: Some(parse_cups_printers_conf(&conf, "linux:cups_conf")),
        };
    }
    Section {
        quality: QUALITY_OBSERVED.into(),
        source: "linux:cups_none".into(),
        observed_at: now.into(),
        error: String::new(),
        value: Some(vec![]),
    }
}

#[cfg(target_os = "linux")]
fn query_cups_unix_socket(sock_path: &Path) -> Option<Vec<PrinterInfo>> {
    use std::io::{Read, Write};
    use std::os::unix::net::UnixStream;
    use std::time::Duration;

    if !sock_path.exists() {
        return None;
    }
    let mut stream = UnixStream::connect(sock_path).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));

    // Minimal IPP 2.0 CUPS-Get-Printers (operation 0x4002) request
    let mut ipp = Vec::with_capacity(128);
    ipp.extend_from_slice(&[0x02, 0x00, 0x40, 0x02, 0x00, 0x00, 0x00, 0x01]);
    ipp.push(0x01); // operation-attributes-tag
    push_ipp_attr(&mut ipp, 0x47, "attributes-charset", "utf-8");
    push_ipp_attr(&mut ipp, 0x48, "attributes-natural-language", "en");
    ipp.push(0x03); // end-of-attributes-tag

    let http_req = format!(
        "POST / HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/ipp\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        ipp.len()
    );
    stream.write_all(http_req.as_bytes()).ok()?;
    stream.write_all(&ipp).ok()?;

    let mut resp = Vec::new();
    stream.read_to_end(&mut resp).ok()?;
    let body_pos = resp.windows(4).position(|w| w == b"\r\n\r\n")?;
    let body = &resp[body_pos + 4..];
    Some(parse_ipp_printers(body, "linux:cups_ipp"))
}

#[cfg(target_os = "linux")]
fn push_ipp_attr(buf: &mut Vec<u8>, tag: u8, name: &str, val: &str) {
    buf.push(tag);
    buf.extend_from_slice(&(name.len() as u16).to_be_bytes());
    buf.extend_from_slice(name.as_bytes());
    buf.extend_from_slice(&(val.len() as u16).to_be_bytes());
    buf.extend_from_slice(val.as_bytes());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edid_parser_extracts_vendor_model_serial_size_and_resolution() {
        let mut raw = [0u8; 128];
        raw[..8].copy_from_slice(&[0x00, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x00]);
        // "BOE" -> B=2, O=15, E=5 => (2<<10)|(15<<5)|5 = 2048+480+5 = 2533 = 0x09E5
        raw[8..10].copy_from_slice(&0x09E5u16.to_be_bytes());
        raw[10..12].copy_from_slice(&0x08B3u16.to_le_bytes());
        raw[21] = 53; // 53 cm wide
        raw[22] = 30; // 30 cm tall => ~24.0 inches
        // DTD at offset 54: 1920x1080 (1920 = 0x780, 1080 = 0x438)
        raw[54] = 0x02;
        raw[55] = 0x3A;
        raw[54 + 2] = 0x80;
        raw[54 + 4] = 0x70;
        raw[54 + 5] = 0x38;
        raw[54 + 7] = 0x40;
        // Monitor Name descriptor at offset 72 (tag 0xFC)
        raw[72 + 3] = 0xFC;
        raw[72 + 5..72 + 15].copy_from_slice(b"BOE 24FHD\n");
        // Monitor Serial descriptor at offset 90 (tag 0xFF)
        raw[90 + 3] = 0xFF;
        raw[90 + 5..90 + 14].copy_from_slice(b"SN123456\n");

        let parsed = parse_edid(&raw).expect("valid edid");
        assert_eq!(parsed.manufacturer, "BOE");
        assert_eq!(parsed.model, "BOE 24FHD");
        assert_eq!(parsed.serial_no, "SN123456");
        assert_eq!(parsed.width_px, 1920);
        assert_eq!(parsed.height_px, 1080);
        assert!((parsed.diagonal_inches - 24.0).abs() < 0.2);
    }

    #[test]
    fn cups_conf_and_windows_printer_classification_distinguish_virtual_and_physical() {
        let conf = r#"
<DefaultPrinter HP_M403>
MakeModel HP LaserJet Pro M403
DeviceURI usb://HP/LaserJet%20Pro%20M403
Location 3F-Office
State Idle
</DefaultPrinter>
<Printer CUPS_PDF>
MakeModel Generic CUPS-PDF Printer
DeviceURI cups-pdf:/
</Printer>
"#;
        let list = parse_cups_printers_conf(conf, "test");
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].name, "HP_M403");
        assert_eq!(list[0].connection_type, "usb");
        assert!(!list[0].is_virtual);
        assert!(list[0].is_default);
        assert_eq!(list[1].connection_type, "virtual");
        assert!(list[1].is_virtual);

        assert_eq!(
            classify_windows_printer_connection("PORTPROMPT:", "Microsoft Print To PDF"),
            ("virtual", true)
        );
        assert_eq!(
            classify_windows_printer_connection("USB001", "HP LaserJet"),
            ("usb", false)
        );
        assert_eq!(
            classify_windows_printer_connection("IP_192.168.1.50", "Canon"),
            ("network", false)
        );
    }
}
