package router_test

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"auroraops/internal/config"
	"auroraops/internal/module/auth"
	"auroraops/internal/module/enrollment"
	"auroraops/internal/module/inventory"
	"auroraops/internal/module/ops"
	"auroraops/internal/module/system"
	"auroraops/internal/module/tunnel"
	jwtpkg "auroraops/internal/pkg/jwt"
	"auroraops/internal/pkg/rbac"
	"auroraops/internal/pkg/response"
	"auroraops/internal/router"
)

type staticDeviceAuth struct {
	binding *enrollment.DeviceEnrollment
}

func (a staticDeviceAuth) AuthenticateDevice(_ context.Context, uuid, _ string) (*enrollment.DeviceEnrollment, error) {
	if uuid != a.binding.DeviceUUID {
		return nil, enrollment.ErrDeviceAuthFailed
	}
	return a.binding, nil
}

func TestHardwareAssetsPeripheralsSummaryDiffAckAndManualLedger(t *testing.T) {
	_, sysSvc, gdb := setupTestServerWithDB(t, "hardware_assets_full_test")

	if err := gdb.AutoMigrate(
		&enrollment.DeviceEnrollment{},
		&inventory.InventorySnapshot{},
		&inventory.InventoryObservedItem{},
		&inventory.InventoryChangeEvent{},
	); err != nil {
		t.Fatalf("migrate inventory tables: %v", err)
	}

	dev := ops.OpsDevice{
		Name:         "工位-麒麟一体机",
		Hostname:     "kylin-workstation",
		IP:           "192.168.10.50",
		OsName:       "Kylin V10 SP1",
		Architecture: "arm64",
		Status:       ops.StatusEnabled,
	}
	if err := gdb.Create(&dev).Error; err != nil {
		t.Fatalf("seed device: %v", err)
	}

	cred := "cred-hw-test-001"
	binding := enrollment.DeviceEnrollment{
		DeviceID:       dev.ID,
		DeviceUUID:     "11111111-2222-4333-8444-555555555555",
		BindingState:   enrollment.BindingEnrolled,
		CredentialHash: "hash-test-hw",
		ProfileVersion: 1,
		EnrolledAt:     time.Now().UTC(),
		UpdatedAt:      time.Now().UTC(),
	}
	if err := gdb.Create(&binding).Error; err != nil {
		t.Fatalf("seed binding: %v", err)
	}
	invSvc := inventory.NewService(gdb, staticDeviceAuth{binding: &binding})

	cfg := config.Default()
	cfg.Server.Mode = "test"
	cfg.Server.StaticAdminDir = ""
	enforcer, err := rbac.New(gdb, "", cfg.Database.TablePrefix, cfg.RBAC.SuperRoleKey)
	if err != nil {
		t.Fatalf("init rbac: %v", err)
	}
	jwtMgr := jwtpkg.NewManager(cfg.JWT.Secret, cfg.JWT.Issuer, cfg.JWT.ExpireHours)
	tunnelMgr := tunnel.NewManager()
	handler := router.New(router.Dependencies{
		Config:     cfg,
		JWT:        jwtMgr,
		Enforcer:   enforcer,
		AuthH:      auth.NewHandler(sysSvc, jwtMgr, auth.NewSessionStore(gdb)),
		SysH:       system.NewHandler(sysSvc),
		OpsH:       ops.NewHandler(gdb, tunnelMgr),
		InventoryH: inventory.NewHandler(invSvc),
		Tunnel:     tunnelMgr,
	})

	mem16 := uint64(16 * 1024 * 1024 * 1024)
	snap1 := inventory.SnapshotPayload{
		SchemaVersion: inventory.SchemaVersion,
		SnapshotID:    "snap-base-1",
		CollectedAt:   time.Now().UTC().Add(-10 * time.Minute).Format(time.RFC3339),
		Trigger:       "connect",
		Completeness:  inventory.CompletenessComplete,
		ClientCore:    "rust",
		ClientGUI:     "cpui",
		ClientVersion: "0.2.0",
		Sections: inventory.SnapshotSections{
			OS: inventory.SectionPayload[inventory.OSInfo]{
				Quality: inventory.QualityObserved,
				Source:  "linux:os-release",
				Value:   &inventory.OSInfo{OSName: "Kylin V10 SP1", Architecture: "aarch64", Platform: "linux"},
			},
			Motherboard: &inventory.SectionPayload[inventory.MotherboardInfo]{
				Quality: inventory.QualityObserved,
				Source:  "linux:dmi",
				Value: &inventory.MotherboardInfo{
					BoardVendor: "GreatWall",
					BoardName:   "GW-D3000-MB",
					BoardSerial: "MB-SN-001",
					BIOSVersion: "V2.10",
					BIOSDate:    "2026-01-15",
				},
			},
			CPU: inventory.SectionPayload[inventory.CPUInfo]{
				Quality: inventory.QualityObserved,
				Source:  "linux:sysfs",
				Value: &inventory.CPUInfo{
					ModelName:     "Phytium D3000",
					Vendor:        "Phytium",
					Architecture:  "aarch64",
					Sockets:       1,
					PhysicalCores: 8,
					LogicalCores:  8,
					MaxFreqMHz:    2500,
				},
			},
			Memory: inventory.SectionPayload[inventory.MemoryInfo]{
				Quality: inventory.QualityObserved,
				Source:  "linux:smbios",
				Value: &inventory.MemoryInfo{
					OSVisibleBytes:         &mem16,
					OSVisibleQuality:       inventory.QualityObserved,
					PhysicalInstalledBytes: &mem16,
					PhysicalQuality:        inventory.QualityObserved,
					Modules: []inventory.MemoryModule{
						{
							SlotKey:       "DIMM_A1",
							CapacityBytes: mem16,
							MemoryType:    "DDR4",
							SpeedMTs:      3200,
							Manufacturer:  "CXMT",
							SerialNo:      "MEM-SN-1001",
							Source:        "linux:smbios",
							Quality:       inventory.QualityObserved,
						},
					},
				},
			},
			Disks: inventory.SectionPayload[[]inventory.DiskInfo]{
				Quality: inventory.QualityObserved,
				Source:  "linux:sysfs",
				Value: &[]inventory.DiskInfo{
					{
						DiskKey:       "wwn:nvme0",
						DeviceName:    "nvme0n1",
						Model:         "YMTC-PC300",
						BusType:       "NVMe",
						MediaType:     "NVMe",
						CapacityBytes: 512 * 1024 * 1024 * 1024,
						SerialNo:      "NVME-SN-888",
						Source:        "linux:sysfs",
						Quality:       inventory.QualityObserved,
					},
				},
			},
			GPUs: inventory.SectionPayload[[]inventory.GPUInfo]{
				Quality: inventory.QualityObserved,
				Source:  "linux:drm",
				Value: &[]inventory.GPUInfo{
					{
						GPUKey:      "pci:0000:01:00.0",
						Name:        "Moore Threads MTT S30",
						Vendor:      "Moore Threads",
						MemoryBytes: 4 * 1024 * 1024 * 1024,
						BusType:     "PCIe",
						Source:      "linux:drm",
						Quality:     inventory.QualityObserved,
					},
				},
			},
			NICs: &inventory.SectionPayload[[]inventory.NICInfo]{
				Quality: inventory.QualityObserved,
				Source:  "linux:sysfs_net",
				Value: &[]inventory.NICInfo{
					{
						NICKey:     "aa:bb:cc:dd:ee:01",
						Name:       "enp2s0",
						MacAddress: "aa:bb:cc:dd:ee:01",
						SpeedMbps:  1000,
						LinkUp:     true,
						IPv4Addrs:  []string{"192.168.10.50"},
						Source:     "linux:sysfs_net",
						Quality:    inventory.QualityObserved,
					},
				},
			},
			Monitors: &inventory.SectionPayload[[]inventory.MonitorInfo]{
				Quality: inventory.QualityObserved,
				Source:  "linux:drm_edid",
				Value: &[]inventory.MonitorInfo{
					{
						MonitorKey:     "edid:BOE:MON001",
						Name:           "BOE 24FHD",
						Manufacturer:   "BOE",
						Model:          "24FHD",
						SerialNo:       "MON-SN-01",
						WidthPx:        1920,
						HeightPx:       1080,
						DiagonalInches: 23.8,
						InterfaceType:  "HDMI",
						Source:         "linux:drm_edid",
						Quality:        inventory.QualityObserved,
					},
				},
			},
			OpticalDrives: &inventory.SectionPayload[[]inventory.OpticalDriveInfo]{
				Quality: inventory.QualityObserved,
				Source:  "linux:sysfs_sr",
				Value: &[]inventory.OpticalDriveInfo{
					{
						DriveKey:   "sr0",
						DeviceName: "sr0",
						Vendor:     "HL-DT-ST",
						Model:      "DVDRAM GUD1N",
						BusType:    "SATA",
						MediaTypes: []string{"CD-R", "DVD", "DVD-RW"},
						Source:     "linux:sysfs_sr",
						Quality:    inventory.QualityObserved,
					},
				},
			},
			Printers: &inventory.SectionPayload[[]inventory.PrinterInfo]{
				Quality: inventory.QualityObserved,
				Source:  "linux:cups_ipp",
				Value: &[]inventory.PrinterInfo{
					{
						PrinterKey:     "hp-m403",
						Name:           "HP LaserJet Pro M403",
						DriverName:     "HP LaserJet Series",
						PortName:       "usb://HP/LaserJet",
						ConnectionType: "usb",
						IsDefault:      true,
						IsVirtual:      false,
						Source:         "linux:cups_ipp",
						Quality:        inventory.QualityObserved,
					},
					{
						PrinterKey:     "pdf-virtual",
						Name:           "CUPS-PDF",
						ConnectionType: "virtual",
						IsVirtual:      true,
						Source:         "linux:cups_ipp",
						Quality:        inventory.QualityObserved,
					},
				},
			},
			USBDevices: &inventory.SectionPayload[[]inventory.USBDeviceInfo]{
				Quality: inventory.QualityObserved,
				Source:  "linux:sysfs_usb",
				Value: &[]inventory.USBDeviceInfo{
					{
						USBKey:        "0951:1666:USB-SN-KINGSTON",
						SubCategory:   "usb_storage",
						Name:          "Kingston DataTraveler 64G",
						Manufacturer:  "Kingston",
						Product:       "DataTraveler",
						VendorID:      "0951",
						ProductID:     "1666",
						SerialNo:      "USB-SN-KINGSTON",
						SpeedMbps:     5000,
						CapacityBytes: 64 * 1024 * 1024 * 1024,
						BlockDevice:   "sdb",
						IsRemovable:   true,
						Source:        "linux:sysfs_usb",
						Quality:       inventory.QualityObserved,
					},
					{
						USBKey:       "096e:0858:UKEY-001",
						SubCategory:  "smartcard",
						Name:         "Feitian ePass3003 UKey",
						Manufacturer: "Feitian",
						VendorID:     "096e",
						ProductID:    "0858",
						SerialNo:     "UKEY-001",
						Source:       "linux:sysfs_usb",
						Quality:      inventory.QualityObserved,
					},
				},
			},
		},
	}

	res1, err := invSvc.IngestSnapshot(t.Context(), binding.DeviceUUID, cred, "snap-base-1", snap1)
	if err != nil || !res1.IsBaseline {
		t.Fatalf("ingest baseline failed: res=%+v err=%v", res1, err)
	}

	// Second snapshot: USB flash drive unplugged, new USB scanner/camera plugged
	snap2 := snap1
	snap2.SnapshotID = "snap-hotplug-2"
	snap2.CollectedAt = time.Now().UTC().Format(time.RFC3339)
	snap2.Trigger = "admin_refresh"
	snap2.Sections.USBDevices = &inventory.SectionPayload[[]inventory.USBDeviceInfo]{
		Quality: inventory.QualityObserved,
		Source:  "linux:sysfs_usb",
		Value: &[]inventory.USBDeviceInfo{
			{
				USBKey:       "096e:0858:UKEY-001",
				SubCategory:  "smartcard",
				Name:         "Feitian ePass3003 UKey",
				Manufacturer: "Feitian",
				VendorID:     "096e",
				ProductID:    "0858",
				SerialNo:     "UKEY-001",
				Source:       "linux:sysfs_usb",
				Quality:      inventory.QualityObserved,
			},
			{
				USBKey:       "046d:0825:CAM-999",
				SubCategory:  "camera",
				Name:         "Logitech C270 HD Webcam",
				Manufacturer: "Logitech",
				VendorID:     "046d",
				ProductID:    "0825",
				SerialNo:     "CAM-999",
				Source:       "linux:sysfs_usb",
				Quality:      inventory.QualityObserved,
			},
		},
	}

	res2, err := invSvc.IngestSnapshot(t.Context(), binding.DeviceUUID, cred, "snap-hotplug-2", snap2)
	if err != nil || !res2.HasChanges || res2.AddedCount != 1 || res2.RemovedCount != 1 {
		t.Fatalf("expected 1 added camera and 1 removed usb_storage, got res=%+v err=%v", res2, err)
	}

	adminToken := login(t, handler, "admin", "super123")

	// Add manual asset ledger entries (1 expiring soon, 1 expired)
	soon := time.Now().AddDate(0, 0, 10).Format("2006-01-02")
	expired := time.Now().AddDate(0, 0, -5).Format("2006-01-02")
	for _, a := range []map[string]any{
		{
			"deviceId":         dev.ID,
			"assetCode":        "AO-2026-0001",
			"assetType":        "printer",
			"assetName":        "办公区共享激光打印机",
			"brand":            "HP",
			"model":            "M403dn",
			"serialNo":         "PRT-MANUAL-01",
			"custodian":        "张运维",
			"purchaseDate":     "2024-01-01",
			"warrantyExpireAt": soon,
		},
		{
			"deviceId":         dev.ID,
			"assetCode":        "AO-2026-0002",
			"assetType":        "monitor",
			"assetName":        "设计屏-老款",
			"custodian":        "李工",
			"warrantyExpireAt": expired,
		},
	} {
		r := doJSON(t, handler, http.MethodPost, "/admin/opsAsset/edit", adminToken, a)
		if r.Code != response.CodeOK {
			t.Fatalf("create manual asset failed: %+v", r)
		}
	}

	// 1. Verify /opsHardware/summary
	sumResp := doJSON(t, handler, http.MethodGet, "/admin/opsHardware/summary", adminToken, nil)
	if sumResp.Code != response.CodeOK {
		t.Fatalf("summary failed: %+v", sumResp)
	}
	rawSum, _ := json.Marshal(sumResp.Data)
	var sum ops.HardwareSummaryDTO
	_ = json.Unmarshal(rawSum, &sum)
	if sum.DeviceTotal != 1 || sum.CompleteCount != 1 || sum.TotalPhysicalCores != 8 ||
		sum.TotalGPUCount != 1 || sum.OpticalDriveCount != 1 || sum.PrinterCount != 1 ||
		sum.USBDeviceCount != 2 || sum.USBStorageCount != 0 || sum.UnackedChangeCount != 2 ||
		sum.ManualAssetCount != 2 || sum.ExpiringWarrantyCount != 1 || sum.ExpiredWarrantyCount != 1 {
		t.Fatalf("unexpected hardware summary: %+v", sum)
	}

	// 2. Verify /opsAsset/items cross-device lookup (exclude virtual printer by default, include when requested)
	printersOnly := doJSON(t, handler, http.MethodGet, "/admin/opsAsset/items?category=printer", adminToken, nil)
	rawP, _ := json.Marshal(printersOnly.Data)
	var pPage struct {
		TotalCount int `json:"totalCount"`
	}
	_ = json.Unmarshal(rawP, &pPage)
	if pPage.TotalCount != 1 {
		t.Fatalf("expected 1 physical printer when includeVirtual=0, got %d", pPage.TotalCount)
	}
	printersAll := doJSON(t, handler, http.MethodGet, "/admin/opsAsset/items?category=printer&includeVirtual=1", adminToken, nil)
	rawPAll, _ := json.Marshal(printersAll.Data)
	_ = json.Unmarshal(rawPAll, &pPage)
	if pPage.TotalCount != 2 {
		t.Fatalf("expected 2 printers when includeVirtual=1, got %d", pPage.TotalCount)
	}

	// Search by serial number across components
	bySerial := doJSON(t, handler, http.MethodGet, "/admin/opsAsset/items?keyword=UKEY-001", adminToken, nil)
	rawS, _ := json.Marshal(bySerial.Data)
	_ = json.Unmarshal(rawS, &pPage)
	if pPage.TotalCount != 1 {
		t.Fatalf("expected 1 item matching serial UKEY-001, got %d", pPage.TotalCount)
	}

	// 3. Verify snapshot list & snapshot diff
	diffResp := doJSON(t, handler, http.MethodGet, "/admin/opsAsset/snapshotDiff?deviceId=1&from=snap-base-1&to=snap-hotplug-2", adminToken, nil)
	if diffResp.Code != response.CodeOK {
		t.Fatalf("snapshotDiff failed: %+v", diffResp)
	}
	rawDiff, _ := json.Marshal(diffResp.Data)
	var diff inventory.SnapshotDiffResult
	_ = json.Unmarshal(rawDiff, &diff)
	if diff.AddedCount != 1 || diff.RemovedCount != 1 {
		t.Fatalf("unexpected snapshot diff counts: %+v", diff)
	}

	// 4. Ack change batch & verify unacked count drops to 0
	ackResp := doJSON(t, handler, http.MethodPost, "/admin/opsAsset/changes/ack", adminToken, map[string]any{
		"deviceId":   dev.ID,
		"snapshotId": "snap-hotplug-2",
		"note":       "确认已拔出U盘并接入会议摄像头",
	})
	if ackResp.Code != response.CodeOK {
		t.Fatalf("ack changes failed: %+v", ackResp)
	}
	sumAfterAck := doJSON(t, handler, http.MethodGet, "/admin/opsHardware/summary", adminToken, nil)
	rawSum2, _ := json.Marshal(sumAfterAck.Data)
	_ = json.Unmarshal(rawSum2, &sum)
	if sum.UnackedChangeCount != 0 {
		t.Fatalf("expected 0 unacked changes after ack, got %d", sum.UnackedChangeCount)
	}

	// 5. Verify /opsAsset/collect rejects unauth and reports offline honestly
	collectResp := doJSON(t, handler, http.MethodPost, "/admin/opsAsset/collect", adminToken, map[string]any{
		"ids": []uint64{dev.ID},
	})
	if collectResp.Code != response.CodeOK {
		t.Fatalf("collect failed: %+v", collectResp)
	}
	rawCol, _ := json.Marshal(collectResp.Data)
	var col struct {
		Failed  int `json:"failed"`
		Results []struct {
			Code string `json:"code"`
		} `json:"results"`
	}
	_ = json.Unmarshal(rawCol, &col)
	if col.Failed != 1 || len(col.Results) != 1 || col.Results[0].Code != "offline" {
		t.Fatalf("expected honest offline collect result, got %+v", col)
	}
}
