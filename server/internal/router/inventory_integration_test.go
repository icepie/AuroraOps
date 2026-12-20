package router_test

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"auroraops/internal/config"
	"auroraops/internal/module/auth"
	"auroraops/internal/module/enrollment"
	"auroraops/internal/module/inventory"
	"auroraops/internal/module/ops"
	"auroraops/internal/module/system"
	"auroraops/internal/module/tunnel"
	"auroraops/internal/pkg/db"
	jwtpkg "auroraops/internal/pkg/jwt"
	"auroraops/internal/pkg/password"
	"auroraops/internal/pkg/rbac"
	"auroraops/internal/pkg/response"
	"auroraops/internal/router"
	"gorm.io/gorm"
)

func u64Ptr(v uint64) *uint64 { return &v }

func doClientJSON(
	t *testing.T,
	handler http.Handler,
	method, path string,
	headers map[string]string,
	body any,
) (int, response.Envelope) {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		switch v := body.(type) {
		case string:
			buf.WriteString(v)
		default:
			if err := json.NewEncoder(&buf).Encode(body); err != nil {
				t.Fatalf("encode client request: %v", err)
			}
		}
	}
	req := httptest.NewRequest(method, path, &buf)
	req.Header.Set("Content-Type", "application/json")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	var env response.Envelope
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
		t.Fatalf("decode response (%s %s status=%d): %v raw=%s", method, path, rec.Code, err, rec.Body.String())
	}
	return rec.Code, env
}

func makeSyntheticSnapshot(
	snapID, kernel string,
	physBytes, osBytes uint64,
	disks []inventory.DiskInfo,
) inventory.SnapshotPayload {
	now := time.Now().UTC().Format(time.RFC3339)
	osVal := inventory.OSInfo{
		OSName:          "Kylin Linux Advanced Server V10",
		OSID:            "kylin",
		Version:         "V10",
		KernelVersion:   kernel,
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
		OSVisibleBytes:         u64Ptr(osBytes),
		OSVisibleSource:        "linux:proc_meminfo",
		OSVisibleQuality:       inventory.QualityObserved,
		PhysicalInstalledBytes: u64Ptr(physBytes),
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
		ClientVersion: "0.1.0-qa",
		Sections: inventory.SnapshotSections{
			OS:     inventory.SectionPayload[inventory.OSInfo]{Quality: inventory.QualityObserved, Source: "linux:etc_os_release+proc_osrelease", ObservedAt: now, Value: &osVal},
			CPU:    inventory.SectionPayload[inventory.CPUInfo]{Quality: inventory.QualityObserved, Source: "linux:sysfs_cpu_topology+proc_cpuinfo", ObservedAt: now, Value: &cpuVal},
			Memory: inventory.SectionPayload[inventory.MemoryInfo]{Quality: inventory.QualityObserved, Source: "linux:proc_meminfo+smbios_dmi_table", ObservedAt: now, Value: &memVal},
			Disks:  inventory.SectionPayload[[]inventory.DiskInfo]{Quality: inventory.QualityObserved, Source: "linux:sysfs_block+udev_db", ObservedAt: now, Value: &disks},
		},
	}
}

