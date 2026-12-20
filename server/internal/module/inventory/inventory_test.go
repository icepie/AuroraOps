package inventory_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"auroraops/internal/module/enrollment"
	"auroraops/internal/module/inventory"
	"auroraops/internal/module/ops"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/schema"
)

func setupInventoryTestDB(t *testing.T) (*gorm.DB, *enrollment.Service, *inventory.Service, uint64, string, string) {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{
		NamingStrategy: schema.NamingStrategy{TablePrefix: "hg_", SingularTable: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := ops.AutoMigrate(db); err != nil {
		t.Fatal(err)
	}
	if err := enrollment.AutoMigrate(db); err != nil {
		t.Fatal(err)
	}
	if err := inventory.AutoMigrate(db); err != nil {
		t.Fatal(err)
	}

	enrollSvc := enrollment.NewService(db, nil, t.TempDir(), "AuroraOps-Test")
	ctx := context.Background()
	tok, err := enrollSvc.IssueToken(ctx, enrollment.IssueTokenInput{
		Label:         "inv-test",
		TTLMinutes:    30,
		ActorUsername: "admin",
	})
	if err != nil {
		t.Fatal(err)
	}
	devUUID := "6ba7b810-9dad-41d1-80b4-00c04fd430c8"
	reg, err := enrollSvc.RegisterDevice(ctx, enrollment.RegisterDeviceInput{
		EnrollmentToken: tok.Plaintext,
		DeviceUUID:      devUUID,
		DeviceName:      "研发终端 07",
		Hostname:        "kylin-07",
		ClientCore:      "go",
		ClientGUI:       "mygo",
		ClientVersion:   "0.1.0",
	})
	if err != nil {
		t.Fatal(err)
	}

	// Pre-populate a manual ledger OpsAsset record that MUST never be overwritten by device observations!
	manual := ops.OpsAsset{
		DeviceID:      reg.DeviceID,
		AssetType:     "workstation",
		UniqueKey:     "LEDGER-007",
		AssetName:     "固定资产台账 #007",
		Brand:         "长城",
		Model:         "世恒 DF712",
		Specification: "采购台账人工备注：勿覆盖",
		Source:        "manual",
		Remark:        "人工财务台账记录",
		Status:        ops.StatusEnabled,
	}
	if err := db.Create(&manual).Error; err != nil {
		t.Fatal(err)
	}

	invSvc := inventory.NewService(db, enrollSvc)
	return db, enrollSvc, invSvc, reg.DeviceID, devUUID, reg.DeviceCredential
}

func u64ptr(v uint64) *uint64 { return &v }

func makeBaselinePayload(snapID string, physBytes, osBytes uint64, disks []inventory.DiskInfo) inventory.SnapshotPayload {
	now := time.Now().UTC().Format(time.RFC3339)
	osVal := inventory.OSInfo{
		OSName:          "Kylin Linux Advanced Server V10 (Lance)",
		OSID:            "kylin",
		Version:         "V10",
		KernelVersion:   "4.19.90-ky10.aarch64",
		Architecture:    "aarch64",
		Platform:        "linux",
		HostModel:       "GreatWall Phytium FT-2000/4",
		HostModelSource: "linux:device_tree",
	}
	cpuVal := inventory.CPUInfo{
		ModelName:     "Phytium,FT-2000/4",
		Vendor:        "Phytium",
		Architecture:  "aarch64",
		Sockets:       1,
		PhysicalCores: 4,
		LogicalCores:  4,
		MaxFreqMHz:    2600,
	}
	memVal := inventory.MemoryInfo{
		OSVisibleBytes:         u64ptr(osBytes),
		OSVisibleSource:        "linux:proc_meminfo",
		OSVisibleQuality:       inventory.QualityObserved,
		PhysicalInstalledBytes: u64ptr(physBytes),
		PhysicalSource:         "linux:smbios_dmi_table",
		PhysicalQuality:        inventory.QualityObserved,
		Modules: []inventory.MemoryModule{
			{SlotKey: "DIMM_A1", CapacityBytes: physBytes / 2, MemoryType: "DDR4", SpeedMTs: 3200, Source: "linux:smbios_dmi_table", Quality: inventory.QualityObserved},
			{SlotKey: "DIMM_A2", CapacityBytes: physBytes / 2, MemoryType: "DDR4", SpeedMTs: 3200, Source: "linux:smbios_dmi_table", Quality: inventory.QualityObserved},
		},
	}
	return inventory.SnapshotPayload{
		SchemaVersion: inventory.SchemaVersion,
		SnapshotID:    snapID,
		CollectedAt:   now,
		Trigger:       "manual",
		Completeness:  inventory.CompletenessComplete,
		ClientCore:    "go",
		ClientGUI:     "mygo",
		ClientVersion: "0.1.0",
		Sections: inventory.SnapshotSections{
			OS:     inventory.SectionPayload[inventory.OSInfo]{Quality: inventory.QualityObserved, Source: "linux:etc_os_release+proc_osrelease", ObservedAt: now, Value: &osVal},
			CPU:    inventory.SectionPayload[inventory.CPUInfo]{Quality: inventory.QualityObserved, Source: "linux:sysfs_cpu_topology+proc_cpuinfo", ObservedAt: now, Value: &cpuVal},
			Memory: inventory.SectionPayload[inventory.MemoryInfo]{Quality: inventory.QualityObserved, Source: "linux:proc_meminfo+smbios_dmi_table", ObservedAt: now, Value: &memVal},
			Disks:  inventory.SectionPayload[[]inventory.DiskInfo]{Quality: inventory.QualityObserved, Source: "linux:sysfs_block+udev_db", ObservedAt: now, Value: &disks},
		},
	}
}

func TestInventoryBaselineIdempotencyPartialProtectionAndDiff(t *testing.T) {
	db, _, invSvc, devID, devUUID, devCred := setupInventoryTestDB(t)
	ctx := context.Background()

	disk1 := inventory.DiskInfo{
		DiskKey:       "wwn:eui.0025385a00000001",
		DeviceName:    "nvme0n1",
		Model:         "YMTC PC300-512GB",
		BusType:       "NVMe",
		MediaType:     "NVMe",
		CapacityBytes: 512 * 1024 * 1024 * 1024,
		Source:        "linux:sysfs_block+udev_db",
		Quality:       inventory.QualityObserved,
	}

	// 1. First snapshot = baseline ONLY (zero change events!).
	snap1 := makeBaselinePayload("snap-001", 16<<30, (15<<30)+(700<<20), []inventory.DiskInfo{disk1})
	res1, err := invSvc.IngestSnapshot(ctx, devUUID, devCred, "snap-001", snap1)
	if err != nil {
		t.Fatalf("ingest baseline: %v", err)
	}
	if !res1.IsBaseline || res1.HasChanges || res1.AddedCount != 0 || res1.RemovedCount != 0 || res1.ModifiedCount != 0 {
		t.Fatalf("first snapshot MUST be baseline with 0 changes: %+v", res1)
	}

	// 2. Duplicate snapshotId = idempotent (deduplicated=true, no new rows).
	resDup, err := invSvc.IngestSnapshot(ctx, devUUID, devCred, "snap-001", snap1)
	if err != nil {
		t.Fatalf("idempotent retry failed: %v", err)
	}
	if !resDup.Deduplicated || !resDup.IsBaseline || resDup.HasChanges {
		t.Fatalf("expected deduplicated baseline result, got %+v", resDup)
	}

	// 3. Identical repeat snapshot with new ID = 0 changes.
	snap2 := makeBaselinePayload("snap-002", 16<<30, (15<<30)+(700<<20), []inventory.DiskInfo{disk1})
	res2, err := invSvc.IngestSnapshot(ctx, devUUID, devCred, "snap-002", snap2)
	if err != nil {
		t.Fatalf("repeat snapshot failed: %v", err)
	}
	if res2.IsBaseline || res2.HasChanges {
		t.Fatalf("identical snapshot MUST NOT produce changes: %+v", res2)
	}

	// 4. Partial / permission-denied / failed section MUST NOT mark physical RAM or disks as removed!
	now := time.Now().UTC().Format(time.RFC3339)
	partialMem := inventory.MemoryInfo{
		OSVisibleBytes:   u64ptr((15 << 30) + (700 << 20)),
		OSVisibleSource:  "linux:proc_meminfo",
		OSVisibleQuality: inventory.QualityObserved,
		PhysicalQuality:  inventory.QualityPermissionDenied,
		PhysicalError:    "permission denied reading /sys/firmware/dmi/tables/DMI",
		Modules:          []inventory.MemoryModule{},
	}
	snapPartial := inventory.SnapshotPayload{
		SchemaVersion: inventory.SchemaVersion,
		SnapshotID:    "snap-003-partial",
		CollectedAt:   now,
		Trigger:       "scheduled",
		Completeness:  inventory.CompletenessPartial,
		ClientCore:    "go",
		ClientGUI:     "mygo",
		ClientVersion: "0.1.0",
		Sections: inventory.SnapshotSections{
			OS:     snap1.Sections.OS,
			CPU:    snap1.Sections.CPU,
			Memory: inventory.SectionPayload[inventory.MemoryInfo]{Quality: inventory.QualityObserved, Source: "linux:proc_meminfo", ObservedAt: now, Value: &partialMem},
			Disks:  inventory.SectionPayload[[]inventory.DiskInfo]{Quality: inventory.QualityTransientError, Source: "linux:sysfs_block", ObservedAt: now, Error: "timeout"},
		},
	}
	resPartial, err := invSvc.IngestSnapshot(ctx, devUUID, devCred, "snap-003-partial", snapPartial)
	if err != nil {
		t.Fatalf("partial snapshot failed: %v", err)
	}
	if resPartial.HasChanges || resPartial.RemovedCount != 0 {
		t.Fatalf("partial/failed collection MUST NEVER generate removals or false diffs: %+v", resPartial)
	}

	// 5. Real upgrade: memory 16 GiB -> 32 GiB (physical + OS visible) and +1 physical disk.
	disk2 := inventory.DiskInfo{
		DiskKey:       "wwn:eui.0025385a00000002",
		DeviceName:    "sda",
		Model:         "WD Blue 1TB SSD",
		BusType:       "SATA",
		MediaType:     "SSD",
		CapacityBytes: 1024 * 1024 * 1024 * 1024,
		Source:        "linux:sysfs_block+udev_db",
		Quality:       inventory.QualityObserved,
	}
	snapUpgrade := makeBaselinePayload("snap-004-upgrade", 32<<30, (31<<30)+(500<<20), []inventory.DiskInfo{disk1, disk2})
	resUp, err := invSvc.IngestSnapshot(ctx, devUUID, devCred, "snap-004-upgrade", snapUpgrade)
	if err != nil {
		t.Fatalf("upgrade snapshot failed: %v", err)
	}
	if !resUp.HasChanges || resUp.ModifiedCount != 2 || resUp.AddedCount != 1 || resUp.RemovedCount != 0 {
		t.Fatalf("expected 2 modified (physical+OS mem) and 1 added disk, got %+v", resUp)
	}
	if !strings.Contains(resUp.ChangeSummary, "32 GiB") || !strings.Contains(resUp.ChangeSummary, "新增 1 块物理磁盘") {
		t.Fatalf("unexpected human-readable summary: %q", resUp.ChangeSummary)
	}

	// 6. Verify device view separates manual OpsAsset ledger, observed items (with provenance), and change history!
	view, err := invSvc.GetDeviceInventory(ctx, devID)
	if err != nil {
		t.Fatalf("GetDeviceInventory failed: %v", err)
	}
	if len(view.ManualAssets) != 1 || view.ManualAssets[0].Remark != "人工财务台账记录" {
		t.Fatalf("manual OpsAsset ledger was altered or missing: %+v", view.ManualAssets)
	}
	if len(view.ObservedItems) != 6 { // os, cpu, memory_os, memory_physical, disk1, disk2
		t.Fatalf("expected 6 observed items, got %d: %+v", len(view.ObservedItems), view.ObservedItems)
	}
	if len(view.ChangeBatches) != 1 || len(view.ChangeBatches[0].Events) != 3 {
		t.Fatalf("expected 1 change batch with 3 events (baseline excluded from change batches), got %+v", view.ChangeBatches)
	}

	// Verify unauthorized credential is rejected.
	if _, err := invSvc.IngestSnapshot(ctx, devUUID, "wrong-cred", "snap-unauth", snapUpgrade); err == nil {
		t.Fatal("expected wrong device credential rejected")
	}

	// Confirm manual OpsAsset row count in DB is still strictly 1.
	var assetCount int64
	if err := db.Model(&ops.OpsAsset{}).Count(&assetCount).Error; err != nil {
		t.Fatal(err)
	}
	if assetCount != 1 {
		t.Fatalf("automatic ingestion must not write into manual ops_asset table, got count=%d", assetCount)
	}
}
