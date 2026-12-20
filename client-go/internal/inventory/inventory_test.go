//go:build linux

package inventory

import (
	"encoding/binary"
	"os"
	"path/filepath"
	"testing"
)

func buildSyntheticSMBIOSTable(dimmMiBs []uint16) []byte {
	var out []byte
	// Type 1: System Information (placeholder strings to verify sanitization)
	t1 := make([]byte, 0x08)
	t1[0] = 1
	t1[1] = byte(len(t1))
	t1[4] = 1 // vendor string 1
	t1[5] = 2 // product string 2
	out = append(out, t1...)
	out = append(out, []byte("To Be Filled By O.E.M.\x00Default string\x00\x00")...)

	// Type 17: Memory Device entries
	for i, mib := range dimmMiBs {
		rec := make([]byte, 0x22)
		rec[0] = 17
		rec[1] = byte(len(rec))
		binary.LittleEndian.PutUint16(rec[0x0C:0x0E], mib)
		rec[0x10] = 1 // Device Locator
		rec[0x11] = 2 // Bank Locator
		rec[0x12] = 0x1A // DDR4
		binary.LittleEndian.PutUint16(rec[0x15:0x17], 3200)
		rec[0x17] = 3 // Manufacturer
		rec[0x18] = 4 // Serial
		rec[0x1A] = 5 // Part Number
		binary.LittleEndian.PutUint16(rec[0x20:0x22], 3200)
		out = append(out, rec...)
		loc := "DIMM_A" + string(rune('1'+i))
		strs := loc + "\x00BANK 0\x00Samsung\x00SN-SYNTH-0" + string(rune('1'+i)) + "\x00M471A1K43DB1\x00\x00"
		out = append(out, []byte(strs)...)
	}

	// Empty DIMM slot (size = 0) MUST be ignored.
	empty := make([]byte, 0x1B)
	empty[0] = 17
	empty[1] = byte(len(empty))
	out = append(out, empty...)
	out = append(out, 0, 0)

	// End of table (Type 127)
	out = append(out, 127, 4, 0, 0, 0, 0)
	return out
}