func TestInventoryHTTPFullLifecycleRBACAndPersistence(t *testing.T) {
	tmpDir := t.TempDir()
	dbPath := filepath.Join(tmpDir, "inventory-qa.sqlite")

	cfg := config.Default()
	cfg.Server.Mode = "test"
	cfg.Server.StaticAdminDir = ""
	cfg.Database.Driver = "sqlite"
	cfg.Database.DSN = dbPath
	cfg.RBAC.ModelPath = ""

	gdb, err := db.Open(cfg.Database)
	if err != nil {
		t.Fatalf("open sqlite db: %v", err)
	}
	for _, m := range []func(*gorm.DB) error{
		system.AutoMigrate,
		auth.AutoMigrateSessions,
		ops.AutoMigrate,
		enrollment.AutoMigrate,
		inventory.AutoMigrate,
	} {
		if err := m(gdb); err != nil {
			t.Fatalf("automigrate: %v", err)
		}
	}

	enforcer, err := rbac.New(gdb, "", cfg.Database.TablePrefix, cfg.RBAC.SuperRoleKey)
	if err != nil {
		t.Fatalf("init rbac: %v", err)
	}
	sysSvc := system.NewService(gdb, enforcer)
	tunnelMgr := tunnel.NewManager()
	jwtMgr := jwtpkg.NewManager(cfg.JWT.Secret, cfg.JWT.Issuer, cfg.JWT.ExpireHours)

	superRole := system.AdminRole{Name: "Super", Key: "super", Status: system.StatusEnabled}
	opsRole := system.AdminRole{Name: "OpsViewer", Key: "ops_inv", Status: system.StatusEnabled}
	gdb.Create(&superRole)
	gdb.Create(&opsRole)

	invMenu := system.AdminMenu{
		Title:       "硬件资产观测",
		Name:        "opsInventory",
		Path:        "/ops/inventory",
		Type:        2,
		Permissions: "GET:/opsAsset/deviceInventory,GET:/opsAsset/changes",
		Status:      system.StatusEnabled,
	}
	gdb.Create(&invMenu)

	superHash, _ := password.Hash("super-inv-qa")
	opsHash, _ := password.Hash("ops-inv-qa")
	gdb.Create(&system.AdminMember{Username: "admin", RealName: "Super", RoleID: superRole.ID, PasswordHash: superHash, Status: system.StatusEnabled})
	gdb.Create(&system.AdminMember{Username: "opsinv", RealName: "Ops Viewer", RoleID: opsRole.ID, PasswordHash: opsHash, Status: system.StatusEnabled})

	enrollSvc := enrollment.NewService(gdb, tunnelMgr, filepath.Join(tmpDir, "imgs"), "AuroraOps-InvQA")
	invSvc := inventory.NewService(gdb, enrollSvc)
	engine := router.New(router.Dependencies{
		Config:     cfg,
		JWT:        jwtMgr,
		Enforcer:   enforcer,
		AuthH:      auth.NewHandler(sysSvc, jwtMgr, auth.NewSessionStore(gdb)),
		SysH:       system.NewHandler(sysSvc),
		OpsH:       ops.NewHandler(gdb, tunnelMgr),
		EnrollH:    enrollment.NewHandler(enrollSvc),
		InventoryH: inventory.NewHandler(invSvc),
		Tunnel:     tunnelMgr,
	})

	superToken := login(t, engine, "admin", "super-inv-qa")
	opsToken := login(t, engine, "opsinv", "ops-inv-qa")

	// Location grants are additional to token issuance. A role allowed to
	// issue legacy codes cannot turn that into a physical-device assignment.
	location := ops.OpsLocation{Name: "内测机房", Status: ops.StatusEnabled}
	if err := gdb.Create(&location).Error; err != nil {
		t.Fatal(err)
	}
	if err := enforcer.ReplaceRolePolicies(opsRole.Key, []string{
		"POST:/enrollment/tokens", "GET:/opsLocation/option",
	}); err != nil {
		t.Fatal(err)
	}
	limitedIssue := func(roleToken string, ids []uint64) response.Envelope {
		return doJSON(t, engine, http.MethodPost, "/admin/enrollment/tokens", roleToken, map[string]any{
			"label": "scoped QA", "allowedLocationIds": ids,
		})
	}
	if got := limitedIssue(opsToken, []uint64{location.ID}); got.Code != response.CodeForbidden {
		t.Fatalf("token issuer without device-edit permission scoped a location: %+v", got)
	}
	if got := limitedIssue(opsToken, nil); got.Code != response.CodeOK {
		t.Fatalf("old unscoped issue should be unaffected: %+v", got)
	}
	if err := enforcer.ReplaceRolePolicies(opsRole.Key, []string{
		"POST:/enrollment/tokens", "POST:/opsDevice/edit",
	}); err != nil {
		t.Fatal(err)
	}
	if got := limitedIssue(opsToken, []uint64{location.ID}); got.Code != response.CodeForbidden {
		t.Fatalf("token issuer without location options permission scoped a location: %+v", got)
	}
	if err := enforcer.ReplaceRolePolicies(opsRole.Key, nil); err != nil {
		t.Fatal(err)
	}

	// Use normal HTTP registration, followed by the hardware inventory API.
	enrollDevice := func(label, devUUID, name string, locationID uint64) (uint64, string) {
		request := map[string]any{"label": label, "ttlMinutes": 30}
		if locationID != 0 {
			request["allowedLocationIds"] = []uint64{locationID}
		}
		tokEnv := doJSON(t, engine, http.MethodPost, "/admin/enrollment/tokens", superToken, request)
		if tokEnv.Code != response.CodeOK {
			t.Fatalf("issue token %s: %+v", label, tokEnv)
		}
		plaintext := tokEnv.Data.(map[string]any)["enrollmentToken"].(string)
		if locationID != 0 {
			status, schema := doClientJSON(t, engine, http.MethodPost, "/api/v1/client/enrollment/schema", nil, map[string]any{
				"enrollmentToken": plaintext,
			})
			if status != http.StatusOK || schema.Code != response.CodeOK {
				t.Fatalf("scoped schema: %d %+v", status, schema)
			}
			options := schema.Data.(map[string]any)["locations"].([]any)
			if len(options) != 1 || options[0].(map[string]any)["id"] != float64(locationID) {
				t.Fatalf("scoped schema leaked unrelated locations or omitted the grant: %+v", options)
			}
		}
		payload := map[string]any{
			"enrollmentToken": plaintext,
			"deviceUuid":      devUUID,
			"deviceName":      name,
			"hostname":        name + ".local",
			"clientCore":      "go",
			"clientGui":       "mygo",
			"clientVersion":   "0.1.0-qa",
		}
		if locationID != 0 {
			payload["locationId"] = locationID
		}
		code, regEnv := doClientJSON(t, engine, http.MethodPost, "/api/v1/client/enrollment/register", nil, payload)
		if code != http.StatusOK || regEnv.Code != response.CodeOK {
			t.Fatalf("register %s failed: http=%d env=%+v", name, code, regEnv)
		}
		regData := regEnv.Data.(map[string]any)
		if locationID != 0 && regData["locationId"] != float64(locationID) {
			t.Fatalf("register response omitted bound location: %+v", regData)
		}
		return uint64(regData["deviceId"].(float64)), regData["deviceCredential"].(string)
	}

	devAUUID := "11111111-1111-4111-8111-111111111111"
	devBUUID := "22222222-2222-4222-8222-222222222222"
	devAID, devACred := enrollDevice("qa-dev-a", devAUUID, "研发终端-A", location.ID)
	devBID, devBCred := enrollDevice("qa-dev-b", devBUUID, "研发终端-B", 0)

	// Seed manual OpsAsset ledger records on Device A.
	for _, a := range []map[string]any{
		{"deviceId": devAID, "assetType": "workstation", "uniqueKey": "MANUAL-A-01", "assetName": "财务台账主机A", "model": "长城世恒", "remark": "手工采购备注-禁止覆盖"},
		{"deviceId": devAID, "assetType": "cpu", "uniqueKey": "MANUAL-A-CPU", "assetName": "登记处理器", "model": "Phytium FT-2000/4", "remark": "人工核对"},
	} {
		env := doJSON(t, engine, http.MethodPost, "/admin/opsAsset/edit", superToken, a)
		if env.Code != response.CodeOK {
			t.Fatalf("seed manual asset failed: %+v", env)
		}
	}

	diskNVMe := inventory.DiskInfo{
		DiskKey:       "wwn:eui.0025385a00001001",
		DeviceName:    "nvme0n1",
		Model:         "YMTC PC300-512GB",
		BusType:       "NVMe",
		MediaType:     "NVMe",
		CapacityBytes: 512 << 30,
		Source:        "linux:sysfs_block+udev_db",
		Quality:       inventory.QualityObserved,
	}
	diskSATA := inventory.DiskInfo{
		DiskKey:       "wwn:eui.0025385a00001002",
		DeviceName:    "sda",
		Model:         "Samsung 870 EVO 1TB",
		BusType:       "SATA",
		MediaType:     "SSD",
		CapacityBytes: 1024 << 30,
		Source:        "linux:sysfs_block+udev_db",
		Quality:       inventory.QualityObserved,
	}

	// 1. Baseline snapshot for Device A (testing Idempotency-Key fallback when snapshotId omitted).
	snapA1 := makeSyntheticSnapshot("", "4.19.90-24.ky10.aarch64", 16<<30, (15<<30)+(700<<20), []inventory.DiskInfo{diskNVMe})
	code, env := doClientJSON(t, engine, http.MethodPost, "/api/v1/client/inventory/snapshots", map[string]string{
		"X-Device-UUID":       devAUUID,
		"X-Device-Credential": devACred,
		"Idempotency-Key":     "devA-snap-001",
	}, snapA1)
	if code != http.StatusOK || env.Code != response.CodeOK {
		t.Fatalf("baseline ingest failed: http=%d env=%+v", code, env)
	}
	resA1 := env.Data.(map[string]any)
	if resA1["snapshotId"] != "devA-snap-001" || resA1["isBaseline"] != true || resA1["hasChanges"] != false || resA1["deduplicated"] != false {
		t.Fatalf("unexpected baseline result: %+v", resA1)
	}

	hardware := doJSON(t, engine, http.MethodGet, fmt.Sprintf("/admin/opsHardware/overview?locationId=%d", location.ID), superToken, nil)
	if hardware.Code != response.CodeOK {
		t.Fatalf("hardware filter rejected enrolled location: %+v", hardware)
	}
	rows := hardware.Data.(map[string]any)["list"].([]any)
	if len(rows) != 1 || rows[0].(map[string]any)["deviceId"] != float64(devAID) {
		t.Fatalf("hardware filter did not return only the scoped, enrolled device: %+v", rows)
	}

	// 2. Idempotent retry returns deduplicated=true.
	code, env = doClientJSON(t, engine, http.MethodPost, "/api/v1/client/inventory/snapshots", map[string]string{
		"X-Device-UUID":       devAUUID,
		"X-Device-Credential": devACred,
		"Idempotency-Key":     "devA-snap-001",
	}, snapA1)
	if code != http.StatusOK || env.Data.(map[string]any)["deduplicated"] != true {
		t.Fatalf("expected deduplicated=true on retry, got http=%d env=%+v", code, env)
	}

	// 3. Partial / permission-denied / failed disk collection MUST NOT drop existing items.
	now := time.Now().UTC().Format(time.RFC3339)
	partialSnap := inventory.SnapshotPayload{
		SchemaVersion: inventory.SchemaVersion,
		SnapshotID:    "devA-snap-002-partial",
		CollectedAt:   now,
		Trigger:       "scheduled",
		Completeness:  inventory.CompletenessPartial,
		ClientCore:    "go",
		ClientGUI:     "mygo",
		ClientVersion: "0.1.0-qa",
		Sections: inventory.SnapshotSections{
			OS:  snapA1.Sections.OS,
			CPU: snapA1.Sections.CPU,
			Memory: inventory.SectionPayload[inventory.MemoryInfo]{
				Quality:    inventory.QualityObserved,
				Source:     "linux:proc_meminfo",
				ObservedAt: now,
				Value: &inventory.MemoryInfo{
					OSVisibleBytes:   u64Ptr((15 << 30) + (700 << 20)),
					OSVisibleSource:  "linux:proc_meminfo",
					OSVisibleQuality: inventory.QualityObserved,
					PhysicalQuality:  inventory.QualityPermissionDenied,
					PhysicalError:    "permission denied",
					Modules:          []inventory.MemoryModule{},
				},
			},
			Disks: inventory.SectionPayload[[]inventory.DiskInfo]{
				Quality:    inventory.QualityTransientError,
				Source:     "linux:sysfs_block",
				ObservedAt: now,
				Error:      "transient io error",
			},
		},
	}
	code, env = doClientJSON(t, engine, http.MethodPost, "/api/v1/client/inventory/snapshots", map[string]string{
		"X-Device-UUID":       devAUUID,
		"X-Device-Credential": devACred,
		"Idempotency-Key":     "devA-snap-002-partial",
	}, partialSnap)
	if code != http.StatusOK || env.Data.(map[string]any)["hasChanges"] != false || env.Data.(map[string]any)["removedCount"].(float64) != 0 {
		t.Fatalf("partial snapshot must not produce false removals: http=%d env=%+v", code, env)
	}

	// 4. Real hardware upgrade + disk replacement + kernel upgrade on Device A.
	snapA3 := makeSyntheticSnapshot("devA-snap-003-upgrade", "4.19.90-52.ky10.aarch64", 32<<30, (31<<30)+(600<<20), []inventory.DiskInfo{diskSATA})
	code, env = doClientJSON(t, engine, http.MethodPost, "/api/v1/client/inventory/snapshots", map[string]string{
		"X-Device-UUID":       devAUUID,
		"X-Device-Credential": devACred,
		"Idempotency-Key":     "devA-snap-003-upgrade",
	}, snapA3)
	if code != http.StatusOK {
		t.Fatalf("upgrade snapshot failed: http=%d env=%+v", code, env)
	}
	resA3 := env.Data.(map[string]any)
	if resA3["hasChanges"] != true ||
		int(resA3["addedCount"].(float64)) != 1 ||
		int(resA3["removedCount"].(float64)) != 1 ||
		int(resA3["modifiedCount"].(float64)) != 3 {
		t.Fatalf("expected 1 added, 1 removed, 3 modified (os+mem_os+mem_phys), got %+v", resA3)
	}

	// 5. Re-attach removed NVMe disk on Device A -> verify beforeState="removed", afterState="value".
	snapA4 := makeSyntheticSnapshot("devA-snap-004-reattach", "4.19.90-52.ky10.aarch64", 32<<30, (31<<30)+(600<<20), []inventory.DiskInfo{diskNVMe, diskSATA})
	code, env = doClientJSON(t, engine, http.MethodPost, "/api/v1/client/inventory/snapshots", map[string]string{
		"X-Device-UUID":       devAUUID,
		"X-Device-Credential": devACred,
		"Idempotency-Key":     "devA-snap-004-reattach",
	}, snapA4)
	if code != http.StatusOK {
		t.Fatalf("reattach snapshot failed: http=%d env=%+v", code, env)
	}
	resA4 := env.Data.(map[string]any)
	if int(resA4["addedCount"].(float64)) != 1 || int(resA4["removedCount"].(float64)) != 0 || int(resA4["modifiedCount"].(float64)) != 0 {
		t.Fatalf("expected 1 re-attached disk added, got %+v", resA4)
	}

	// 6. Device B baseline + disk addition (verifies multi-device isolation).
	snapB1 := makeSyntheticSnapshot("devB-snap-001", "5.10.0-uos.x86_64", 16<<30, (15<<30)+(500<<20), []inventory.DiskInfo{diskNVMe})
	code, _ = doClientJSON(t, engine, http.MethodPost, "/api/v1/client/inventory/snapshots", map[string]string{
		"X-Device-UUID":       devBUUID,
		"X-Device-Credential": devBCred,
		"Idempotency-Key":     "devB-snap-001",
	}, snapB1)
	if code != http.StatusOK {
		t.Fatalf("devB baseline failed: http=%d", code)
	}
	// Snapshot identifiers are unique per device, not globally.
	snapB2 := makeSyntheticSnapshot("devA-snap-003-upgrade", "5.10.0-uos.x86_64", 16<<30, (15<<30)+(500<<20), []inventory.DiskInfo{diskNVMe, diskSATA})
	code, _ = doClientJSON(t, engine, http.MethodPost, "/api/v1/client/inventory/snapshots", map[string]string{
		"X-Device-UUID":       devBUUID,
		"X-Device-Credential": devBCred,
		"Idempotency-Key":     snapB2.SnapshotID,
	}, snapB2)
	if code != http.StatusOK {
		t.Fatalf("devB diff snapshot failed: http=%d", code)
	}

	// 7. Validation & Security negative checks on client ingestion endpoint.
	if code, _ := doClientJSON(t, engine, http.MethodPost, "/api/v1/client/inventory/snapshots", map[string]string{
		"X-Device-UUID":       devAUUID,
		"X-Device-Credential": "wrong-cred",
	}, snapA4); code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for bad credential, got %d", code)
	}

	badSchema := snapA4
	badSchema.SchemaVersion = 99
	badSchema.SnapshotID = "bad-schema"
	if code, _ := doClientJSON(t, engine, http.MethodPost, "/api/v1/client/inventory/snapshots", map[string]string{
		"X-Device-UUID":       devAUUID,
		"X-Device-Credential": devACred,
	}, badSchema); code != http.StatusBadRequest {
		t.Fatalf("expected 400 for unsupported schemaVersion, got %d", code)
	}

	missingID := snapA4
	missingID.SnapshotID = ""
	if code, _ := doClientJSON(t, engine, http.MethodPost, "/api/v1/client/inventory/snapshots", map[string]string{
		"X-Device-UUID":       devAUUID,
		"X-Device-Credential": devACred,
	}, missingID); code != http.StatusBadRequest {
		t.Fatalf("expected 400 when snapshotId and Idempotency-Key are both missing, got %d", code)
	}

	if _, env := doClientJSON(t, engine, http.MethodPost, "/api/v1/client/inventory/snapshots", map[string]string{
		"X-Device-UUID":       devAUUID,
		"X-Device-Credential": devACred,
	}, "{malformed-json"); env.Code != response.CodeBadRequest {
		t.Fatalf("expected envelope code 400 for malformed json, got %+v", env)
	}

	// Revoke Device B and verify subsequent snapshot ingestion is rejected with 403.
	revEnv := doJSON(t, engine, http.MethodPost, "/admin/enrollment/devices/revoke", superToken, map[string]any{
		"deviceId": devBID,
		"reason":   "qa-revocation-test",
	})
	if revEnv.Code != response.CodeOK {
		t.Fatalf("revoke device B failed: %+v", revEnv)
	}
	snapBRev := snapB2
	snapBRev.SnapshotID = "devB-after-revoke"
	if code, _ := doClientJSON(t, engine, http.MethodPost, "/api/v1/client/inventory/snapshots", map[string]string{
		"X-Device-UUID":       devBUUID,
		"X-Device-Credential": devBCred,
		"Idempotency-Key":     "devB-after-revoke",
	}, snapBRev); code != http.StatusForbidden {
		t.Fatalf("expected 403 for revoked device ingestion, got %d", code)
	}

	// 8. Admin display API & Casbin RBAC enforcement.
	devAPath := fmt.Sprintf("/admin/opsAsset/deviceInventory?deviceId=%d", devAID)
	devAChangesPath := fmt.Sprintf("/admin/opsAsset/changes?deviceId=%d", devAID)

	if env := doJSON(t, engine, http.MethodGet, devAPath, "", nil); env.Code != response.CodeUnauthorized {
		t.Fatalf("expected 401 unauthenticated deviceInventory, got %+v", env)
	}
	if env := doJSON(t, engine, http.MethodGet, devAChangesPath, "", nil); env.Code != response.CodeUnauthorized {
		t.Fatalf("expected 401 unauthenticated changes, got %+v", env)
	}
	if env := doJSON(t, engine, http.MethodGet, devAPath, opsToken, nil); env.Code != response.CodeForbidden {
		t.Fatalf("expected 403 before RBAC grant for opsinv, got %+v", env)
	}
	if env := doJSON(t, engine, http.MethodGet, devAChangesPath, opsToken, nil); env.Code != response.CodeForbidden {
		t.Fatalf("expected 403 before RBAC grant for opsinv changes, got %+v", env)
	}

	// Grant inventory menu to opsRole and verify opsinv can now read both endpoints.
	grantEnv := doJSON(t, engine, http.MethodPost, "/admin/role/updatePermissions", superToken, map[string]any{
		"id":      opsRole.ID,
		"menuIds": []int64{invMenu.ID},
	})
	if grantEnv.Code != response.CodeOK {
		t.Fatalf("grant inventory menu failed: %+v", grantEnv)
	}

	// Verify invalid deviceId query parameter returns 400.
	if env := doJSON(t, engine, http.MethodGet, "/admin/opsAsset/deviceInventory?deviceId=0", opsToken, nil); env.Code != response.CodeBadRequest {
		t.Fatalf("expected 400 for deviceId=0, got %+v", env)
	}
	if env := doJSON(t, engine, http.MethodGet, "/admin/opsAsset/changes?deviceId=notanumber", opsToken, nil); env.Code != response.CodeBadRequest {
		t.Fatalf("expected 400 for non-numeric deviceId, got %+v", env)
	}

	// Verify Device A inventory view returned to authorized opsinv.
	viewEnv := doJSON(t, engine, http.MethodGet, devAPath, opsToken, nil)
	if viewEnv.Code != response.CodeOK {
		t.Fatalf("deviceInventory after RBAC grant failed: %+v", viewEnv)
	}
	rawView, _ := json.Marshal(viewEnv.Data)
	var view inventory.DeviceInventoryView
	if err := json.Unmarshal(rawView, &view); err != nil {
		t.Fatalf("unmarshal DeviceInventoryView: %v", err)
	}
	if view.LatestSnapshot == nil || view.LatestSnapshot.SnapshotID != "devA-snap-004-reattach" {
		t.Fatalf("unexpected latestSnapshot: %+v", view.LatestSnapshot)
	}
	if len(view.ObservedItems) != 6 {
		t.Fatalf("expected 6 active observed items (os, cpu, mem_os, mem_phys, 2 disks), got %d", len(view.ObservedItems))
	}
	if len(view.ManualAssets) != 2 || view.ManualAssets[0].Remark == "" {
		t.Fatalf("manual OpsAsset ledger must remain intact and strictly separate: %+v", view.ManualAssets)
	}
	if len(view.ChangeBatches) != 2 {
		t.Fatalf("expected 2 change batches for Device A (upgrade + reattach), got %d", len(view.ChangeBatches))
	}
	// Newest batch is reattach with beforeState="removed", afterState="value".
	reattachBatch := view.ChangeBatches[0]
	if reattachBatch.SnapshotID != "devA-snap-004-reattach" || len(reattachBatch.Events) != 1 {
		t.Fatalf("unexpected reattach batch: %+v", reattachBatch)
	}
	if reattachBatch.Events[0].BeforeState != inventory.ValueStateRemoved || reattachBatch.Events[0].AfterState != inventory.ValueStateValue {
		t.Fatalf("expected beforeState=removed afterState=value on reattach, got %+v", reattachBatch.Events[0])
	}

	// Global unscoped changes endpoint returns batches across both Device A and Device B (3 total).
	allChangesEnv := doJSON(t, engine, http.MethodGet, "/admin/opsAsset/changes", opsToken, nil)
	if allChangesEnv.Code != response.CodeOK {
		t.Fatalf("unscoped changes failed: %+v", allChangesEnv)
	}
	allList := allChangesEnv.Data.(map[string]any)["list"].([]any)
	if len(allList) != 3 {
		t.Fatalf("expected 3 total change batches across Device A (2) and Device B (1), got %d", len(allList))
	}

	for _, batch := range allList {
		row := batch.(map[string]any)
		events := row["events"].([]any)
		for _, event := range events {
			if event.(map[string]any)["deviceId"] != row["deviceId"] {
				t.Fatalf("global feed mixed events with a different device using the same snapshot ID: %+v", row)
			}
		}
	}

	scopePath := fmt.Sprintf("/admin/opsAsset/changes?locationId=%d", location.ID)
	scoped := doJSON(t, engine, http.MethodGet, scopePath, opsToken, nil)
	if scoped.Code != response.CodeOK {
		t.Fatalf("location-scoped changes request failed: %+v", scoped)
	}
	scopedList := scoped.Data.(map[string]any)["list"].([]any)
	if len(scopedList) != 2 {
		t.Fatalf("location scope expected two changes from the matching device: %+v", scopedList)
	}
	for _, batch := range scopedList {
		row := batch.(map[string]any)
		if row["deviceId"] != float64(devAID) {
			t.Fatalf("location scope included an unrelated device: %+v", row)
		}
		for _, event := range row["events"].([]any) {
			if event.(map[string]any)["deviceId"] != float64(devAID) {
				t.Fatalf("location scope included an unrelated event sharing the same snapshot ID: %+v", event)
			}
		}
	}
	scopedOut := doJSON(t, engine, http.MethodGet, scopePath+"&name=not-matching-QA", opsToken, nil)
	if scopedOut.Code != response.CodeOK || len(scopedOut.Data.(map[string]any)["list"].([]any)) != 0 {
		t.Fatalf("keyword and location did not intersect: %+v", scopedOut)
	}
	if invalid := doJSON(t, engine, http.MethodGet, "/admin/opsAsset/changes?locationId=bad", opsToken, nil); invalid.Code != response.CodeBadRequest {
		t.Fatalf("invalid location scope should never fall back to global: %+v", invalid)
	}

	// An enrolled device is initially unassigned; only permitted admin requests
	// may bind it to an active department. Filters must not infer ownership.
	dept := system.AdminDept{Name: "Fixture division", Status: system.StatusEnabled}
	if err := gdb.Create(&dept).Error; err != nil {
		t.Fatal(err)
	}
	child := system.AdminDept{Name: "Fixture team", Pid: dept.ID, Status: system.StatusEnabled}
	if err := gdb.Create(&child).Error; err != nil {
		t.Fatal(err)
	}
	for _, row := range []struct {
		id    any
		token string
		code  int
	}{
		{child.ID, opsToken, response.CodeForbidden},
		{-2, superToken, response.CodeBadRequest},
		{99999999, superToken, response.CodeBadRequest},
		{child.ID, superToken, response.CodeOK},
	} {
		got := doJSON(t, engine, http.MethodPost, "/admin/opsDevice/edit", row.token, map[string]any{"id": devAID, "name": "Fixture device A", "locationId": location.ID, "departmentId": row.id})
		if got.Code != row.code {
			t.Fatalf("department assignment id %v expected %v, got %+v", row.id, row.code, got)
		}
	}
	if err := enforcer.ReplaceRolePolicies(opsRole.Key, []string{"POST:/opsDevice/edit"}); err != nil {
		t.Fatal(err)
	}
	setOnly := func(token string, id int64) response.Envelope {
		return doJSON(t, engine, http.MethodPost, "/admin/opsDevice/edit", token, map[string]any{"id": devAID, "departmentId": id, "departmentOnly": true})
	}
	if got := setOnly(opsToken, child.ID); got.Code != response.CodeForbidden {
		t.Fatalf("role without picker grants assigned a department: %+v", got)
	}
	if err := enforcer.ReplaceRolePolicies(opsRole.Key, []string{"POST:/opsDevice/edit", "GET:/dept/option"}); err != nil {
		t.Fatal(err)
	}
	if err := gdb.Model(&system.AdminMember{}).Where("username = ?", "opsinv").Update("dept_id", dept.ID).Error; err != nil {
		t.Fatal(err)
	}
	outside := system.AdminDept{Name: "Outside fixture", Status: system.StatusEnabled}
	if err := gdb.Create(&outside).Error; err != nil {
		t.Fatal(err)
	}
	if got := setOnly(opsToken, outside.ID); got.Code != response.CodeForbidden {
		t.Fatalf("scoped role assigned a hidden department: %+v", got)
	}
	if got := setOnly(opsToken, child.ID); got.Code != response.CodeOK {
		t.Fatalf("scoped role could not set a visible descendant: %+v", got)
	}
	if got := setOnly(superToken, child.ID); got.Code != response.CodeOK {
		t.Fatalf("department-only save failed: %+v", got)
	}
	found := doJSON(t, engine, http.MethodGet, fmt.Sprintf("/admin/opsDevice/view?id=%d", devAID), superToken, nil)
	if found.Code != response.CodeOK || found.Data.(map[string]any)["locationId"] != float64(location.ID) || found.Data.(map[string]any)["name"] != "Fixture device A" {
		t.Fatalf("department-only edit changed unrelated data: %+v", found)
	}
	omitted := doJSON(t, engine, http.MethodPost, "/admin/opsDevice/edit", superToken, map[string]any{"id": devAID, "name": "Fixture device A", "locationId": location.ID})
	if omitted.Code != response.CodeOK {
		t.Fatalf("legacy edit: %+v", omitted)
	}
	device := doJSON(t, engine, http.MethodGet, fmt.Sprintf("/admin/opsDevice/view?id=%d", devAID), superToken, nil)
	if device.Code != response.CodeOK || device.Data.(map[string]any)["departmentId"] != float64(child.ID) {
		t.Fatalf("legacy edit cleared assigned department: %+v", device)
	}
	for path, key := range map[string]string{"/admin/opsDevice/list": "list", "/admin/opsHardware/overview": "list", "/admin/opsAsset/list": "list", "/admin/opsAsset/changes": "list"} {
		result := doJSON(t, engine, http.MethodGet, fmt.Sprintf("%s?departmentId=%d", path, dept.ID), superToken, nil)
		if result.Code != response.CodeOK || len(result.Data.(map[string]any)[key].([]any)) == 0 {
			t.Fatalf("missing department results at %s: %+v", path, result)
		}
		empty := doJSON(t, engine, http.MethodGet, path+"?departmentId=99999999", superToken, nil)
		if empty.Code != response.CodeOK || len(empty.Data.(map[string]any)[key].([]any)) != 0 {
			t.Fatalf("unknown department widened %s: %+v", path, empty)
		}
	}
	deniedDelete := doJSON(t, engine, http.MethodPost, "/admin/dept/delete", superToken, map[string]any{"id": child.ID})
	if deniedDelete.Code != response.CodeBadRequest {
		t.Fatalf("referenced department was deleted: %+v", deniedDelete)
	}
	if err := gdb.Model(&dept).Update("status", 2).Error; err != nil {
		t.Fatal(err)
	}
	invalidAncestor := doJSON(t, engine, http.MethodPost, "/admin/opsDevice/edit", superToken, map[string]any{"id": devAID, "name": "Fixture device A", "departmentId": child.ID})
	if invalidAncestor.Code != response.CodeBadRequest {
		t.Fatalf("disabled ancestor still allows assignment: %+v", invalidAncestor)
	}
	clear := doJSON(t, engine, http.MethodPost, "/admin/opsDevice/edit", superToken, map[string]any{"id": devAID, "name": "Fixture device A", "locationId": location.ID, "departmentId": 0})
	if clear.Code != response.CodeOK {
		t.Fatalf("explicit clear failed: %+v", clear)
	}
	freedDelete := doJSON(t, engine, http.MethodPost, "/admin/dept/delete", superToken, map[string]any{"id": child.ID})
	if freedDelete.Code != response.CodeOK {
		t.Fatalf("unreferenced leaf should be deletable: %+v", freedDelete)
	}

	// Exact asset navigation must not mix records across device leaves or ignore
	// the selected location and keyword. Invalid IDs must not widen the query.
	for _, path := range []string{"/admin/opsHardware/overview", "/admin/opsAsset/changes"} {
		selected := doJSON(t, engine, http.MethodGet, fmt.Sprintf("%s?deviceId=%d&locationId=%d", path, devAID, location.ID), superToken, nil)
		if selected.Code != response.CodeOK {
			t.Fatalf("exact device request failed at %s: %+v", path, selected)
		}
		list := selected.Data.(map[string]any)["list"].([]any)
		if len(list) == 0 {
			t.Fatalf("missing selected device at %s", path)
		}
		for _, entry := range list {
			if entry.(map[string]any)["deviceId"] != float64(devAID) {
				t.Fatalf("exact selection mixed devices at %s: %+v", path, entry)
			}
		}
		empty := doJSON(t, engine, http.MethodGet, fmt.Sprintf("%s?deviceId=%d&locationId=%d&name=definitely-no-matching-assets", path, devAID, location.ID), superToken, nil)
		if empty.Code != response.CodeOK || len(empty.Data.(map[string]any)["list"].([]any)) != 0 {
			t.Fatalf("exact selection ignored keyword at %s: %+v", path, empty)
		}
		bad := doJSON(t, engine, http.MethodGet, path+"?deviceId=invalid", superToken, nil)
		if bad.Code != response.CodeBadRequest {
			t.Fatalf("invalid exact selector widened query at %s: %+v", path, bad)
		}
	}
	// 9. Persistence durability check: reopen temporary SQLite DB and verify state intact.
	reopenedDB, err := db.Open(cfg.Database)
	if err != nil {
		t.Fatalf("reopen sqlite db: %v", err)
	}
	reopenedSvc := inventory.NewService(reopenedDB, nil)
	persisted, err := reopenedSvc.GetDeviceInventory(context.Background(), devAID)
	if err != nil {
		t.Fatalf("GetDeviceInventory after reopen: %v", err)
	}
	if persisted.LatestSnapshot == nil || persisted.LatestSnapshot.SnapshotID != "devA-snap-004-reattach" || len(persisted.ObservedItems) != 6 || len(persisted.ManualAssets) != 2 {
		t.Fatalf("persisted inventory state mismatch after DB reopen: %+v", persisted)
	}
}

