//go:build linux

package inventory

import (
	"bufio"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/google/uuid"
)

// Collect gathers a normalized hardware & OS inventory snapshot from the local
// Linux host using kernel sysfs, procfs, udev database files, and DMI/SMBIOS
// without spawning shell commands or elevating privileges.
func Collect(opts CollectOptions) Snapshot {
	snap := CollectLinuxFromRoot("/", opts)
	if snap.Sections.Memory.Value != nil && snap.Sections.Memory.Value.PhysicalQuality != QualityObserved {
		if cache, err := readPhysicalCache(privilegedDir, time.Now()); err == nil {
			applyPhysicalCache(&snap, cache)
		}
	}
	return snap
}

// CollectLinuxFromRoot allows deterministic fixture testing against synthetic
// Linux sysfs/procfs/udev/DMI directory trees without touching real host files.
func CollectLinuxFromRoot(root string, opts CollectOptions) Snapshot {
	now := time.Now().UTC().Format(time.RFC3339)
	snapID := strings.TrimSpace(opts.SnapshotID)
	if snapID == "" {
		snapID = uuid.NewString()
	}
	trigger := strings.TrimSpace(opts.Trigger)
	if trigger == "" {
		trigger = "manual"
	}

	sections := Sections{
		OS:     collectLinuxOS(root, now),
		CPU:    collectLinuxCPU(root, now),
		Memory: collectLinuxMemory(root, now, opts.IncludeSerials),
		Disks:  collectLinuxDisks(root, now, opts.IncludeSerials),
	}

	return Snapshot{
		SchemaVersion: SchemaVersion,
		SnapshotID:    snapID,
		CollectedAt:   now,
		Trigger:       trigger,
		Completeness:  computeCompleteness(sections),
		ClientCore:    opts.ClientCore,
		ClientGUI:     opts.ClientGUI,
		ClientVersion: opts.ClientVersion,
		Sections:      sections,
	}
}

func collectLinuxOS(root, now string) Section[OSInfo] {
	info := OSInfo{
		Platform:     "linux",
		Architecture: runtime.GOARCH,
		InContainer:  detectLinuxContainer(root),
	}

	sources := []string{}
	osRelRaw, err := readFileUnder(root, "etc/os-release")
	if err != nil {
		osRelRaw, err = readFileUnder(root, "usr/lib/os-release")
	}
	if err == nil && strings.TrimSpace(osRelRaw) != "" {
		name, id, ver := parseOSRelease(osRelRaw)
		info.OSName = name
		info.OSID = id
		info.Version = ver
		sources = append(sources, "linux:etc_os_release")
	}

	if rel, err := readFileUnder(root, "proc/sys/kernel/osrelease"); err == nil && strings.TrimSpace(rel) != "" {
		info.KernelVersion = strings.TrimSpace(rel)
		sources = append(sources, "linux:proc_osrelease")
	} else if root == "/" {
		if k, arch := readLinuxUname(); k != "" {
			info.KernelVersion = k
			if arch != "" {
				info.Architecture = arch
			}
			sources = append(sources, "linux:uname")
		}
	}
	if root == "/" && info.Architecture == runtime.GOARCH {
		if _, arch := readLinuxUname(); arch != "" {
			info.Architecture = arch
		}
	}

	if model, modelSrc := detectLinuxHostModel(root); model != "" {
		info.HostModel = model
		info.HostModelSource = modelSrc
	}

	if info.OSName == "" && info.KernelVersion == "" {
		return Section[OSInfo]{
			Quality:    QualityTransientError,
			Source:     "linux:etc_os_release",
			ObservedAt: now,
			Error:      "unable to read os-release or kernel version",
		}
	}
	if info.OSName == "" {
		info.OSName = "Linux"
	}
	return Section[OSInfo]{
		Quality:    QualityObserved,
		Source:     strings.Join(sources, "+"),
		ObservedAt: now,
		Value:      &info,
	}
}