func writeFixtureFile(t *testing.T, root, rel string, data []byte) {
	t.Helper()
	p := filepath.Join(root, rel)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, data, 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestCollectLinuxFixtureSeparatesPhysicalAndOSMemoryAndExcludesPartitions(t *testing.T) {
	root := t.TempDir()

	// Sanitized Kylin V10 SP1 ARM64 fixture
	writeFixtureFile(t, root, "etc/os-release", []byte(`
NAME="Kylin Linux Advanced Server"
VERSION="V10 (Lance)"
ID="kylin"
VERSION_ID="V10"
PRETTY_NAME="Kylin Linux Advanced Server V10 (Lance)"
`))
	writeFixtureFile(t, root, "proc/sys/kernel/osrelease", []byte("4.19.90-24.4.v2101.ky10.aarch64\n"))
	writeFixtureFile(t, root, "sys/class/dmi/id/product_name", []byte("To Be Filled By O.E.M.\n"))
	writeFixtureFile(t, root, "proc/device-tree/model", []byte("GreatWall Phytium FT-2000/4 Workstation\x00"))

	// 4 physical cores across 1 socket
	for _, id := range []string{"0", "1", "2", "3"} {
		writeFixtureFile(t, root, "sys/devices/system/cpu/cpu"+id+"/topology/physical_package_id", []byte("0\n"))
		writeFixtureFile(t, root, "sys/devices/system/cpu/cpu"+id+"/topology/core_id", []byte(id+"\n"))
		writeFixtureFile(t, root, "sys/devices/system/cpu/cpu"+id+"/cpufreq/cpuinfo_max_freq", []byte("2600000\n"))
	}
	writeFixtureFile(t, root, "proc/cpuinfo", []byte(`
processor	: 0
CPU implementer	: 0x70
Hardware	: Phytium,FT-2000/4
`))

	// OS-visible memory (15.7 GiB) vs Physical SMBIOS DIMMs (2 x 8 GiB = 16 GiB)
	writeFixtureFile(t, root, "proc/meminfo", []byte("MemTotal:       16464032 kB\nMemAvailable:   12000000 kB\n"))
	writeFixtureFile(t, root, "sys/firmware/dmi/tables/DMI", buildSyntheticSMBIOSTable([]uint16{8192, 8192}))

	// Physical NVMe disk (with udev enrichment)
	writeFixtureFile(t, root, "sys/block/nvme0n1/size", []byte("1000215216\n")) // ~512 GB
	writeFixtureFile(t, root, "sys/block/nvme0n1/dev", []byte("259:0\n"))
	writeFixtureFile(t, root, "sys/block/nvme0n1/queue/rotational", []byte("0\n"))
	writeFixtureFile(t, root, "sys/block/nvme0n1/device/model", []byte("YMTC PC300-512GB-B\n"))
	writeFixtureFile(t, root, "run/udev/data/b259:0", []byte("E:ID_BUS=nvme\nE:ID_WWN=eui.0025385a01234567\nE:ID_SERIAL_SHORT=SYNTHNVME01\n"))

	// Virtual disk (explicitly flagged isVirtual=true)
	writeFixtureFile(t, root, "sys/block/vda/size", []byte("104857600\n")) // 50 GiB
	writeFixtureFile(t, root, "sys/block/vda/queue/rotational", []byte("0\n"))
	writeFixtureFile(t, root, "sys/block/vda/device/vendor", []byte("0x1af4\n"))
	writeFixtureFile(t, root, "sys/block/vda/device/model", []byte("QEMU VirtIO Disk\n"))

	// Partition & pseudo-devices MUST be excluded!
	writeFixtureFile(t, root, "sys/block/loop0/size", []byte("204800\n"))
	writeFixtureFile(t, root, "sys/block/dm-0/size", []byte("204800\n"))
	writeFixtureFile(t, root, "sys/block/sda1/size", []byte("204800\n"))
	writeFixtureFile(t, root, "sys/block/sda1/partition", []byte("1\n"))

	snap := CollectLinuxFromRoot(root, CollectOptions{
		SnapshotID:     "snap-kylin-01",
		Trigger:        "manual",
		ClientCore:     "go",
		ClientGUI:      "mygo",
		ClientVersion:  "0.1.0-test",
		IncludeSerials: false,
	})

	if snap.SchemaVersion != SchemaVersion || snap.Completeness != CompletenessComplete {
		t.Fatalf("expected schema=1 completeness=complete, got schema=%d completeness=%s", snap.SchemaVersion, snap.Completeness)
	}
	if snap.Sections.OS.Value == nil || snap.Sections.OS.Value.OSID != "kylin" {
		t.Fatalf("unexpected OS info: %+v", snap.Sections.OS)
	}
	if snap.Sections.OS.Value.HostModel != "GreatWall Phytium FT-2000/4 Workstation" || snap.Sections.OS.Value.HostModelSource != "linux:device_tree" {
		t.Fatalf("expected device-tree fallback over placeholder DMI, got model=%q src=%q",
			snap.Sections.OS.Value.HostModel, snap.Sections.OS.Value.HostModelSource)
	}
	if snap.Sections.CPU.Value == nil || snap.Sections.CPU.Value.PhysicalCores != 4 || snap.Sections.CPU.Value.Vendor != "Phytium" || snap.Sections.CPU.Value.MaxFreqMHz != 2600 {
		t.Fatalf("unexpected CPU info: %+v", snap.Sections.CPU.Value)
	}

	mem := snap.Sections.Memory.Value
	if mem == nil || mem.OSVisibleBytes == nil || mem.PhysicalInstalledBytes == nil {
		t.Fatalf("expected both OS-visible and physical memory observed: %+v", mem)
	}
	if *mem.OSVisibleBytes != 16464032*1024 {
		t.Fatalf("unexpected OS visible bytes: %d", *mem.OSVisibleBytes)
	}
	if *mem.PhysicalInstalledBytes != 16*1024*1024*1024 {
		t.Fatalf("unexpected physical installed bytes: %d", *mem.PhysicalInstalledBytes)
	}
	if *mem.OSVisibleBytes == *mem.PhysicalInstalledBytes {
		t.Fatal("OS visible memory and physical DIMM capacity must remain distinct")
	}
	if len(mem.Modules) != 2 || mem.Modules[0].SerialNo != "" {
		t.Fatalf("expected 2 DIMMs with serial omitted by default, got %+v", mem.Modules)
	}

	if snap.Sections.Disks.Value == nil || len(*snap.Sections.Disks.Value) != 2 {
		t.Fatalf("expected exactly 2 whole disks (nvme0n1 + vda; loop0/dm-0/sda1 excluded), got %+v", snap.Sections.Disks.Value)
	}
	var foundNVMe, foundVirt bool
	for _, d := range *snap.Sections.Disks.Value {
		if d.DeviceName == "nvme0n1" {
			foundNVMe = true
			if d.IsVirtual || d.BusType != "NVMe" || d.WWN != "eui.0025385a01234567" || d.SerialNo != "" {
				t.Fatalf("unexpected nvme disk: %+v", d)
			}
		}
		if d.DeviceName == "vda" {
			foundVirt = true
			if !d.IsVirtual || d.BusType != "VirtIO" {
				t.Fatalf("expected vda flagged virtual: %+v", d)
			}
		}
	}
	if !foundNVMe || !foundVirt {
		t.Fatalf("missing expected disks: %+v", *snap.Sections.Disks.Value)
	}
}

func TestCollectLinuxPermissionDeniedSMBIOSAndContainerFallback(t *testing.T) {
	root := t.TempDir()
	writeFixtureFile(t, root, "etc/os-release", []byte("PRETTY_NAME=\"Ubuntu 24.04 LTS\"\nID=ubuntu\nVERSION_ID=\"24.04\"\n"))
	writeFixtureFile(t, root, "proc/sys/kernel/osrelease", []byte("6.8.0-generic\n"))
	writeFixtureFile(t, root, ".dockerenv", []byte(""))
	writeFixtureFile(t, root, "proc/cpuinfo", []byte("processor\t: 0\nmodel name\t: Synthetic vCPU\n"))
	writeFixtureFile(t, root, "proc/meminfo", []byte("MemTotal:        8388608 kB\n"))
	writeFixtureFile(t, root, "sys/firmware/dmi/tables/DMI", []byte{1, 2, 3})
	dmiPath := filepath.Join(root, "sys/firmware/dmi/tables/DMI")
	if err := os.Chmod(dmiPath, 0o000); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(dmiPath, 0o600)
	if err := os.MkdirAll(filepath.Join(root, "sys/block"), 0o755); err != nil {
		t.Fatal(err)
	}

	snap := CollectLinuxFromRoot(root, CollectOptions{ClientCore: "go", ClientGUI: "mygo"})
	if !snap.Sections.OS.Value.InContainer {
		t.Fatal("expected container marker detected")
	}
	if snap.Sections.Memory.Value.OSVisibleQuality != QualityObserved || snap.Sections.Memory.Value.OSVisibleBytes == nil {
		t.Fatalf("expected OS visible memory still observed: %+v", snap.Sections.Memory.Value)
	}
	if snap.Sections.Memory.Value.PhysicalInstalledBytes != nil {
		t.Fatalf("must NOT fabricate physical installed bytes when SMBIOS unreadable: %+v", snap.Sections.Memory.Value)
	}
	if os.Geteuid() != 0 && snap.Sections.Memory.Value.PhysicalQuality != QualityPermissionDenied {
		t.Fatalf("expected permission_denied on unreadable DMI, got %s", snap.Sections.Memory.Value.PhysicalQuality)
	}
	if snap.Completeness != CompletenessPartial {
		t.Fatalf("expected completeness=partial when physical DIMM table unavailable, got %s", snap.Completeness)
	}
}

func TestCollectRealLocalLinuxHostSmoke(t *testing.T) {
	snap := Collect(CollectOptions{Trigger: "manual", ClientCore: "go", ClientGUI: "mygo"})
	if snap.SchemaVersion != SchemaVersion {
		t.Fatalf("bad schemaVersion %d", snap.SchemaVersion)
	}
	if snap.Sections.OS.Quality != QualityObserved || snap.Sections.CPU.Quality != QualityObserved {
		t.Fatalf("expected local host OS & CPU observed: os=%+v cpu=%+v", snap.Sections.OS, snap.Sections.CPU)
	}
	if snap.Sections.Memory.Value == nil || snap.Sections.Memory.Value.OSVisibleBytes == nil || *snap.Sections.Memory.Value.OSVisibleBytes == 0 {
		t.Fatalf("expected local host OS visible memory > 0: %+v", snap.Sections.Memory)
	}
}