// TestCrossBinaryLoopbackInventoryE2E runs the real compiled Go/MyGo client
// and real compiled Rust/CPUI client against a real AuroraOps HTTPS server
// over loopback TLS and Unix domain socket IPC v1, verifying end-to-end
// collection -> snapshot ingestion -> idempotency -> admin inventory display.
func TestCrossBinaryLoopbackInventoryE2E(t *testing.T) {
	goBin := os.Getenv("AURORAOPS_GO_CLIENT_BIN")
	rsBin := os.Getenv("AURORAOPS_RS_CLIENT_BIN")
	if goBin == "" || rsBin == "" {
		t.Skip("set AURORAOPS_GO_CLIENT_BIN and AURORAOPS_RS_CLIENT_BIN to run cross-binary loopback inventory E2E")
	}

	tmpDir := t.TempDir()
	cfg := config.Default()
	cfg.Server.Mode = "test"
	cfg.Server.StaticAdminDir = ""
	cfg.Database.Driver = "sqlite"
	cfg.Database.DSN = filepath.Join(tmpDir, "cross-binary-inv.sqlite")
	cfg.RBAC.ModelPath = ""

	gdb, err := db.Open(cfg.Database)
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range []func(*gorm.DB) error{
		system.AutoMigrate,
		auth.AutoMigrateSessions,
		ops.AutoMigrate,
		enrollment.AutoMigrate,
		inventory.AutoMigrate,
	} {
		if err := m(gdb); err != nil {
			t.Fatal(err)
		}
	}

	enforcer, err := rbac.New(gdb, "", cfg.Database.TablePrefix, cfg.RBAC.SuperRoleKey)
	if err != nil {
		t.Fatal(err)
	}
	sysSvc := system.NewService(gdb, enforcer)
	tunnelMgr := tunnel.NewManager()
	jwtMgr := jwtpkg.NewManager(cfg.JWT.Secret, cfg.JWT.Issuer, cfg.JWT.ExpireHours)

	superRole := system.AdminRole{Name: "Super", Key: "super", Status: system.StatusEnabled}
	gdb.Create(&superRole)
	superHash, _ := password.Hash("super-inv-loopback")
	gdb.Create(&system.AdminMember{Username: "admin", RealName: "Admin", RoleID: superRole.ID, PasswordHash: superHash, Status: system.StatusEnabled})

	enrollSvc := enrollment.NewService(gdb, tunnelMgr, filepath.Join(tmpDir, "srv-imgs"), "AuroraOps-InvLoopback")
	invSvc := inventory.NewService(gdb, enrollSvc)
	engine := router.New(router.Dependencies{
		Config:     cfg,
		JWT:        jwtMgr,
		Enforcer:   enforcer,
		AuthH:      auth.NewHandler(sysSvc, jwtMgr, auth.NewSessionStore(gdb)),
		SysH:       system.NewHandler(sysSvc),
		OpsH:       ops.NewHandler(gdb, tunnelMgr),
		EnrollH:    enrollment.NewHandler(enrollSvc),
		InventoryH: inventory.NewHandler(invSvc),
		Tunnel:     tunnelMgr,
	})

	// Synthetic enterprise Root CA + CA-signed leaf cert for 127.0.0.1.
	caKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	caTmpl := &x509.Certificate{
		SerialNumber:          big.NewInt(10),
		Subject:               pkix.Name{CommonName: "AuroraOps Inventory QA CA"},
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              time.Now().Add(24 * time.Hour),
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
		BasicConstraintsValid: true,
		IsCA:                  true,
	}
	caDER, err := x509.CreateCertificate(rand.Reader, caTmpl, caTmpl, &caKey.PublicKey, caKey)
	if err != nil {
		t.Fatal(err)
	}
	caCert, err := x509.ParseCertificate(caDER)
	if err != nil {
		t.Fatal(err)
	}

	leafKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	leafTmpl := &x509.Certificate{
		SerialNumber: big.NewInt(11),
		Subject:      pkix.Name{CommonName: "127.0.0.1"},
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
		DNSNames:     []string{"localhost"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(24 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	leafDER, err := x509.CreateCertificate(rand.Reader, leafTmpl, caCert, &leafKey.PublicKey, caKey)
	if err != nil {
		t.Fatal(err)
	}

	tlsSrv := httptest.NewUnstartedServer(engine)
	tlsSrv.TLS = &tls.Config{
		MinVersion: tls.VersionTLS12,
		Certificates: []tls.Certificate{{
			Certificate: [][]byte{leafDER, caDER},
			PrivateKey:  leafKey,
		}},
	}
	tlsSrv.StartTLS()
	defer tlsSrv.Close()

	caPath := filepath.Join(tmpDir, "inv-loopback-ca.pem")
	if err := os.WriteFile(caPath, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: caDER}), 0o600); err != nil {
		t.Fatal(err)
	}

	certPool := x509.NewCertPool()
	certPool.AddCert(caCert)
	adminHTTP := &http.Client{
		Transport: &http.Transport{
			TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: certPool},
		},
	}
	adminJWT := loginOverClient(t, adminHTTP, tlsSrv.URL, "admin", "super-inv-loopback")

	issueToken := func(label string) string {
		req, _ := http.NewRequest(http.MethodPost, tlsSrv.URL+"/admin/enrollment/tokens", strings.NewReader(`{"label":"`+label+`","ttlMinutes":15}`))
		req.Header.Set("Authorization", "Bearer "+adminJWT)
		req.Header.Set("Content-Type", "application/json")
		resp, err := adminHTTP.Do(req)
		if err != nil {
			t.Fatalf("issue token: %v", err)
		}
		defer resp.Body.Close()
		var out struct {
			Data struct {
				EnrollmentToken string `json:"enrollmentToken"`
			} `json:"data"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&out)
		if out.Data.EnrollmentToken == "" {
			t.Fatalf("empty enrollment token for %s", label)
		}
		return out.Data.EnrollmentToken
	}

	verifyClientInventory := func(name, bin, expectedCore, expectedGUI string) {
		t.Helper()
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()

		stateDir := filepath.Join(tmpDir, "state-"+name)
		sockPath := filepath.Join(tmpDir, name+"-inv.sock")
		cmd := exec.CommandContext(ctx, bin, "service", "--state-dir", stateDir, "--ipc-addr", sockPath)
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		if err := cmd.Start(); err != nil {
			t.Fatalf("start %s service: %v", name, err)
		}
		defer func() {
			cancel()
			_ = cmd.Wait()
		}()
		waitSocket(t, sockPath)

		tok := issueToken(name)
		enrollResp := callUnixIPC(t, sockPath, "enroll", map[string]any{
			"serverUrl":       tlsSrv.URL,
			"caCertPath":      caPath,
			"enrollmentToken": tok,
			"deviceName":      "inv-" + name + "-node",
			"location":        "QA-Lab",
			"devicePassword":  "InvPass#2026",
			"profileValues":   map[string]any{},
		})
		if !enrollResp.OK {
			t.Fatalf("%s enroll failed: %+v (stderr=%s)", name, enrollResp, stderr.String())
		}
		var pubStatus struct {
			DeviceID uint64 `json:"deviceId"`
		}
		_ = json.Unmarshal(enrollResp.Result, &pubStatus)
		if pubStatus.DeviceID == 0 {
			t.Fatalf("%s enroll returned deviceId=0", name)
		}

		// Seed a manual OpsAsset ledger record for this device to verify strict separation.
		manualBody := fmt.Sprintf(`{"deviceId":%d,"assetType":"workstation","uniqueKey":"MANUAL-%s","assetName":"手工台账-%s","remark":"保留手工备注"}`, pubStatus.DeviceID, name, name)
		mReq, _ := http.NewRequest(http.MethodPost, tlsSrv.URL+"/admin/opsAsset/edit", strings.NewReader(manualBody))
		mReq.Header.Set("Authorization", "Bearer "+adminJWT)
		mReq.Header.Set("Content-Type", "application/json")
		mResp, err := adminHTTP.Do(mReq)
		if err != nil || mResp.StatusCode != http.StatusOK {
			t.Fatalf("%s seed manual asset failed: err=%v", name, err)
		}
		mResp.Body.Close()

		// 1. First report_inventory -> baseline (0 changes).
		snap1ID := name + "-live-snap-01"
		rep1 := callUnixIPC(t, sockPath, "report_inventory", map[string]any{
			"snapshotId": snap1ID,
			"trigger":    "manual",
		})
		if !rep1.OK {
			t.Fatalf("%s report_inventory #1 failed: %+v (stderr=%s)", name, rep1, stderr.String())
		}
		var ing1 inventory.IngestResult
		_ = json.Unmarshal(rep1.Result, &ing1)
		if !ing1.IsBaseline || ing1.Deduplicated || ing1.HasChanges || ing1.SnapshotID != snap1ID {
			t.Fatalf("%s unexpected baseline ingest result: %+v", name, ing1)
		}

		// 2. Duplicate snapshotId retry -> deduplicated=true.
		repDup := callUnixIPC(t, sockPath, "report_inventory", map[string]any{
			"snapshotId": snap1ID,
			"trigger":    "manual",
		})
		if !repDup.OK {
			t.Fatalf("%s report_inventory duplicate failed: %+v", name, repDup)
		}
		var ingDup inventory.IngestResult
		_ = json.Unmarshal(repDup.Result, &ingDup)
		if !ingDup.Deduplicated || !ingDup.IsBaseline {
			t.Fatalf("%s expected deduplicated baseline, got %+v", name, ingDup)
		}

		// 3. Second distinct snapshot on same local host -> 0 spurious diffs.
		snap2ID := name + "-live-snap-02"
		rep2 := callUnixIPC(t, sockPath, "report_inventory", map[string]any{
			"snapshotId": snap2ID,
			"trigger":    "scheduled",
		})
		if !rep2.OK {
			t.Fatalf("%s report_inventory #2 failed: %+v", name, rep2)
		}
		var ing2 inventory.IngestResult
		_ = json.Unmarshal(rep2.Result, &ing2)
		if ing2.IsBaseline || ing2.Deduplicated || ing2.HasChanges {
			t.Fatalf("%s identical live repeat snapshot must not produce spurious changes: %+v", name, ing2)
		}

		// 4. Query Admin Display API and verify observed items, metadata, and manual separation.
		invURL := fmt.Sprintf("%s/admin/opsAsset/deviceInventory?deviceId=%d", tlsSrv.URL, pubStatus.DeviceID)
		vReq, _ := http.NewRequest(http.MethodGet, invURL, nil)
		vReq.Header.Set("Authorization", "Bearer "+adminJWT)
		vResp, err := adminHTTP.Do(vReq)
		if err != nil {
			t.Fatalf("%s query deviceInventory: %v", name, err)
		}
		defer vResp.Body.Close()
		var vEnv struct {
			Code int                           `json:"code"`
			Data inventory.DeviceInventoryView `json:"data"`
		}
		if err := json.NewDecoder(vResp.Body).Decode(&vEnv); err != nil {
			t.Fatalf("%s decode deviceInventory: %v", name, err)
		}
		if vEnv.Code != response.CodeOK || vEnv.Data.LatestSnapshot == nil {
			t.Fatalf("%s invalid deviceInventory response: %+v", name, vEnv)
		}
		ls := vEnv.Data.LatestSnapshot
		if ls.SnapshotID != snap2ID || ls.ClientCore != expectedCore || ls.ClientGUI != expectedGUI || ls.SchemaVersion != inventory.SchemaVersion {
			t.Fatalf("%s unexpected latestSnapshot: %+v", name, ls)
		}
		cats := map[string]inventory.InventoryObservedItem{}
		for _, it := range vEnv.Data.ObservedItems {
			cats[it.Category] = it
		}
		for _, requiredCat := range []string{"os", "cpu", "memory_os"} {
			it, ok := cats[requiredCat]
			if !ok || it.SpecSummary == "" || it.Source == "" || it.Quality != inventory.QualityObserved {
				t.Fatalf("%s missing or incomplete observed category %q: %+v", name, requiredCat, vEnv.Data.ObservedItems)
			}
		}
		if len(vEnv.Data.ManualAssets) != 1 || vEnv.Data.ManualAssets[0].Remark != "保留手工备注" {
			t.Fatalf("%s manual asset ledger was modified or lost: %+v", name, vEnv.Data.ManualAssets)
		}
		if len(vEnv.Data.ChangeBatches) != 0 {
			t.Fatalf("%s expected 0 change batches for identical live host snapshots, got %+v", name, vEnv.Data.ChangeBatches)
		}
	}

	verifyClientInventory("go-mygo", goBin, "go", "mygo")
	verifyClientInventory("rust-cpui", rsBin, "rust", "cpui")
}

func TestInventoryLeastPrivilegeDefaultMenuRBAC(t *testing.T) {
	tmpDir := t.TempDir()
	cfg := config.Default()
	cfg.Server.Mode = "test"
	cfg.Server.StaticAdminDir = ""
	cfg.Database.Driver = "sqlite"
	cfg.Database.DSN = filepath.Join(tmpDir, "inv_split_rbac.sqlite")
	cfg.RBAC.ModelPath = ""

	gdb, err := db.Open(cfg.Database)
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range []func(*gorm.DB) error{
		system.AutoMigrate,
		auth.AutoMigrateSessions,
		ops.AutoMigrate,
		enrollment.AutoMigrate,
		inventory.AutoMigrate,
	} {
		if err := m(gdb); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := system.BootstrapAdmin(context.Background(), gdb, "super", filepath.Join(tmpDir, "admin.json")); err != nil {
		t.Fatal(err)
	}
	if err := system.EnsureInventoryMenus(context.Background(), gdb); err != nil {
		t.Fatal(err)
	}

	enforcer, err := rbac.New(gdb, "", cfg.Database.TablePrefix, cfg.RBAC.SuperRoleKey)
	if err != nil {
		t.Fatal(err)
	}
	sysSvc := system.NewService(gdb, enforcer)
	tunnelMgr := tunnel.NewManager()
	jwtMgr := jwtpkg.NewManager(cfg.JWT.Secret, cfg.JWT.Issuer, cfg.JWT.ExpireHours)

	var hwMenu, snapBtn, changesBtn system.AdminMenu
	gdb.Where("name = ?", "opsHardware").First(&hwMenu)
	gdb.Where("name = ?", "opsInventorySnapshot").First(&snapBtn)
	gdb.Where("name = ?", "opsInventoryChanges").First(&changesBtn)

	hwOnlyRole := system.AdminRole{Name: "HWOnly", Key: "hw_only_http", Status: system.StatusEnabled}
	snapRole := system.AdminRole{Name: "SnapOnly", Key: "snap_only_http", Status: system.StatusEnabled}
	changesRole := system.AdminRole{Name: "ChangesOnly", Key: "changes_only_http", Status: system.StatusEnabled}
	gdb.Create(&hwOnlyRole)
	gdb.Create(&snapRole)
	gdb.Create(&changesRole)

	_ = sysSvc.UpdateRolePermissions(context.Background(), hwOnlyRole.ID, []int64{hwMenu.ID})
	_ = sysSvc.UpdateRolePermissions(context.Background(), snapRole.ID, []int64{hwMenu.ID, snapBtn.ID})
	_ = sysSvc.UpdateRolePermissions(context.Background(), changesRole.ID, []int64{hwMenu.ID, changesBtn.ID})

	pwHash, _ := password.Hash("pass-1234")
	gdb.Create(&system.AdminMember{Username: "hwonly", RealName: "HW Only", RoleID: hwOnlyRole.ID, PasswordHash: pwHash, Status: system.StatusEnabled})
	gdb.Create(&system.AdminMember{Username: "snaponly", RealName: "Snap Only", RoleID: snapRole.ID, PasswordHash: pwHash, Status: system.StatusEnabled})
	gdb.Create(&system.AdminMember{Username: "changesonly", RealName: "Changes Only", RoleID: changesRole.ID, PasswordHash: pwHash, Status: system.StatusEnabled})

	enrollSvc := enrollment.NewService(gdb, tunnelMgr, filepath.Join(tmpDir, "imgs"), "AuroraOps-SplitRBAC")
	invSvc := inventory.NewService(gdb, enrollSvc)
	engine := router.New(router.Dependencies{
		Config:     cfg,
		JWT:        jwtMgr,
		Enforcer:   enforcer,
		AuthH:      auth.NewHandler(sysSvc, jwtMgr, auth.NewSessionStore(gdb)),
		SysH:       system.NewHandler(sysSvc),
		OpsH:       ops.NewHandler(gdb, tunnelMgr),
		EnrollH:    enrollment.NewHandler(enrollSvc),
		InventoryH: inventory.NewHandler(invSvc),
		Tunnel:     tunnelMgr,
	})

	hwTok := login(t, engine, "hwonly", "pass-1234")
	snapTok := login(t, engine, "snaponly", "pass-1234")
	changesTok := login(t, engine, "changesonly", "pass-1234")

	// Hardware-only role gets hardware overview but is default-denied on both inventory routes.
	if env := doJSON(t, engine, http.MethodGet, "/admin/opsHardware/overview", hwTok, nil); env.Code != response.CodeOK {
		t.Fatalf("hwonly overview: %+v", env)
	}
	if env := doJSON(t, engine, http.MethodGet, "/admin/opsAsset/deviceInventory?deviceId=1", hwTok, nil); env.Code != response.CodeForbidden {
		t.Fatalf("hwonly deviceInventory must be 403, got %+v", env)
	}
	if env := doJSON(t, engine, http.MethodGet, "/admin/opsAsset/changes", hwTok, nil); env.Code != response.CodeForbidden {
		t.Fatalf("hwonly changes must be 403, got %+v", env)
	}

	// Snapshot-only role gets deviceInventory, denied on changes and asset writes.
	if env := doJSON(t, engine, http.MethodGet, "/admin/opsAsset/deviceInventory?deviceId=1", snapTok, nil); env.Code != response.CodeOK {
		t.Fatalf("snaponly deviceInventory must be 200, got %+v", env)
	}
	if env := doJSON(t, engine, http.MethodGet, "/admin/opsAsset/changes", snapTok, nil); env.Code != response.CodeForbidden {
		t.Fatalf("snaponly changes must be 403, got %+v", env)
	}
	if env := doJSON(t, engine, http.MethodPost, "/admin/opsAsset/edit", snapTok, map[string]any{"deviceId": 1, "assetType": "cpu", "uniqueKey": "x", "assetName": "x"}); env.Code != response.CodeForbidden {
		t.Fatalf("snaponly asset write must be 403, got %+v", env)
	}

	// Changes-only role gets changes, denied on deviceInventory and asset writes.
	if env := doJSON(t, engine, http.MethodGet, "/admin/opsAsset/changes", changesTok, nil); env.Code != response.CodeOK {
		t.Fatalf("changesonly changes must be 200, got %+v", env)
	}
	if env := doJSON(t, engine, http.MethodGet, "/admin/opsAsset/deviceInventory?deviceId=1", changesTok, nil); env.Code != response.CodeForbidden {
		t.Fatalf("changesonly deviceInventory must be 403, got %+v", env)
	}
}