func parseOSRelease(content string) (osName, osID, versionID string) {
	var pretty, name string
	scanner := bufio.NewScanner(strings.NewReader(content))
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		v = strings.Trim(strings.TrimSpace(v), `"'`)
		switch strings.TrimSpace(k) {
		case "PRETTY_NAME":
			pretty = v
		case "NAME":
			name = v
		case "VERSION_ID":
			versionID = v
		case "ID":
			osID = strings.ToLower(v)
		}
	}
	osName = pretty
	if osName == "" {
		osName = strings.TrimSpace(name + " " + versionID)
	}
	if osName == "" {
		osName = osID
	}
	return osName, osID, versionID
}

func detectLinuxHostModel(root string) (string, string) {
	prod, _ := readFileUnder(root, "sys/class/dmi/id/product_name")
	vendor, _ := readFileUnder(root, "sys/class/dmi/id/sys_vendor")
	prod = SanitizeFirmwareString(prod)
	vendor = SanitizeFirmwareString(vendor)
	if prod != "" {
		if vendor != "" && !strings.HasPrefix(strings.ToLower(prod), strings.ToLower(vendor)) {
			return vendor + " " + prod, "linux:sysfs_dmi"
		}
		return prod, "linux:sysfs_dmi"
	}
	// ARM / domestic boards (e.g., Phytium/Kylin) may expose board model via device-tree.
	if dtModel, err := readFileUnder(root, "proc/device-tree/model"); err == nil {
		if cleaned := SanitizeFirmwareString(dtModel); cleaned != "" {
			return cleaned, "linux:device_tree"
		}
	}
	return "", ""
}

func detectLinuxContainer(root string) bool {
	if _, err := os.Stat(filepath.Join(root, ".dockerenv")); err == nil {
		return true
	}
	if _, err := os.Stat(filepath.Join(root, "run/.containerenv")); err == nil {
		return true
	}
	if cg, err := readFileUnder(root, "proc/1/cgroup"); err == nil {
		lower := strings.ToLower(cg)
		if strings.Contains(lower, "docker") || strings.Contains(lower, "kubepods") ||
			strings.Contains(lower, "containerd") || strings.Contains(lower, "lxc") {
			return true
		}
	}
	return false
}

