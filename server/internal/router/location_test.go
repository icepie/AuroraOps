package router_test

import (
	"context"
	"fmt"
	"net/http"
	"testing"

	"auroraops/internal/module/ops"
	"auroraops/internal/module/system"
	"auroraops/internal/pkg/response"
)

func TestLocationManagementRBAC(t *testing.T) {
	handler, _, gdb := setupTestServerWithDB(t, "location_rbac")
	if err := system.EnsureLocationMenus(context.Background(), gdb); err != nil {
		t.Fatalf("ensure location menus: %v", err)
	}

	if env := doJSON(t, handler, http.MethodGet, "/admin/opsLocation/list", "", nil); env.Code != response.CodeUnauthorized {
		t.Fatalf("expected 401 unauthenticated, got %+v", env)
	}

	superToken := login(t, handler, "admin", "super123")
	opsToken := login(t, handler, "opsuser", "ops123")

	for _, ep := range []struct{ method, path string }{
		{http.MethodGet, "/admin/opsLocation/list"},
		{http.MethodGet, "/admin/opsLocation/option"},
		{http.MethodPost, "/admin/opsLocation/edit"},
		{http.MethodPost, "/admin/opsLocation/delete"},
	} {
		if env := doJSON(t, handler, ep.method, ep.path, opsToken, map[string]any{"name": "测试园区", "id": 1}); env.Code != response.CodeForbidden {
			t.Fatalf("expected 403 for ungranted %s %s, got %+v", ep.method, ep.path, env)
		}
	}

	var locMenu system.AdminMenu
	if err := gdb.Where("name = ?", "opsLocation").First(&locMenu).Error; err != nil {
		t.Fatalf("find opsLocation menu: %v", err)
	}
	if env := doJSON(t, handler, http.MethodPost, "/admin/role/updatePermissions", superToken, map[string]any{
		"id":      2,
		"menuIds": []int64{locMenu.ID},
	}); env.Code != response.CodeOK {
		t.Fatalf("grant opsLocation menu failed: %+v", env)
	}

	// Read endpoints now succeed; write endpoints remain denied.
	if env := doJSON(t, handler, http.MethodGet, "/admin/opsLocation/list", opsToken, nil); env.Code != response.CodeOK {
		t.Fatalf("expected granted GET /opsLocation/list to succeed, got %+v", env)
	}
	if env := doJSON(t, handler, http.MethodGet, "/admin/opsLocation/option", opsToken, nil); env.Code != response.CodeOK {
		t.Fatalf("expected granted GET /opsLocation/option to succeed, got %+v", env)
	}
	if env := doJSON(t, handler, http.MethodPost, "/admin/opsLocation/edit", opsToken, map[string]any{"name": "未授权创建"}); env.Code != response.CodeForbidden {
		t.Fatalf("expected 403 for POST /opsLocation/edit with read-only grant, got %+v", env)
	}
	if env := doJSON(t, handler, http.MethodPost, "/admin/opsLocation/delete", opsToken, map[string]any{"id": 1}); env.Code != response.CodeForbidden {
		t.Fatalf("expected 403 for POST /opsLocation/delete with read-only grant, got %+v", env)
	}
}

