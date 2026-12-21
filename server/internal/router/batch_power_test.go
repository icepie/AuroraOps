package router_test

import (
	"encoding/json"
	"net/http"
	"testing"

	"auroraops/internal/module/ops"
	"auroraops/internal/pkg/response"
)

func TestBatchPowerRBACAndExecution(t *testing.T) {
	handler, _, gdb := setupTestServerWithDB(t, "batch_power_test")

	d1 := ops.OpsDevice{
		Name:       "node-wol",
		Hostname:   "node-wol",
		IP:         "127.0.0.1",
		MacAddress: "AA:BB:CC:DD:EE:01",
		Status:     ops.StatusEnabled,
	}
	d2 := ops.OpsDevice{
		Name:     "node-no-mac",
		Hostname: "node-no-mac",
		IP:       "127.0.0.1",
		Status:   ops.StatusEnabled,
	}
	if err := gdb.Create(&d1).Error; err != nil {
		t.Fatalf("seed d1: %v", err)
	}
	if err := gdb.Create(&d2).Error; err != nil {
		t.Fatalf("seed d2: %v", err)
	}

	// Unauthenticated request rejected
	unauth := doJSON(t, handler, http.MethodPost, "/admin/opsDevice/batchPower", "", map[string]interface{}{
		"action": "wol",
		"ids":    []uint64{d1.ID},
	})
	if unauth.Code != response.CodeUnauthorized {
		t.Fatalf("expected 401 for unauthenticated batchPower, got %d", unauth.Code)
	}

	// Unauthorized non-super role rejected by Casbin RBAC
	opsToken := login(t, handler, "opsuser", "ops123")
	denied := doJSON(t, handler, http.MethodPost, "/admin/opsDevice/batchPower", opsToken, map[string]interface{}{
		"action": "wol",
		"ids":    []uint64{d1.ID},
	})
	if denied.Code != response.CodeForbidden {
		t.Fatalf("expected 403 for opsuser without batchPower grant, got %d", denied.Code)
	}

	adminToken := login(t, handler, "admin", "super123")

	// Reject unsupported action
	badAction := doJSON(t, handler, http.MethodPost, "/admin/opsDevice/batchPower", adminToken, map[string]interface{}{
		"action": "format_disk",
		"ids":    []uint64{d1.ID},
	})
	if badAction.Code != response.CodeBadRequest {
		t.Fatalf("expected 400 for invalid action, got %d", badAction.Code)
	}

	// Reject empty / zero IDs
	badIDs := doJSON(t, handler, http.MethodPost, "/admin/opsDevice/batchPower", adminToken, map[string]interface{}{
		"action": "wol",
		"ids":    []uint64{0},
	})
	if badIDs.Code != response.CodeBadRequest {
		t.Fatalf("expected 400 for zero IDs, got %d", badIDs.Code)
	}

	// Reject >100 unique IDs
	tooMany := make([]uint64, 101)
	for i := range tooMany {
		tooMany[i] = uint64(i + 1)
	}
	overLimit := doJSON(t, handler, http.MethodPost, "/admin/opsDevice/batchPower", adminToken, map[string]interface{}{
		"action": "wol",
		"ids":    tooMany,
	})
	if overLimit.Code != response.CodeBadRequest {
		t.Fatalf("expected 400 for >100 IDs, got %d", overLimit.Code)
	}

	// WOL with mixed valid MAC, missing MAC, and non-existent device ID (with duplicate deduplication)
	wolResp := doJSON(t, handler, http.MethodPost, "/admin/opsDevice/batchPower", adminToken, map[string]interface{}{
		"action": "wol",
		"ids":    []uint64{d1.ID, d1.ID, d2.ID, 999999},
	})
	if wolResp.Code != response.CodeOK {
		t.Fatalf("expected 0 for wol batchPower, got %d (%s)", wolResp.Code, wolResp.Message)
	}
	raw, _ := json.Marshal(wolResp.Data)
	var parsed struct {
		Action    string `json:"action"`
		Total     int    `json:"total"`
		Succeeded int    `json:"succeeded"`
		Failed    int    `json:"failed"`
		Results   []struct {
			DeviceID uint64 `json:"deviceId"`
			OK       bool   `json:"ok"`
			Code     string `json:"code"`
		} `json:"results"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatalf("unmarshal wol response: %v", err)
	}
	if parsed.Total != 3 || parsed.Succeeded != 1 || parsed.Failed != 2 {
		t.Fatalf("unexpected wol summary: %+v", parsed)
	}
	if parsed.Results[0].Code != "sent" || parsed.Results[1].Code != "wol_failed" || parsed.Results[2].Code != "not_found" {
		t.Fatalf("unexpected per-device codes: %+v", parsed.Results)
	}

	// Reboot on offline device reports offline honestly (never forges success)
	rebootResp := doJSON(t, handler, http.MethodPost, "/admin/opsDevice/batchPower", adminToken, map[string]interface{}{
		"action": "reboot",
		"ids":    []uint64{d1.ID},
	})
	if rebootResp.Code != response.CodeOK {
		t.Fatalf("expected 0 for reboot batchPower, got %d", rebootResp.Code)
	}
	raw2, _ := json.Marshal(rebootResp.Data)
	if err := json.Unmarshal(raw2, &parsed); err != nil {
		t.Fatalf("unmarshal reboot response: %v", err)
	}
	if parsed.Succeeded != 0 || parsed.Failed != 1 || parsed.Results[0].Code != "offline" {
		t.Fatalf("expected honest offline report for reboot, got %+v", parsed)
	}
}
