package router_test

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"auroraops/internal/module/enrollment"
	"auroraops/internal/module/ops"
	"auroraops/internal/pkg/response"
)

func TestDeviceRenameNameOnly(t *testing.T) {
	handler, _, gdb := setupTestServerWithDB(t, "device_rename_test")

	if err := gdb.AutoMigrate(&enrollment.DeviceEnrollment{}); err != nil {
		t.Fatalf("migrate DeviceEnrollment: %v", err)
	}

	dev := ops.OpsDevice{
		GroupID:       3,
		LocationID:    7,
		DepartmentID:  11,
		Name:          "原始设备名",
		Hostname:      "host-orig",
		IP:            "192.168.10.22",
		MacAddress:    "AA:BB:CC:DD:EE:11",
		DeviceType:    "desktop",
		OsName:        "Kylin Linux Desktop V10",
		Architecture:  "arm64",
		KernelVersion: "5.4.18",
		ClientVersion: "0.1.0",
		Location:      "三楼机房",
		Sort:          5,
		Remark:        "保留备注",
		Status:        ops.StatusEnabled,
	}
	if err := gdb.Create(&dev).Error; err != nil {
		t.Fatalf("seed device: %v", err)
	}

	binding := enrollment.DeviceEnrollment{
		DeviceID:       dev.ID,
		DeviceUUID:     "00000000-0000-4000-8000-000000000099",
		BindingState:   enrollment.BindingEnrolled,
		CredentialHash: "hash-test-rename",
		ProfileVersion: 2,
		EnrolledAt:     time.Now(),
		UpdatedAt:      time.Now(),
	}
	if err := gdb.Create(&binding).Error; err != nil {
		t.Fatalf("seed enrollment: %v", err)
	}

	// Unauthenticated request rejected
	unauth := doJSON(t, handler, http.MethodPost, "/admin/opsDevice/edit", "", map[string]interface{}{
		"id":       dev.ID,
		"name":     "未授权修改",
		"nameOnly": true,
	})
	if unauth.Code != response.CodeUnauthorized {
		t.Fatalf("expected 401 for unauthenticated rename, got %d", unauth.Code)
	}

	// Non-super role without /opsDevice/edit grant rejected
	opsToken := login(t, handler, "opsuser", "ops123")
	denied := doJSON(t, handler, http.MethodPost, "/admin/opsDevice/edit", opsToken, map[string]interface{}{
		"id":       dev.ID,
		"name":     "无权限修改",
		"nameOnly": true,
	})
	if denied.Code != response.CodeForbidden {
		t.Fatalf("expected 403 for opsuser without edit grant, got %d", denied.Code)
	}

	adminToken := login(t, handler, "admin", "super123")

	// Reject missing id
	noID := doJSON(t, handler, http.MethodPost, "/admin/opsDevice/edit", adminToken, map[string]interface{}{
		"name":     "测试名称",
		"nameOnly": true,
	})
	if noID.Code != response.CodeBadRequest {
		t.Fatalf("expected 400 for missing id, got %d", noID.Code)
	}

	// Reject blank name
	blank := doJSON(t, handler, http.MethodPost, "/admin/opsDevice/edit", adminToken, map[string]interface{}{
		"id":       dev.ID,
		"name":     "   \t  ",
		"nameOnly": true,
	})
	if blank.Code != response.CodeBadRequest {
		t.Fatalf("expected 400 for blank name, got %d", blank.Code)
	}

	// Reject > 128 runes
	tooLong := doJSON(t, handler, http.MethodPost, "/admin/opsDevice/edit", adminToken, map[string]interface{}{
		"id":       dev.ID,
		"name":     strings.Repeat("机", 129),
		"nameOnly": true,
	})
	if tooLong.Code != response.CodeBadRequest {
		t.Fatalf("expected 400 for oversized name, got %d", tooLong.Code)
	}

	// Reject unknown device id
	notFound := doJSON(t, handler, http.MethodPost, "/admin/opsDevice/edit", adminToken, map[string]interface{}{
		"id":       999999,
		"name":     "不存在设备",
		"nameOnly": true,
	})
	if notFound.Code != response.CodeNotFound {
		t.Fatalf("expected 404 for unknown device id, got %d", notFound.Code)
	}

	// Valid rename trims whitespace, preserves all other fields, and bumps enrollment profile_version
	okResp := doJSON(t, handler, http.MethodPost, "/admin/opsDevice/edit", adminToken, map[string]interface{}{
		"id":       dev.ID,
		"name":     "  研发中心-1号麒麟终端  ",
		"nameOnly": true,
	})
	if okResp.Code != response.CodeOK {
		t.Fatalf("expected 0 for valid rename, got %d (%s)", okResp.Code, okResp.Message)
	}
	raw, _ := json.Marshal(okResp.Data)
	var data struct {
		ID   uint64 `json:"id"`
		Name string `json:"name"`
	}
	if err := json.Unmarshal(raw, &data); err != nil {
		t.Fatalf("unmarshal rename response: %v", err)
	}
	if data.ID != dev.ID || data.Name != "研发中心-1号麒麟终端" {
		t.Fatalf("unexpected rename response data: %+v", data)
	}

	var refreshed ops.OpsDevice
	if err := gdb.First(&refreshed, dev.ID).Error; err != nil {
		t.Fatalf("reload device: %v", err)
	}
	if refreshed.Name != "研发中心-1号麒麟终端" {
		t.Fatalf("expected updated name, got %q", refreshed.Name)
	}
	if refreshed.GroupID != 3 || refreshed.LocationID != 7 || refreshed.DepartmentID != 11 ||
		refreshed.Hostname != "host-orig" || refreshed.IP != "192.168.10.22" ||
		refreshed.Remark != "保留备注" || refreshed.Status != ops.StatusEnabled {
		t.Fatalf("nameOnly rename clobbered unrelated fields: %+v", refreshed)
	}

	var refreshedBinding enrollment.DeviceEnrollment
	if err := gdb.Where("device_id = ?", dev.ID).First(&refreshedBinding).Error; err != nil {
		t.Fatalf("reload enrollment: %v", err)
	}
	if refreshedBinding.ProfileVersion != 3 {
		t.Fatalf("expected enrollment profile_version bumped to 3, got %d", refreshedBinding.ProfileVersion)
	}
}