func TestLocationTreeCyclePreventionDeletionChecksAndOpsIntegration(t *testing.T) {
	handler, _, gdb := setupTestServerWithDB(t, "location_tree_integration")
	token := login(t, handler, "admin", "super123")

	createLoc := func(payload map[string]any) uint64 {
		t.Helper()
		env := doJSON(t, handler, http.MethodPost, "/admin/opsLocation/edit", token, payload)
		if env.Code != response.CodeOK {
			t.Fatalf("create location %v failed: %+v", payload, env)
		}
		return uint64(env.Data.(map[string]any)["id"].(float64))
	}

	// 1. Build synthetic 4-level location hierarchy.
	eastCampus := createLoc(map[string]any{"name": "华东园区", "code": "DC-EAST", "type": "campus", "address": "合成路 1 号", "sort": 10})
	buildingA := createLoc(map[string]any{"pid": eastCampus, "name": "A栋", "code": "DC-EAST-A", "type": "building", "sort": 10})
	room3F := createLoc(map[string]any{"pid": buildingA, "name": "3F机房", "code": "DC-EAST-A-3F", "type": "room", "sort": 10})
	rack01 := createLoc(map[string]any{"pid": room3F, "name": "R01机柜", "code": "DC-EAST-A-3F-R01", "type": "rack", "sort": 10})
	northCampus := createLoc(map[string]any{"name": "华北园区", "code": "DC-NORTH", "type": "campus", "sort": 20})

	// 2. Reject invalid type, duplicate code (case-insensitive), missing parent.
	if env := doJSON(t, handler, http.MethodPost, "/admin/opsLocation/edit", token, map[string]any{"name": "异常类型", "type": "planet"}); env.Code != response.CodeBadRequest {
		t.Fatalf("expected 400 for invalid type, got %+v", env)
	}
	if env := doJSON(t, handler, http.MethodPost, "/admin/opsLocation/edit", token, map[string]any{"name": "重复编码", "code": "dc-east"}); env.Code != response.CodeBadRequest {
		t.Fatalf("expected 400 for duplicate code, got %+v", env)
	}
	if env := doJSON(t, handler, http.MethodPost, "/admin/opsLocation/edit", token, map[string]any{"name": "孤儿节点", "pid": 99999}); env.Code != response.CodeBadRequest {
		t.Fatalf("expected 400 for missing parent, got %+v", env)
	}

	// 3. Cycle prevention: self-parent, direct child, deep descendant.
	for _, targetPid := range []uint64{eastCampus, buildingA, rack01} {
		env := doJSON(t, handler, http.MethodPost, "/admin/opsLocation/edit", token, map[string]any{
			"id":   eastCampus,
			"pid":  targetPid,
			"name": "华东园区",
			"code": "DC-EAST",
			"type": "campus",
		})
		if env.Code != response.CodeBadRequest {
			t.Fatalf("expected cycle rejection when moving %d under %d, got %+v", eastCampus, targetPid, env)
		}
	}

	// 4. Valid reparenting updates descendant level, tree, and computed path.
	if env := doJSON(t, handler, http.MethodPost, "/admin/opsLocation/edit", token, map[string]any{
		"id":   buildingA,
		"pid":  northCampus,
		"name": "A栋",
		"code": "DC-EAST-A",
		"type": "building",
		"sort": 10,
	}); env.Code != response.CodeOK {
		t.Fatalf("valid reparent failed: %+v", env)
	}
	viewRack := doJSON(t, handler, http.MethodGet, fmt.Sprintf("/admin/opsLocation/view?id=%d", rack01), token, nil)
	if viewRack.Code != response.CodeOK {
		t.Fatalf("view rack failed: %+v", viewRack)
	}
	rackData := viewRack.Data.(map[string]any)
	if rackData["path"] != "华北园区 / A栋 / 3F机房 / R01机柜" {
		t.Fatalf("unexpected recomputed path after reparent: %v", rackData["path"])
	}
	wantTree := fmt.Sprintf("tr_%d tr_%d tr_%d ", northCampus, buildingA, room3F)
	if rackData["tree"] != wantTree || int(rackData["level"].(float64)) != 4 {
		t.Fatalf("unexpected descendant metadata after reparent: level=%v tree=%q wantTree=%q", rackData["level"], rackData["tree"], wantTree)
	}

	// 5. Max depth guard (8 levels max).
	currParent := rack01 // already level 4
	for lvl := 5; lvl <= 8; lvl++ {
		currParent = createLoc(map[string]any{"pid": currParent, "name": fmt.Sprintf("层级%d", lvl), "type": "area"})
	}
	if env := doJSON(t, handler, http.MethodPost, "/admin/opsLocation/edit", token, map[string]any{
		"pid":  currParent,
		"name": "超出第9级",
	}); env.Code != response.CodeBadRequest {
		t.Fatalf("expected 400 exceeding max depth 8, got %+v", env)
	}

	// Clean up levels 5..8 so rack01 becomes a leaf again for deletion checks.
	var deepRows []ops.OpsLocation
	if err := gdb.Where("level >= ?", 5).Order("level DESC").Find(&deepRows).Error; err != nil {
		t.Fatal(err)
	}
	for _, r := range deepRows {
		if env := doJSON(t, handler, http.MethodPost, "/admin/opsLocation/delete", token, map[string]any{"id": r.ID}); env.Code != response.CodeOK {
			t.Fatalf("cleanup level %d node %d failed: %+v", r.Level, r.ID, env)
		}
	}

	// 6. Status toggle hides disabled subtree from /opsLocation/option.
	if env := doJSON(t, handler, http.MethodPost, "/admin/opsLocation/status", token, map[string]any{"id": eastCampus, "status": 2}); env.Code != response.CodeOK {
		t.Fatalf("disable eastCampus failed: %+v", env)
	}
	optEnv := doJSON(t, handler, http.MethodGet, "/admin/opsLocation/option", token, nil)
	if optEnv.Code != response.CodeOK {
		t.Fatalf("location options failed: %+v", optEnv)
	}
	optList := optEnv.Data.(map[string]any)["list"].([]any)
	if len(optList) != 1 || uint64(optList[0].(map[string]any)["id"].(float64)) != northCampus {
		t.Fatalf("expected only enabled northCampus in options, got %+v", optList)
	}

	// 7. Device & Asset validation + subtree filtering.
	if env := doJSON(t, handler, http.MethodPost, "/admin/opsDevice/edit", token, map[string]any{
		"name":       "bad-loc-dev",
		"locationId": 99999,
	}); env.Code != response.CodeBadRequest {
		t.Fatalf("expected 400 when assigning device to missing location, got %+v", env)
	}
	devRack := doJSON(t, handler, http.MethodPost, "/admin/opsDevice/edit", token, map[string]any{
		"name":       "node-rack-01",
		"hostname":   "rack01.synthetic.test",
		"ip":         "10.10.1.11",
		"locationId": rack01,
	})
	if devRack.Code != response.CodeOK {
		t.Fatalf("create device in rack01 failed: %+v", devRack)
	}
	devRackID := uint64(devRack.Data.(map[string]any)["id"].(float64))

	devNorth := doJSON(t, handler, http.MethodPost, "/admin/opsDevice/edit", token, map[string]any{
		"name":       "node-north-root",
		"ip":         "10.10.1.12",
		"locationId": northCampus,
	})
	if devNorth.Code != response.CodeOK {
		t.Fatalf("create device in northCampus failed: %+v", devNorth)
	}
	devUnassigned := doJSON(t, handler, http.MethodPost, "/admin/opsDevice/edit", token, map[string]any{
		"name": "node-unassigned",
		"ip":   "10.10.1.13",
	})
	if devUnassigned.Code != response.CodeOK {
		t.Fatalf("create unassigned device failed: %+v", devUnassigned)
	}

	// Filtering devices by parent location includes descendants.
	listNorth := doJSON(t, handler, http.MethodGet, fmt.Sprintf("/admin/opsDevice/list?locationId=%d", northCampus), token, nil)
	if listNorth.Code != response.CodeOK {
		t.Fatalf("device list by northCampus failed: %+v", listNorth)
	}
	if int(listNorth.Data.(map[string]any)["totalCount"].(float64)) != 2 {
		t.Fatalf("expected 2 devices in northCampus subtree, got %+v", listNorth.Data)
	}
	listRoom := doJSON(t, handler, http.MethodGet, fmt.Sprintf("/admin/opsDevice/list?locationId=%d", room3F), token, nil)
	if int(listRoom.Data.(map[string]any)["totalCount"].(float64)) != 1 {
		t.Fatalf("expected 1 device in room3F subtree, got %+v", listRoom.Data)
	}
	roomRow := listRoom.Data.(map[string]any)["list"].([]any)[0].(map[string]any)
	if roomRow["locationPath"] != "华北园区 / A栋 / 3F机房 / R01机柜" {
		t.Fatalf("unexpected device locationPath: %v", roomRow["locationPath"])
	}

	// DeviceView includes structured locationPath.
	devView := doJSON(t, handler, http.MethodGet, fmt.Sprintf("/admin/opsDevice/view?id=%d", devRackID), token, nil)
	if devView.Code != response.CodeOK || devView.Data.(map[string]any)["locationPath"] != "华北园区 / A栋 / 3F机房 / R01机柜" {
		t.Fatalf("unexpected device view locationPath: %+v", devView)
	}

	// Hardware overview filters by location subtree and exposes locationPath.
	hwFiltered := doJSON(t, handler, http.MethodGet, fmt.Sprintf("/admin/opsHardware/overview?locationId=%d", room3F), token, nil)
	if hwFiltered.Code != response.CodeOK || int(hwFiltered.Data.(map[string]any)["totalCount"].(float64)) != 1 {
		t.Fatalf("expected 1 hardware row for room3F subtree, got %+v", hwFiltered)
	}

	// 8. Asset creation & location filtering (both device-inherited and direct asset location).
	assetEnv := doJSON(t, handler, http.MethodPost, "/admin/opsAsset/edit", token, map[string]any{
		"deviceId":  devRackID,
		"assetType": "cpu",
		"assetName": "CPU-0",
		"model":     "Synthetic CPU 64C",
	})
	if assetEnv.Code != response.CodeOK {
		t.Fatalf("create device asset failed: %+v", assetEnv)
	}
	standaloneAssetEnv := doJSON(t, handler, http.MethodPost, "/admin/opsAsset/edit", token, map[string]any{
		"locationId": rack01,
		"assetType":  "network",
		"assetName":  "核心交换机-01",
		"model":      "Synthetic Switch 48P",
	})
	if standaloneAssetEnv.Code != response.CodeOK {
		t.Fatalf("create direct location asset failed: %+v", standaloneAssetEnv)
	}
	standaloneAssetID := uint64(standaloneAssetEnv.Data.(map[string]any)["id"].(float64))

	assetList := doJSON(t, handler, http.MethodGet, fmt.Sprintf("/admin/opsAsset/list?locationId=%d", buildingA), token, nil)
	if assetList.Code != response.CodeOK || int(assetList.Data.(map[string]any)["totalCount"].(float64)) != 2 {
		t.Fatalf("expected 2 assets in buildingA subtree (1 via device + 1 direct), got %+v", assetList)
	}

	// 9. Deletion checks: children, devices, assets.
	if env := doJSON(t, handler, http.MethodPost, "/admin/opsLocation/delete", token, map[string]any{"id": room3F}); env.Code != response.CodeBadRequest {
		t.Fatalf("expected deletion blocked when location has children, got %+v", env)
	}
	if env := doJSON(t, handler, http.MethodPost, "/admin/opsLocation/delete", token, map[string]any{"id": rack01}); env.Code != response.CodeBadRequest {
		t.Fatalf("expected deletion blocked when location has devices, got %+v", env)
	}

	// Unassign device from rack01 -> deletion still blocked by direct asset reference.
	if env := doJSON(t, handler, http.MethodPost, "/admin/opsDevice/edit", token, map[string]any{
		"id":         devRackID,
		"name":       "node-rack-01",
		"locationId": 0,
	}); env.Code != response.CodeOK {
		t.Fatalf("clear device location failed: %+v", env)
	}
	if env := doJSON(t, handler, http.MethodPost, "/admin/opsLocation/delete", token, map[string]any{"id": rack01}); env.Code != response.CodeBadRequest {
		t.Fatalf("expected deletion blocked when location has asset reference, got %+v", env)
	}

	// Delete direct asset reference -> deleting leaf location rack01 now succeeds.
	if env := doJSON(t, handler, http.MethodPost, "/admin/opsAsset/delete", token, map[string]any{"id": standaloneAssetID}); env.Code != response.CodeOK {
		t.Fatalf("delete standalone asset failed: %+v", env)
	}
	if env := doJSON(t, handler, http.MethodPost, "/admin/opsLocation/delete", token, map[string]any{"id": rack01}); env.Code != response.CodeOK {
		t.Fatalf("expected clean leaf location delete to succeed, got %+v", env)
	}
	if env := doJSON(t, handler, http.MethodGet, fmt.Sprintf("/admin/opsLocation/view?id=%d", rack01), token, nil); env.Code != response.CodeNotFound {
		t.Fatalf("expected deleted location to return 404, got %+v", env)
	}

	// 10. Legacy orphan row is preserved and flagged as orphan instead of dropped.
	if err := gdb.Create(&ops.OpsLocation{Pid: 88888, Name: "孤立导入节点", Status: ops.StatusEnabled}).Error; err != nil {
		t.Fatal(err)
	}
	treeEnv := doJSON(t, handler, http.MethodGet, "/admin/opsLocation/list", token, nil)
	if treeEnv.Code != response.CodeOK {
		t.Fatalf("location list failed: %+v", treeEnv)
	}
	foundOrphan := false
	for _, item := range treeEnv.Data.(map[string]any)["list"].([]any) {
		node := item.(map[string]any)
		if node["name"] == "孤立导入节点" && node["orphan"] == true {
			foundOrphan = true
		}
	}
	if !foundOrphan {
		t.Fatalf("expected legacy orphan location to be preserved with orphan=true: %+v", treeEnv.Data)
	}
}