func collectLinuxCPU(root, now string) Section[CPUInfo] {
	info := CPUInfo{
		Architecture: runtime.GOARCH,
	}
	if root == "/" {
		if _, arch := readLinuxUname(); arch != "" {
			info.Architecture = arch
		}
	}

	sources := []string{}

	// 1. Sysfs CPU topology (sockets, physical cores, logical CPUs, max freq).
	cpuDir := filepath.Join(root, "sys/devices/system/cpu")
	if entries, err := os.ReadDir(cpuDir); err == nil {
		sockets := map[string]struct{}{}
		physCores := map[string]struct{}{}
		logical := 0
		var maxKHz uint64

		for _, e := range entries {
			name := e.Name()
			if !strings.HasPrefix(name, "cpu") {
				continue
			}
			if _, err := strconv.Atoi(name[3:]); err != nil {
				continue
			}
			logical++
			topoDir := filepath.Join(cpuDir, name, "topology")
			pkg, pkgErr := os.ReadFile(filepath.Join(topoDir, "physical_package_id"))
			core, coreErr := os.ReadFile(filepath.Join(topoDir, "core_id"))
			if pkgErr == nil {
				pkgID := strings.TrimSpace(string(pkg))
				if pkgID != "" {
					sockets[pkgID] = struct{}{}
				}
				if coreErr == nil {
					coreID := strings.TrimSpace(string(core))
					if coreID != "" {
						physCores[pkgID+":"+coreID] = struct{}{}
					}
				}
			}
			if freqBytes, err := os.ReadFile(filepath.Join(cpuDir, name, "cpufreq/cpuinfo_max_freq")); err == nil {
				if khz, err := strconv.ParseUint(strings.TrimSpace(string(freqBytes)), 10, 64); err == nil && khz > maxKHz {
					maxKHz = khz
				}
			}
		}
		if logical > 0 {
			info.LogicalCores = logical
			if len(sockets) > 0 {
				info.Sockets = len(sockets)
			} else {
				info.Sockets = 1
			}
			if len(physCores) > 0 {
				info.PhysicalCores = len(physCores)
			} else {
				info.PhysicalCores = logical
			}
			if maxKHz > 0 {
				info.MaxFreqMHz = maxKHz / 1000
			}
			sources = append(sources, "linux:sysfs_cpu_topology")
		}
	}

	// 2. /proc/cpuinfo for model name, vendor, and ARM/x86 fallback core counts.
	if raw, err := readFileUnder(root, "proc/cpuinfo"); err == nil && strings.TrimSpace(raw) != "" {
		procLogical := 0
		scanner := bufio.NewScanner(strings.NewReader(raw))
		for scanner.Scan() {
			line := scanner.Text()
			k, v, ok := strings.Cut(line, ":")
			if !ok {
				continue
			}
			key := strings.ToLower(strings.TrimSpace(k))
			val := strings.TrimSpace(v)
			switch key {
			case "processor":
				procLogical++
			case "model name", "cpu model", "hardware":
				if info.ModelName == "" && val != "" {
					info.ModelName = val
				}
			case "vendor_id", "cpu implementer":
				if info.Vendor == "" && val != "" {
					info.Vendor = normalizeCPUVendor(val)
				}
			case "cpu mhz":
				if info.MaxFreqMHz == 0 {
					if f, err := strconv.ParseFloat(val, 64); err == nil && f > 0 {
						info.MaxFreqMHz = uint64(f)
					}
				}
			}
		}
		if info.LogicalCores == 0 && procLogical > 0 {
			info.LogicalCores = procLogical
			info.PhysicalCores = procLogical
			info.Sockets = 1
		}
		sources = append(sources, "linux:proc_cpuinfo")
	}

	// Optional ARM / SMBIOS Type 4 processor fallback when /proc/cpuinfo has no model name.
	if info.ModelName == "" {
		if rawDMI, err := readFileBytesUnder(root, "sys/firmware/dmi/tables/DMI"); err == nil {
			sm := ParseSMBIOSTable(rawDMI, "linux:smbios_dmi_table", false)
			if sm.CPUModel != "" {
				info.ModelName = sm.CPUModel
				sources = append(sources, "linux:smbios_dmi_table")
			}
			if info.Vendor == "" && sm.CPUVendor != "" {
				info.Vendor = sm.CPUVendor
			}
			if info.MaxFreqMHz == 0 && sm.CPUMaxMHz > 0 {
				info.MaxFreqMHz = sm.CPUMaxMHz
			}
		}
	}

	if info.LogicalCores == 0 && info.ModelName == "" {
		return Section[CPUInfo]{
			Quality:    QualityTransientError,
			Source:     "linux:sysfs_cpu_topology+proc_cpuinfo",
			ObservedAt: now,
			Error:      "unable to read CPU topology or /proc/cpuinfo",
		}
	}
	if info.Sockets == 0 {
		info.Sockets = 1
	}
	return Section[CPUInfo]{
		Quality:    QualityObserved,
		Source:     strings.Join(sources, "+"),
		ObservedAt: now,
		Value:      &info,
	}
}

func normalizeCPUVendor(v string) string {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "0x70":
		return "Phytium"
	case "0x48":
		return "HiSilicon"
	case "0x41":
		return "ARM"
	default:
		return strings.TrimSpace(v)
	}
}

