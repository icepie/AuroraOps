//go:build linux

package inventory

import (
	"encoding/binary"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func buildSyntheticSMBIOSExtendedAndCPU() []byte {
	var out []byte

	// Type 1: System Information (placeholder vendor/product should be sanitized)
	t1 := make([]byte, 0x08)
	t1[0] = 1
	t1[1] = byte(len(t1))
	t1[4] = 1
	t1[5] = 2
	out = append(out, t1...)
	out = append(out, []byte("System Manufacturer\x00To Be Filled By O.E.M.\x00\x00")...)

	// Type 4: Processor Information (fallback when /proc/cpuinfo omits model name)
	t4 := make([]byte, 0x1A)
	t4[0] = 4
	t4[1] = byte(len(t4))
	t4[0x07] = 1 // vendor
	t4[0x10] = 2 // version / model
	binary.LittleEndian.PutUint16(t4[0x14:0x16], 3400)
	out = append(out, t4...)
	out = append(out, []byte("Hygon\x00Hygon C86 7285 32-core Processor\x00\x00")...)

	// Type 17 #1: Extended size 64 GiB (65536 MiB) DDR5 @ 4800 MT/s
	t17Ext := make([]byte, 0x22)
	t17Ext[0] = 17
	t17Ext[1] = byte(len(t17Ext))
	binary.LittleEndian.PutUint16(t17Ext[0x0C:0x0E], 0x7FFF)
	t17Ext[0x10] = 1 // Device Locator
	t17Ext[0x11] = 2 // Bank Locator
	t17Ext[0x12] = 0x22 // DDR5
	binary.LittleEndian.PutUint16(t17Ext[0x15:0x17], 4800)
	t17Ext[0x17] = 3 // Manufacturer
	t17Ext[0x18] = 4 // Serial
	t17Ext[0x1A] = 5 // Part Number
	binary.LittleEndian.PutUint32(t17Ext[0x1C:0x20], 65536) // 64 GiB in MiB
	binary.LittleEndian.PutUint16(t17Ext[0x20:0x22], 4800)
	out = append(out, t17Ext...)
	out = append(out, []byte("DIMM_B1\x00NODE 0\x00SK Hynix\x00SN-DDR5-64G-01\x00HMCG94MEBRA\x00\x00")...)

	// Type 17 #2: Standard 16 GiB (16384 MiB) DDR5 @ 4800 MT/s
	t17Std := make([]byte, 0x22)
	t17Std[0] = 17
	t17Std[1] = byte(len(t17Std))
	binary.LittleEndian.PutUint16(t17Std[0x0C:0x0E], 16384)
	t17Std[0x10] = 1
	t17Std[0x11] = 2
	t17Std[0x12] = 0x22 // DDR5
	binary.LittleEndian.PutUint16(t17Std[0x15:0x17], 4800)
	t17Std[0x17] = 3
	t17Std[0x18] = 4
	t17Std[0x1A] = 5
	binary.LittleEndian.PutUint16(t17Std[0x20:0x22], 4800)
	out = append(out, t17Std...)
	out = append(out, []byte("DIMM_B2\x00NODE 1\x00Micron\x00SN-DDR5-16G-02\x00MTC8C1084S1\x00\x00")...)

	// Type 17 #3: Unknown size (0xFFFF) MUST be ignored
	t17Unknown := make([]byte, 0x1B)
	t17Unknown[0] = 17
	t17Unknown[1] = byte(len(t17Unknown))
	binary.LittleEndian.PutUint16(t17Unknown[0x0C:0x0E], 0xFFFF)
	out = append(out, t17Unknown...)
	out = append(out, 0, 0)

	// Type 127: End of table
	out = append(out, 127, 4, 0, 0, 0, 0)
	return out
}

func TestCollectLinuxMultiSocketExtendedSMBIOSAndSerialOptIn(t *testing.T) {
	root := t.TempDir()

	writeFixtureFile(t, root, "etc/os-release", []byte(`
NAME="UnionTech OS Server"
VERSION_ID="20"
ID="uos"
PRETTY_NAME="UnionTech OS Server 20 (1060e)"
`))
	writeFixtureFile(t, root, "proc/sys/kernel/osrelease", []byte("5.10.0-74.uel20.x86_64\n"))
	writeFixtureFile(t, root, "sys/class/dmi/id/sys_vendor", []byte("Hygon\n"))
	writeFixtureFile(t, root, "sys/class/dmi/id/product_name", []byte("W5280 Workstation\n"))

	// 2 sockets x 2 physical cores x 2 threads = 8 logical CPUs, 4 physical cores, 2 sockets
	cpus := []struct {
		id   string
		pkg  string
		core string
	}{
		{"0", "0", "0"}, {"1", "0", "0"},
		{"2", "0", "1"}, {"3", "0", "1"},
		{"4", "1", "0"}, {"5", "1", "0"},
		{"6", "1", "1"}, {"7", "1", "1"},
	}
	for _, c := range cpus {
		writeFixtureFile(t, root, "sys/devices/system/cpu/cpu"+c.id+"/topology/physical_package_id", []byte(c.pkg+"\n"))
		writeFixtureFile(t, root, "sys/devices/system/cpu/cpu"+c.id+"/topology/core_id", []byte(c.core+"\n"))
		writeFixtureFile(t, root, "sys/devices/system/cpu/cpu"+c.id+"/cpufreq/cpuinfo_max_freq", []byte("3400000\n"))
	}
	// Omit model name in /proc/cpuinfo to exercise SMBIOS Type 4 fallback.
	writeFixtureFile(t, root, "proc/cpuinfo", []byte("processor\t: 0\nprocessor\t: 1\n"))

	// OS-visible 78.5 GiB vs Physical installed 80 GiB (64 GiB + 16 GiB)
	writeFixtureFile(t, root, "proc/meminfo", []byte("MemTotal:       82313216 kB\n"))
	writeFixtureFile(t, root, "sys/firmware/dmi/tables/DMI", buildSyntheticSMBIOSExtendedAndCPU())

	// Disk 1: SATA SSD with udev serial
	writeFixtureFile(t, root, "sys/block/sda/size", []byte("1953525168\n"))
	writeFixtureFile(t, root, "sys/block/sda/dev", []byte("8:0\n"))
	writeFixtureFile(t, root, "sys/block/sda/queue/rotational", []byte("0\n"))
	writeFixtureFile(t, root, "sys/block/sda/device/model", []byte("Samsung SSD 870 EVO 1TB\n"))
	writeFixtureFile(t, root, "run/udev/data/b8:0", []byte("E:ID_BUS=ata\nE:ID_SSD=1\nE:ID_SERIAL_SHORT=SN-SATA-EVO-01\n"))

	// Disk 2: SATA HDD without udev
	writeFixtureFile(t, root, "sys/block/sdb/size", []byte("7814037168\n"))
	writeFixtureFile(t, root, "sys/block/sdb/queue/rotational", []byte("1\n"))
	writeFixtureFile(t, root, "sys/block/sdb/device/vendor", []byte("ATA\n"))
	writeFixtureFile(t, root, "sys/block/sdb/device/model", []byte("WDC WD40EFAX\n"))

	// Disk 3: Virtual disk via VMware marker
	writeFixtureFile(t, root, "sys/block/sdc/size", []byte("209715200\n"))
	writeFixtureFile(t, root, "sys/block/sdc/queue/rotational", []byte("0\n"))
	writeFixtureFile(t, root, "sys/block/sdc/device/vendor", []byte("VMware\n"))
	writeFixtureFile(t, root, "sys/block/sdc/device/model", []byte("Virtual disk\n"))

	// Ignored pseudo-devices, partitions, boot partitions, and zero-size devices
	writeFixtureFile(t, root, "sys/block/zram0/size", []byte("16777216\n"))
	writeFixtureFile(t, root, "sys/block/sr0/size", []byte("2048\n"))
	writeFixtureFile(t, root, "sys/block/mmcblk0boot0/size", []byte("8192\n"))
	writeFixtureFile(t, root, "sys/block/nvme0n1p1/size", []byte("204800\n"))
	writeFixtureFile(t, root, "sys/block/nvme0n1p1/partition", []byte("1\n"))
	writeFixtureFile(t, root, "sys/block/sdd/size", []byte("0\n"))

	// Pass 1: IncludeSerials = false (default)
	snapNoSerial := CollectLinuxFromRoot(root, CollectOptions{
		SnapshotID:     "snap-uos-noserial",
		Trigger:        "scheduled",
		ClientCore:     "go",
		ClientGUI:      "mygo",
		ClientVersion:  "0.1.0-qa",
		IncludeSerials: false,
	})
	if snapNoSerial.Completeness != CompletenessComplete {
		t.Fatalf("expected completeness=complete, got %s", snapNoSerial.Completeness)
	}
	if snapNoSerial.Sections.OS.Value.HostModel != "Hygon W5280 Workstation" ||
		snapNoSerial.Sections.OS.Value.HostModelSource != "linux:sysfs_dmi" {
		t.Fatalf("unexpected host model: %+v", snapNoSerial.Sections.OS.Value)
	}

	cpu := snapNoSerial.Sections.CPU.Value
	if cpu == nil || cpu.Sockets != 2 || cpu.PhysicalCores != 4 || cpu.LogicalCores != 8 || cpu.MaxFreqMHz != 3400 {
		t.Fatalf("unexpected multi-socket CPU topology: %+v", cpu)
	}
	if cpu.ModelName != "Hygon C86 7285 32-core Processor" || cpu.Vendor != "Hygon" {
		t.Fatalf("expected SMBIOS Type 4 CPU fallback, got model=%q vendor=%q", cpu.ModelName, cpu.Vendor)
	}

	mem := snapNoSerial.Sections.Memory.Value
	wantPhys := uint64(80) * 1024 * 1024 * 1024
	if mem == nil || mem.PhysicalInstalledBytes == nil || *mem.PhysicalInstalledBytes != wantPhys {
		t.Fatalf("expected 80 GiB extended SMBIOS physical memory, got %+v", mem)
	}
	if len(mem.Modules) != 2 || mem.Modules[0].MemoryType != "DDR5" || mem.Modules[0].SpeedMTs != 4800 {
		t.Fatalf("unexpected DDR5 modules: %+v", mem.Modules)
	}
	if mem.Modules[0].SlotKey != "NODE 0/DIMM_B1" || mem.Modules[0].SerialNo != "" || mem.Modules[1].SerialNo != "" {
		t.Fatalf("expected bank/device slotKey and redacted serials, got %+v", mem.Modules)
	}

	disks := *snapNoSerial.Sections.Disks.Value
	if len(disks) != 3 {
		t.Fatalf("expected exactly 3 whole disks (sda, sdb, sdc), got %d: %+v", len(disks), disks)
	}
	byDev := map[string]DiskInfo{}
	for _, d := range disks {
		byDev[d.DeviceName] = d
	}
	if byDev["sda"].DiskKey != "serial:sata:sn-sata-evo-01" || byDev["sda"].MediaType != "SSD" || byDev["sda"].SerialNo != "" || byDev["sda"].IsVirtual {
		t.Fatalf("unexpected sda: %+v", byDev["sda"])
	}
	if byDev["sdb"].DiskKey != "sysfs:sdb:wdc_wd40efax" || byDev["sdb"].MediaType != "HDD" || byDev["sdb"].IsVirtual {
		t.Fatalf("unexpected sdb: %+v", byDev["sdb"])
	}
	if !byDev["sdc"].IsVirtual {
		t.Fatalf("expected VMware virtual disk flagged isVirtual=true: %+v", byDev["sdc"])
	}

	// Pass 2: IncludeSerials = true
	snapWithSerial := CollectLinuxFromRoot(root, CollectOptions{
		SnapshotID:     "snap-uos-serial",
		Trigger:        "manual",
		ClientCore:     "go",
		ClientGUI:      "mygo",
		ClientVersion:  "0.1.0-qa",
		IncludeSerials: true,
	})
	if snapWithSerial.Sections.Memory.Value.Modules[0].SerialNo != "SN-DDR5-64G-01" {
		t.Fatalf("expected DIMM serial populated when IncludeSerials=true, got %+v", snapWithSerial.Sections.Memory.Value.Modules[0])
	}
	var sdaWithSerial DiskInfo
	for _, d := range *snapWithSerial.Sections.Disks.Value {
		if d.DeviceName == "sda" {
			sdaWithSerial = d
		}
	}
	if sdaWithSerial.SerialNo != "SN-SATA-EVO-01" {
		t.Fatalf("expected disk serial populated when IncludeSerials=true, got %+v", sdaWithSerial)
	}

	// Verify JSON wire format contains expected camelCase fields and no real-time telemetry fields.
	rawJSON, err := json.Marshal(snapNoSerial)
	if err != nil {
		t.Fatalf("marshal snapshot: %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(rawJSON, &decoded); err != nil {
		t.Fatalf("unmarshal snapshot: %v", err)
	}
	for _, forbidden := range []string{"cpuPercent", "memoryPercent", "cpuUsage", "memUsage"} {
		if _, exists := decoded[forbidden]; exists {
			t.Fatalf("inventory snapshot must not contain real-time telemetry field %q", forbidden)
		}
	}
}

func TestCollectLinuxAllSectionsMissingReturnsFailed(t *testing.T) {
	emptyRoot := t.TempDir()
	snap := CollectLinuxFromRoot(emptyRoot, CollectOptions{
		SnapshotID: "snap-empty-root",
		ClientCore: "go",
		ClientGUI:  "mygo",
	})
	if snap.Completeness != CompletenessFailed {
		t.Fatalf("expected completeness=failed when all sources missing, got %s (sections=%+v)", snap.Completeness, snap.Sections)
	}
	if snap.Sections.OS.Quality == QualityObserved ||
		snap.Sections.CPU.Quality == QualityObserved ||
		snap.Sections.Memory.Quality == QualityObserved ||
		snap.Sections.Disks.Quality == QualityObserved {
		t.Fatalf("expected no observed sections on empty root: %+v", snap.Sections)
	}
	if snap.Sections.Disks.Quality != QualityUnsupported {
		t.Fatalf("expected missing /sys/block classified as unsupported, got %s", snap.Sections.Disks.Quality)
	}
}

func TestParseSMBIOSTruncatedAndCorruptInputsSafe(t *testing.T) {
	cases := [][]byte{
		nil,
		{},
		{17, 2},
		{17, 0x22, 0x01, 0x02},
		{1, 6, 0, 0, 1, 2, 'A', 'B'}, // unterminated string
		{17, 0x22, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x00, 0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0},
	}
	for i, raw := range cases {
		info := ParseSMBIOSTable(raw, "test:smbios", true)
		if len(info.Modules) != 0 {
			t.Fatalf("case %d: expected 0 modules from corrupt/empty table, got %+v", i, info.Modules)
		}
	}
	for _, placeholder := range []string{"To Be Filled By O.E.M.", "Default string", "00000000", "FFFFFFFF", "Not Specified", "   \x00 "} {
		if got := SanitizeFirmwareString(placeholder); got != "" {
			t.Fatalf("expected placeholder %q sanitized to empty, got %q", placeholder, got)
		}
	}
}

func TestCollectLinuxPermissionDeniedBlockDir(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("skipping permission_denied check when running as root")
	}
	root := t.TempDir()
	writeFixtureFile(t, root, "etc/os-release", []byte("PRETTY_NAME=\"Test Linux\"\nID=test\n"))
	writeFixtureFile(t, root, "proc/cpuinfo", []byte("processor\t: 0\nmodel name\t: Test CPU\n"))
	writeFixtureFile(t, root, "proc/meminfo", []byte("MemTotal:        8388608 kB\n"))
	blockDir := filepath.Join(root, "sys/block")
	if err := os.MkdirAll(blockDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(blockDir, 0o000); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(blockDir, 0o755)

	snap := CollectLinuxFromRoot(root, CollectOptions{SnapshotID: "snap-block-denied"})
	if snap.Sections.Disks.Quality != QualityPermissionDenied {
		t.Fatalf("expected disks quality=permission_denied, got %s", snap.Sections.Disks.Quality)
	}
	if snap.Sections.Disks.Value != nil {
		t.Fatalf("expected nil disk value on permission denied, got %+v", snap.Sections.Disks.Value)
	}
	if snap.Completeness != CompletenessPartial {
		t.Fatalf("expected partial completeness when disks denied, got %s", snap.Completeness)
	}
}
