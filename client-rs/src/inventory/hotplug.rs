use tokio::sync::mpsc;

/// Real-time OS hotplug notification emitted when USB, block, display, printer,
/// or other external peripherals are attached, detached, or change state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HotplugSignal {
    pub action: String,
    pub subsystem: String,
    pub devpath: String,
    pub devtype: String,
    pub devname: String,
    pub product: String,
    pub bus_path: String,
}

const RELEVANT_SUBSYSTEMS: &[&str] = &[
    "usb",
    "block",
    "drm",
    "usbmisc",
    "printer",
    "bluetooth",
    "hidraw",
    "video4linux",
    "sound",
];

/// Parses a kernel NUL-delimited `NETLINK_KOBJECT_UEVENT` payload into a filtered `HotplugSignal`.
pub fn parse_uevent_message(buf: &[u8]) -> Option<HotplugSignal> {
    let mut action = String::new();
    let mut subsystem = String::new();
    let mut devpath = String::new();
    let mut devtype = String::new();
    let mut devname = String::new();
    let mut product = String::new();

    for part in buf.split(|&b| b == 0) {
        if part.is_empty() {
            continue;
        }
        let Ok(s) = std::str::from_utf8(part) else {
            continue;
        };
        if let Some((k, v)) = s.split_once('=') {
            match k {
                "ACTION" => action = v.to_ascii_lowercase(),
                "SUBSYSTEM" => subsystem = v.to_ascii_lowercase(),
                "DEVPATH" => devpath = v.to_string(),
                "DEVTYPE" => devtype = v.to_ascii_lowercase(),
                "DEVNAME" => devname = v.to_string(),
                "PRODUCT" => product = v.to_string(),
                _ => {}
            }
        }
    }

    if action.is_empty() || !RELEVANT_SUBSYSTEMS.contains(&subsystem.as_str()) {
        return None;
    }

    match subsystem.as_str() {
        "usb" => {
            if !matches!(action.as_str(), "add" | "remove" | "bind" | "unbind") {
                return None;
            }
            if !devtype.is_empty() && devtype != "usb_device" {
                return None;
            }
        }
        "block" => {
            if !matches!(action.as_str(), "add" | "remove" | "change") {
                return None;
            }
            if devtype == "partition" {
                return None;
            }
        }
        "drm" => {
            if !matches!(action.as_str(), "add" | "remove" | "change") {
                return None;
            }
        }
        _ => {
            if !matches!(action.as_str(), "add" | "remove") {
                return None;
            }
        }
    }

    let bus_path = extract_usb_bus_path(&devpath);
    Some(HotplugSignal {
        action,
        subsystem,
        devpath,
        devtype,
        devname,
        product,
        bus_path,
    })
}

fn extract_usb_bus_path(devpath: &str) -> String {
    for seg in devpath.rsplit('/') {
        if seg.is_empty() || seg.starts_with("usb") || seg.contains(':') {
            continue;
        }
        if seg.contains('-')
            && seg
                .chars()
                .all(|c| c.is_ascii_digit() || c == '-' || c == '.')
        {
            return seg.to_string();
        }
    }
    String::new()
}

/// Spawns a background OS hotplug watcher that emits `HotplugSignal` events in real time.
/// The watcher stops automatically once the returned receiver is dropped.
pub fn spawn_hotplug_watcher() -> mpsc::Receiver<HotplugSignal> {
    let (tx, rx) = mpsc::channel(64);
    #[cfg(target_os = "linux")]
    spawn_linux_netlink_watcher(tx);
    #[cfg(not(target_os = "linux"))]
    spawn_fallback_poll_watcher(tx);
    rx
}

#[cfg(target_os = "linux")]
fn spawn_linux_netlink_watcher(tx: mpsc::Sender<HotplugSignal>) {
    let _ = std::thread::Builder::new()
        .name("auroraops-hotplug".into())
        .spawn(move || {
            unsafe {
                let fd = libc::socket(
                    libc::AF_NETLINK,
                    libc::SOCK_DGRAM | libc::SOCK_CLOEXEC,
                    libc::NETLINK_KOBJECT_UEVENT,
                );
                if fd < 0 {
                    eprintln!(
                        "auroraops-hotplug: failed to open NETLINK_KOBJECT_UEVENT socket: {}",
                        std::io::Error::last_os_error()
                    );
                    return;
                }

                let tv = libc::timeval {
                    tv_sec: 2,
                    tv_usec: 0,
                };
                let _ = libc::setsockopt(
                    fd,
                    libc::SOL_SOCKET,
                    libc::SO_RCVTIMEO,
                    (&tv as *const libc::timeval).cast::<libc::c_void>(),
                    std::mem::size_of::<libc::timeval>() as libc::socklen_t,
                );

                let mut addr: libc::sockaddr_nl = std::mem::zeroed();
                addr.nl_family = libc::AF_NETLINK as libc::sa_family_t;
                addr.nl_pid = 0; // kernel assigns unique port id
                addr.nl_groups = 1; // kernel uevents multicast group

                if libc::bind(
                    fd,
                    (&addr as *const libc::sockaddr_nl).cast::<libc::sockaddr>(),
                    std::mem::size_of::<libc::sockaddr_nl>() as libc::socklen_t,
                ) < 0
                {
                    eprintln!(
                        "auroraops-hotplug: failed to bind NETLINK_KOBJECT_UEVENT socket: {}",
                        std::io::Error::last_os_error()
                    );
                    libc::close(fd);
                    return;
                }

                let mut buf = vec![0u8; 8192];
                loop {
                    if tx.is_closed() {
                        break;
                    }
                    let n = libc::recv(
                        fd,
                        buf.as_mut_ptr().cast::<libc::c_void>(),
                        buf.len(),
                        0,
                    );
                    if n <= 0 {
                        let err = std::io::Error::last_os_error();
                        if matches!(
                            err.kind(),
                            std::io::ErrorKind::WouldBlock
                                | std::io::ErrorKind::TimedOut
                                | std::io::ErrorKind::Interrupted
                        ) {
                            continue;
                        }
                        break;
                    }
                    if let Some(sig) = parse_uevent_message(&buf[..n as usize]) {
                        match tx.try_send(sig) {
                            Ok(()) => {}
                            Err(mpsc::error::TrySendError::Full(_)) => {}
                            Err(mpsc::error::TrySendError::Closed(_)) => break,
                        }
                    }
                }
                libc::close(fd);
            }
        });
}