func collectLinuxMemory(root, now string, includeSerials bool) Section[MemoryInfo] {
	memInfo := MemoryInfo{
		OSVisibleQuality: QualityTransientError,
		PhysicalQuality:  QualityUnsupported,
		Modules:          []MemoryModule{},
	}
	sources := []string{}

	// 1. OS-visible kernel memory strictly from /proc/meminfo (never impersonates physical DIMMs).
	if raw, err := readFileUnder(root, "proc/meminfo"); err == nil {
		if total, ok := parseMemTotalBytes(raw); ok && total > 0 {
			memInfo.OSVisibleBytes = &total
			memInfo.OSVisibleSource = "linux:proc_meminfo"
			memInfo.OSVisibleQuality = QualityObserved
			sources = append(sources, "linux:proc_meminfo")
		} else {
			memInfo.OSVisibleError = "MemTotal missing in /proc/meminfo"
		}
	} else {
		memInfo.OSVisibleQuality = classifyReadError(err)
		memInfo.OSVisibleError = err.Error()
	}

	// 2. Physical DIMM modules strictly from kernel SMBIOS table when readable (no shell / no sudo).
	rawDMI, dmiErr := readFileBytesUnder(root, "sys/firmware/dmi/tables/DMI")
	if dmiErr == nil && len(rawDMI) > 0 {
		sm := ParseSMBIOSTable(rawDMI, "linux:smbios_dmi_table", includeSerials)
		if len(sm.Modules) > 0 {
			var installed uint64
			for _, m := range sm.Modules {
				installed += m.CapacityBytes
			}
			memInfo.PhysicalInstalledBytes = &installed
			memInfo.PhysicalSource = "linux:smbios_dmi_table"
			memInfo.PhysicalQuality = QualityObserved
			memInfo.Modules = sm.Modules
			sources = append(sources, "linux:smbios_dmi_table")
		} else {
			memInfo.PhysicalQuality = QualityUnsupported
			memInfo.PhysicalError = "SMBIOS table contains no populated Type 17 memory devices"
		}
	} else if dmiErr != nil {
		memInfo.PhysicalQuality = classifyReadError(dmiErr)
		memInfo.PhysicalError = dmiErr.Error()
	}

	secQuality := QualityTransientError
	if memInfo.OSVisibleQuality == QualityObserved || memInfo.PhysicalQuality == QualityObserved {
		secQuality = QualityObserved
	} else if memInfo.OSVisibleQuality == QualityPermissionDenied {
		secQuality = QualityPermissionDenied
	}

	src := strings.Join(sources, "+")
	if src == "" {
		src = "linux:proc_meminfo"
	}
	return Section[MemoryInfo]{
		Quality:    secQuality,
		Source:     src,
		ObservedAt: now,
		Value:      &memInfo,
	}
}

func parseMemTotalBytes(content string) (uint64, bool) {
	scanner := bufio.NewScanner(strings.NewReader(content))
	for scanner.Scan() {
		key, rest, ok := strings.Cut(scanner.Text(), ":")
		if !ok || strings.TrimSpace(key) != "MemTotal" {
			continue
		}
		fields := strings.Fields(rest)
		if len(fields) == 0 {
			return 0, false
		}
		v, err := strconv.ParseUint(fields[0], 10, 64)
		if err != nil {
			return 0, false
		}
		if len(fields) >= 2 && strings.EqualFold(fields[1], "kB") {
			v *= 1024
		}
		return v, true
	}
	return 0, false
}

