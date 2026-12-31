package inventory

import (
	"context"
	"testing"
	"time"

	"auroraops/internal/module/enrollment"
	"auroraops/internal/module/ops"
	"auroraops/internal/module/system"
	"auroraops/internal/pkg/agentproto"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

type stubAuth struct {
	bindings map[string]*enrollment.DeviceEnrollment
}

func (s *stubAuth) AuthenticateDevice(_ context.Context, uuid, _ string) (*enrollment.DeviceEnrollment, error) {
	if b, ok := s.bindings[uuid]; ok {
		return b, nil
	}
	return nil, enrollment.ErrDeviceAuthFailed
}

type stubPusher struct {
	online map[uint64]bool
	pushed []uint64
}

func (p *stubPusher) HasAgentChannel(deviceID uint64) bool { return p.online[deviceID] }
func (p *stubPusher) SendFrame(deviceID uint64, _ agentproto.Frame) error {
	p.pushed = append(p.pushed, deviceID)
	return nil
}

func setupTestInventoryDB(t *testing.T) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if sqlDB, err := db.DB(); err == nil {
		sqlDB.SetMaxOpenConns(1)
	}
	if err := db.AutoMigrate(
		&ops.OpsDevice{},
		&ops.OpsLocation{},
		&ops.OpsAsset{},
		&system.AdminDept{},
	); err != nil {
		t.Fatalf("migrate ops/system: %v", err)
	}
	if err := AutoMigrate(db); err != nil {
		t.Fatalf("migrate inventory: %v", err)
	}
	return db
}

func TestCrossDevicePeripheralMoveAndOwnershipMismatch(t *testing.T) {
	db := setupTestInventoryDB(t)
	ctx := context.Background()

	devA := ops.OpsDevice{Name: "麒麟终端-A", Hostname: "kylin-a", IP: "192.168.1.10"}
	devB := ops.OpsDevice{Name: "麒麟终端-B", Hostname: "kylin-b", IP: "192.168.1.11"}
	if err := db.Create(&devA).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&devB).Error; err != nil {
		t.Fatal(err)
	}

	auth := &stubAuth{bindings: map[string]*enrollment.DeviceEnrollment{
		"uuid-a": {DeviceID: devA.ID, DeviceUUID: "uuid-a"},
		"uuid-b": {DeviceID: devB.ID, DeviceUUID: "uuid-b"},
	}}
	svc := NewService(db, auth)

	usbList := []USBDeviceInfo{{
		USBKey:        "0781:5583:SN-UDISK-999",
		SubCategory:   "usb_storage",
		Name:          "SanDisk Ultra Fit 64GB",
		VendorID:      "0781",
		ProductID:     "5583",
		SerialNo:      "SN-UDISK-999",
		CapacityBytes: 64 * 1024 * 1024 * 1024,
		Source:        "linux:sysfs_usb",
		Quality:       QualityObserved,
	}}
	now := time.Now().UTC().Format(time.RFC3339)

	// 1. Device A reports USB drive baseline
	_, err := svc.IngestSnapshot(ctx, "uuid-a", "cred", "snap-a-1", SnapshotPayload{
		SchemaVersion: SchemaVersion,
		SnapshotID:    "snap-a-1",
		CollectedAt:   now,
		Completeness:  CompletenessComplete,
		Sections: SnapshotSections{
			USBDevices: &SectionPayload[[]USBDeviceInfo]{
				Quality: QualityObserved,
				Source:  "linux:sysfs_usb",
				Value:   &usbList,
			},
		},
	})
	if err != nil {
		t.Fatalf("ingest A: %v", err)
	}

	// 2. Enroll USB drive on Device A
	asset := ops.OpsAsset{
		DeviceID:        devA.ID,
		AssetCode:       "PER-A-001",
		AssetType:       "usb_storage",
		UniqueKey:       "item:1:0781:5583:SN-UDISK-999",
		ObservedItemKey: "0781:5583:SN-UDISK-999",
		AssetName:       "SanDisk Ultra Fit 64GB",
		SerialNo:        "SN-UDISK-999",
		Status:          ops.StatusEnabled,
		LifecycleStatus: "in_use",
	}
	if err := db.Create(&asset).Error; err != nil {
		t.Fatal(err)
	}

	// 3. Unplug from A and plug into B (Device B baseline snapshot reports same USB serial!)
	resB, err := svc.IngestSnapshot(ctx, "uuid-b", "cred", "snap-b-1", SnapshotPayload{
		SchemaVersion: SchemaVersion,
		SnapshotID:    "snap-b-1",
		CollectedAt:   now,
		Completeness:  CompletenessComplete,
		Sections: SnapshotSections{
			USBDevices: &SectionPayload[[]USBDeviceInfo]{
				Quality: QualityObserved,
				Source:  "linux:sysfs_usb",
				Value:   &usbList,
			},
		},
	})
	if err != nil {
		t.Fatalf("ingest B: %v", err)
	}
	if !resB.HasChanges || resB.AddedCount != 1 {
		t.Fatalf("expected cross-device move audit event on Device B, got %+v", resB)
	}

	// 4. Verify ListObservedItems flags OwnershipMismatch on Device B (and NOT on Device A)
	rows, total, err := svc.ListObservedItems(ctx, ItemFilter{Category: "usb_storage", Page: 1, PageSize: 20})
	if err != nil || total != 2 {
		t.Fatalf("list observed items err=%v total=%d", err, total)
	}
	var foundA, foundB bool
	for _, r := range rows {
		if r.DeviceID == devA.ID {
			foundA = true
			if r.OwnershipMismatch {
				t.Fatalf("device A should not have ownership mismatch")
			}
		}
		if r.DeviceID == devB.ID {
			foundB = true
			if !r.OwnershipMismatch || r.LinkedDeviceID != devA.ID || r.LinkedDeviceName != "麒麟终端-A" || r.LinkedAssetCode != "PER-A-001" {
				t.Fatalf("expected ownership mismatch on device B pointing to A, got %+v", r)
			}
		}
	}
	if !foundA || !foundB {
		t.Fatalf("missing rows for A (%v) or B (%v)", foundA, foundB)
	}
}