#[cfg(not(target_os = "linux"))]
fn spawn_fallback_poll_watcher(tx: mpsc::Sender<HotplugSignal>) {
    let _ = std::thread::Builder::new()
        .name("auroraops-hotplug-poll".into())
        .spawn(move || {
            let mut last_fp = compute_peripheral_fingerprint();
            loop {
                for _ in 0..8 {
                    if tx.is_closed() {
                        return;
                    }
                    std::thread::sleep(std::time::Duration::from_secs(1));
                }
                let next_fp = compute_peripheral_fingerprint();
                if next_fp != last_fp {
                    last_fp = next_fp;
                    let sig = HotplugSignal {
                        action: "change".into(),
                        subsystem: "usb".into(),
                        devpath: String::new(),
                        devtype: "usb_device".into(),
                        devname: String::new(),
                        product: String::new(),
                        bus_path: String::new(),
                    };
                    if tx.try_send(sig).is_err() && tx.is_closed() {
                        return;
                    }
                }
            }
        });
}

#[cfg(not(target_os = "linux"))]
fn compute_peripheral_fingerprint() -> String {
    let snap = crate::inventory::collect(crate::inventory::CollectOptions {
        trigger: "hotplug_probe".into(),
        include_serials: true,
        ..Default::default()
    });
    let mut parts = Vec::new();
    if let Some(usbs) = snap.sections.usb_devices.as_ref().and_then(|s| s.value.as_ref()) {
        for u in usbs {
            parts.push(format!("u:{}:{}:{}:{}", u.usb_key, u.sub_category, u.capacity_bytes, u.serial_no));
        }
    }
    if let Some(printers) = snap.sections.printers.as_ref().and_then(|s| s.value.as_ref()) {
        for p in printers {
            parts.push(format!("p:{}:{}", p.printer_key, p.status));
        }
    }
    if let Some(optical) = snap.sections.optical_drives.as_ref().and_then(|s| s.value.as_ref()) {
        for o in optical {
            parts.push(format!("o:{}:{}", o.drive_key, o.model));
        }
    }
    if let Some(mons) = snap.sections.monitors.as_ref().and_then(|s| s.value.as_ref()) {
        for m in mons {
            parts.push(format!("m:{}:{}x{}", m.monitor_key, m.width_px, m.height_px));
        }
    }
    parts.join("|")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_linux_usb_add_uevent_and_extracts_bus_path() {
        let raw = b"add@/devices/pci0000:00/0000:00:14.0/usb2/2-1/2-1.3\0ACTION=add\0DEVPATH=/devices/pci0000:00/0000:00:14.0/usb2/2-1/2-1.3\0SUBSYSTEM=usb\0DEVTYPE=usb_device\0PRODUCT=781/5583/100\0DEVNAME=bus/usb/002/004\0";
        let sig = parse_uevent_message(raw).expect("should parse usb_device add");
        assert_eq!(sig.action, "add");
        assert_eq!(sig.subsystem, "usb");
        assert_eq!(sig.bus_path, "2-1.3");
        assert_eq!(sig.product, "781/5583/100");
    }

    #[test]
    fn filters_out_usb_interface_and_block_partition_noise() {
        let iface = b"ACTION=add\0SUBSYSTEM=usb\0DEVTYPE=usb_interface\0DEVPATH=/devices/usb2/2-1/2-1:1.0\0";
        assert!(parse_uevent_message(iface).is_none());

        let part = b"ACTION=add\0SUBSYSTEM=block\0DEVTYPE=partition\0DEVPATH=/devices/block/sdb/sdb1\0";
        assert!(parse_uevent_message(part).is_none());

        let disk = b"ACTION=add\0SUBSYSTEM=block\0DEVTYPE=disk\0DEVPATH=/devices/block/sdb\0DEVNAME=sdb\0";
        let parsed = parse_uevent_message(disk).expect("whole block disk should pass");
        assert_eq!(parsed.subsystem, "block");
        assert_eq!(parsed.devname, "sdb");
    }
}