func collectLinuxDisks(root, now string, includeSerials bool) Section[[]DiskInfo] {
	blockDir := filepath.Join(root, "sys/block")
	entries, err := os.ReadDir(blockDir)
	if err != nil {
		return Section[[]DiskInfo]{
			Quality:    classifyReadError(err),
			Source:     "linux:sysfs_block",
			ObservedAt: now,
			Error:      err.Error(),
		}
	}

	usedUdev := false
	disks := make([]DiskInfo, 0, len(entries))
	for _, entry := range entries {
		dev := entry.Name()
		if isIgnoredBlockDevice(dev) {
			continue
		}
		devPath := filepath.Join(blockDir, dev)
		// Double-check this is a whole disk, NEVER a partition.
		if _, err := os.Stat(filepath.Join(devPath, "partition")); err == nil {
			continue
		}

		sectorsRaw, err := os.ReadFile(filepath.Join(devPath, "size"))
		if err != nil {
			continue
		}
		sectors, err := strconv.ParseUint(strings.TrimSpace(string(sectorsRaw)), 10, 64)
		if err != nil || sectors == 0 {
			continue
		}
		capacityBytes := sectors * 512

		udevProps := readUdevBlockProps(root, devPath)
		if len(udevProps) > 0 {
			usedUdev = true
		}

		model := SanitizeFirmwareString(firstNonEmpty(
			udevProps["ID_MODEL"],
			readTrimmedFile(filepath.Join(devPath, "device/model")),
		))
		vendor := SanitizeFirmwareString(firstNonEmpty(
			udevProps["ID_VENDOR"],
			readTrimmedFile(filepath.Join(devPath, "device/vendor")),
		))
		wwn := SanitizeFirmwareString(firstNonEmpty(
			udevProps["ID_WWN"],
			readTrimmedFile(filepath.Join(devPath, "device/wwid")),
		))
		rawSerial := SanitizeFirmwareString(firstNonEmpty(
			udevProps["ID_SERIAL_SHORT"],
			readTrimmedFile(filepath.Join(devPath, "device/serial")),
		))
		bus := detectLinuxDiskBus(dev, devPath, udevProps["ID_BUS"])
		media := detectLinuxMediaType(dev, devPath, bus, udevProps)
		isVirtual := detectVirtualDisk(dev, bus, vendor, model)

		diskKey := buildDiskKey(dev, bus, model, wwn, rawSerial)
		serialOut := ""
		if includeSerials {
			serialOut = rawSerial
		}

		src := "linux:sysfs_block"
		if len(udevProps) > 0 {
			src = "linux:sysfs_block+udev_db"
		}
		disks = append(disks, DiskInfo{
			DiskKey:       diskKey,
			DeviceName:    dev,
			Model:         model,
			Vendor:        vendor,
			BusType:       bus,
			MediaType:     media,
			CapacityBytes: capacityBytes,
			SerialNo:      serialOut,
			WWN:           wwn,
			IsVirtual:     isVirtual,
			Source:        src,
			Quality:       QualityObserved,
		})
	}

	sort.Slice(disks, func(i, j int) bool {
		if disks[i].DiskKey != disks[j].DiskKey {
			return disks[i].DiskKey < disks[j].DiskKey
		}
		return disks[i].DeviceName < disks[j].DeviceName
	})

	secSrc := "linux:sysfs_block"
	if usedUdev {
		secSrc = "linux:sysfs_block+udev_db"
	}
	return Section[[]DiskInfo]{
		Quality:    QualityObserved,
		Source:     secSrc,
		ObservedAt: now,
		Value:      &disks,
	}
}

func isIgnoredBlockDevice(name string) bool {
	prefixes := []string{"loop", "ram", "zram", "dm-", "md", "sr", "fd", "nbd", "mtd", "bcache"}
	for _, p := range prefixes {
		if strings.HasPrefix(name, p) {
			return true
		}
	}
	// Never treat partition-like names as whole disks.
	if strings.Contains(name, "boot") && strings.HasPrefix(name, "mmcblk") {
		return true
	}
	return false
}

func readUdevBlockProps(root, devPath string) map[string]string {
	devNum := readTrimmedFile(filepath.Join(devPath, "dev"))
	if devNum == "" || !strings.Contains(devNum, ":") {
		return nil
	}
	raw, err := readFileUnder(root, filepath.Join("run/udev/data", "b"+devNum))
	if err != nil {
		return nil
	}
	props := map[string]string{}
	scanner := bufio.NewScanner(strings.NewReader(raw))
	for scanner.Scan() {
		line := scanner.Text()
		if !strings.HasPrefix(line, "E:") {
			continue
		}
		k, v, ok := strings.Cut(line[2:], "=")
		if ok {
			props[strings.TrimSpace(k)] = strings.TrimSpace(v)
		}
	}
	return props
}