func TestPeripheralControlPolicyInheritanceAndPush(t *testing.T) {
	db := setupTestInventoryDB(t)
	ctx := context.Background()

	dev := ops.OpsDevice{Name: "测试麒麟机", Hostname: "kylin-test", IP: "192.168.1.20"}
	if err := db.Create(&dev).Error; err != nil {
		t.Fatal(err)
	}
	pusher := &stubPusher{online: map[uint64]bool{dev.ID: true}}
	svc := NewService(db, &stubAuth{}).WithPolicyPusher(pusher)

	// Save global policy: usb_storage = read_only
	res, err := svc.SaveControlPolicy(ctx, SavePeripheralPolicyInput{
		ScopeType:      "global",
		Enabled:        true,
		PreferKylinKSC: true,
		Rules: []PeripheralControlRule{
			{Category: "usb_storage", Mode: ControlModeReadOnly},
			{Category: "mtp_ptp", Mode: ControlModeBlockAll},
		},
		Actor: "admin",
	})
	if err != nil {
		t.Fatalf("save global policy: %v", err)
	}
	if res.PushedCount != 1 {
		t.Fatalf("expected 1 online push, got %d", res.PushedCount)
	}

	// Add whitelist entry & grant 30m temp allow
	wl, err := svc.SaveWhitelistItem(ctx, SaveWhitelistInput{
		Category: "usb_storage",
		Label:    "运维应急U盘",
		VID:      "0781",
		PID:      "5583",
		SerialNo: "SN-SAFE-01",
		Actor:    "admin",
	})
	if err != nil || wl.ID == 0 {
		t.Fatalf("save whitelist: %v", err)
	}

	ta, err := svc.GrantTempAllow(ctx, GrantTempAllowInput{
		DeviceID:        dev.ID,
		DurationMinutes: 30,
		Categories:      []string{"usb_storage"},
		Reason:          "现场导出日志",
		Actor:           "admin",
	})
	if err != nil || ta.ID == 0 {
		t.Fatalf("grant temp allow: %v", err)
	}

	eff, err := svc.ResolveEffectivePolicy(ctx, dev.ID)
	if err != nil {
		t.Fatalf("resolve effective: %v", err)
	}
	if len(eff.Whitelist) != 1 || eff.TempAllow == nil || !eff.PreferKylinKSC {
		t.Fatalf("unexpected effective policy: %+v", eff)
	}
	ruleMap := map[string]string{}
	for _, r := range eff.Rules {
		ruleMap[r.Category] = r.Mode
	}
	if ruleMap["usb_storage"] != ControlModeReadOnly || ruleMap["mtp_ptp"] != ControlModeBlockAll {
		t.Fatalf("unexpected effective rules: %+v", ruleMap)
	}
}