func detectLinuxDiskBus(dev, devPath, udevBus string) string {
	switch strings.ToLower(strings.TrimSpace(udevBus)) {
	case "nvme":
		return "NVMe"
	case "ata", "sata":
		return "SATA"
	case "usb":
		return "USB"
	case "scsi":
		return "SCSI"
	case "mmc":
		return "MMC"
	}
	if strings.HasPrefix(dev, "nvme") {
		return "NVMe"
	}
	if strings.HasPrefix(dev, "vd") {
		return "VirtIO"
	}
	if strings.HasPrefix(dev, "mmcblk") {
		return "MMC"
	}
	if target, err := os.Readlink(devPath); err == nil {
		lower := strings.ToLower(target)
		switch {
		case strings.Contains(lower, "nvme"):
			return "NVMe"
		case strings.Contains(lower, "virtio"):
			return "VirtIO"
		case strings.Contains(lower, "usb"):
			return "USB"
		case strings.Contains(lower, "ata"):
			return "SATA"
		case strings.Contains(lower, "mmc"):
			return "MMC"
		}
	}
	return "SCSI"
}

func detectLinuxMediaType(dev, devPath, bus string, udevProps map[string]string) string {
	if bus == "NVMe" {
		return "NVMe"
	}
	if udevProps["ID_SSD"] == "1" {
		return "SSD"
	}
	rot := readTrimmedFile(filepath.Join(devPath, "queue/rotational"))
	if rot == "0" {
		return "SSD"
	}
	if rot == "1" {
		return "HDD"
	}
	return "Unknown"
}

func detectVirtualDisk(dev, bus, vendor, model string) bool {
	if bus == "VirtIO" || strings.HasPrefix(dev, "vd") || strings.HasPrefix(dev, "xvd") {
		return true
	}
	combined := strings.ToLower(vendor + " " + model)
	for _, marker := range []string{"qemu", "virtio", "vmware", "vbox", "virtual disk", "msft virtual", "xen"} {
		if strings.Contains(combined, marker) {
			return true
		}
	}
	return false
}

func buildDiskKey(dev, bus, model, wwn, serial string) string {
	if wwn != "" {
		return "wwn:" + strings.ToLower(strings.ReplaceAll(wwn, " ", "_"))
	}
	if serial != "" {
		return fmt.Sprintf("serial:%s:%s", strings.ToLower(bus), strings.ToLower(strings.ReplaceAll(serial, " ", "_")))
	}
	if model != "" {
		return fmt.Sprintf("sysfs:%s:%s", dev, strings.ToLower(strings.ReplaceAll(model, " ", "_")))
	}
	return "sysfs:" + dev
}

func readLinuxUname() (release, machine string) {
	var u syscall.Utsname
	if err := syscall.Uname(&u); err != nil {
		return "", ""
	}
	return int8SliceToString(u.Release[:]), int8SliceToString(u.Machine[:])
}

func int8SliceToString(in []int8) string {
	b := make([]byte, 0, len(in))
	for _, c := range in {
		if c == 0 {
			break
		}
		b = append(b, byte(c))
	}
	return strings.TrimSpace(string(b))
}

func classifyReadError(err error) string {
	if errors.Is(err, os.ErrPermission) || errors.Is(err, syscall.EACCES) || errors.Is(err, syscall.EPERM) {
		return QualityPermissionDenied
	}
	if errors.Is(err, os.ErrNotExist) || errors.Is(err, syscall.ENOENT) {
		return QualityUnsupported
	}
	return QualityTransientError
}

func readFileUnder(root, rel string) (string, error) {
	b, err := os.ReadFile(filepath.Join(root, rel))
	if err != nil {
		return "", err
	}
	return string(b), nil
}

func readFileBytesUnder(root, rel string) ([]byte, error) {
	return os.ReadFile(filepath.Join(root, rel))
}

func readTrimmedFile(path string) string {
	b, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}
