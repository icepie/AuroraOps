package ops

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"

	"auroraops/internal/pkg/agentproto"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

type HardwareSummaryDTO struct {
	DeviceTotal               int64            `json:"deviceTotal"`
	OnlineCount               int64            `json:"onlineCount"`
	CollectedCount            int64            `json:"collectedCount"`
	CompleteCount             int64            `json:"completeCount"`
	PartialCount              int64            `json:"partialCount"`
	UncollectedCount          int64            `json:"uncollectedCount"`
	EnrolledDeviceCount       int64            `json:"enrolledDeviceCount"`
	UnenrolledDeviceCount     int64            `json:"unenrolledDeviceCount"`
	StandaloneAssetCount      int64            `json:"standaloneAssetCount"`
	RegisteredPeripheralCount int64            `json:"registeredPeripheralCount"`
	TotalPhysicalCores        int64            `json:"totalPhysicalCores"`
	TotalLogicalCores         int64            `json:"totalLogicalCores"`
	TotalMemoryBytes          uint64           `json:"totalMemoryBytes"`
	TotalDiskBytes            uint64           `json:"totalDiskBytes"`
	TotalGPUCount             int64            `json:"totalGpuCount"`
	USBStorageCount           int64            `json:"usbStorageCount"`
	PrinterCount              int64            `json:"printerCount"`
	OpticalDriveCount         int64            `json:"opticalDriveCount"`
	USBDeviceCount            int64            `json:"usbDeviceCount"`
	UnackedChangeCount        int64            `json:"unackedChangeCount"`
	ManualAssetCount          int64            `json:"manualAssetCount"`
	ExpiringWarrantyCount     int64            `json:"expiringWarrantyCount"`
	ExpiredWarrantyCount      int64            `json:"expiredWarrantyCount"`
	ArchDistribution          map[string]int64 `json:"archDistribution"`
	LifecycleDistribution     map[string]int64 `json:"lifecycleDistribution"`
	AssetTypeDistribution     map[string]int64 `json:"assetTypeDistribution"`
}

func (h *Handler) HardwareSummary(c *gin.Context) {
	ctx := c.Request.Context()
	q := h.db.WithContext(ctx).Model(&OpsDevice{})
	deptIDs, ok := h.departmentFilter(c)
	if !ok {
		return
	}
	if deptIDs != nil {
		q = q.Where("department_id IN ?", deptIDs)
	}
	var locIDs []uint64
	if raw := strings.TrimSpace(c.Query("deviceId")); raw != "" && raw != "0" {
		id, err := strconv.ParseUint(raw, 10, 64)
		if err != nil || id == 0 {
			response.Fail(c, response.CodeBadRequest, "无效的设备ID")
			return
		}
		q = q.Where("id = ?", id)
	}
	if kw := strings.TrimSpace(c.Query("name")); kw != "" {
		q = q.Where("name LIKE ? OR hostname LIKE ? OR ip LIKE ?", "%"+kw+"%", "%"+kw+"%", "%"+kw+"%")
	}
	if lid := strings.TrimSpace(c.Query("locationId")); lid != "" && lid != "0" {
		locID, err := strconv.ParseUint(lid, 10, 64)
		if err != nil || locID == 0 {
			response.Fail(c, response.CodeBadRequest, "无效的位置ID")
			return
		}
		var err2 error
		locIDs, err2 = h.locationSubtreeIDs(ctx, locID)
		if err2 != nil {
			response.Fail(c, response.CodeInternal, err2.Error())
			return
		}
		q = q.Where("location_id IN ?", locIDs)
	}

	var devices []OpsDevice
	if err := q.Find(&devices).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}

	out := HardwareSummaryDTO{
		DeviceTotal:           int64(len(devices)),
		ArchDistribution:      map[string]int64{},
		LifecycleDistribution: map[string]int64{},
		AssetTypeDistribution: map[string]int64{},
	}
	devIDs := make([]uint64, 0, len(devices))
	for _, d := range devices {
		devIDs = append(devIDs, d.ID)
		if h.onlineStatus(d.ID, d.HeartbeatAt) {
			out.OnlineCount++
		}
		arch := strings.TrimSpace(d.Architecture)
		if arch == "" {
			arch = "unknown"
		}
		out.ArchDistribution[arch]++
	}

	if len(devIDs) > 0 && h.db.WithContext(ctx).Migrator().HasTable("aurora_inventory_snapshot") {
		type snapRow struct {
			DeviceID     uint64 `gorm:"column:device_id"`
			Completeness string `gorm:"column:completeness"`
		}
		var snaps []snapRow
		_ = h.db.WithContext(ctx).
			Table("aurora_inventory_snapshot").
			Select("device_id, completeness").
			Where("id IN (SELECT MAX(id) FROM aurora_inventory_snapshot WHERE device_id IN ? GROUP BY device_id)", devIDs).
			Find(&snaps).Error
		for _, s := range snaps {
			out.CollectedCount++
			if s.Completeness == "complete" {
				out.CompleteCount++
			} else {
				out.PartialCount++
			}
		}
		out.UncollectedCount = out.DeviceTotal - out.CollectedCount
	} else {
		out.UncollectedCount = out.DeviceTotal
	}

	if len(devIDs) > 0 && h.db.WithContext(ctx).Migrator().HasTable("aurora_inventory_item") {
		type obsItem struct {
			DeviceID       uint64 `gorm:"column:device_id"`
			Category       string `gorm:"column:category"`
			AttributesJSON string `gorm:"column:attributes_json"`
		}
		var items []obsItem
		_ = h.db.WithContext(ctx).
			Table("aurora_inventory_item").
			Select("device_id, category, attributes_json").
			Where("device_id IN ? AND state = ?", devIDs, "active").
			Find(&items).Error

		physMemByDev := map[uint64]uint64{}
		osMemByDev := map[uint64]uint64{}
		for _, it := range items {
			var attrs map[string]any
			_ = json.Unmarshal([]byte(it.AttributesJSON), &attrs)
			switch it.Category {
			case "cpu":
				out.TotalPhysicalCores += jsonInt64(attrs["physicalCores"])
				out.TotalLogicalCores += jsonInt64(attrs["logicalCores"])
			case "memory_physical":
				physMemByDev[it.DeviceID] = jsonUint64(attrs["bytes"])
			case "memory_os":
				osMemByDev[it.DeviceID] = jsonUint64(attrs["bytes"])
			case "disk":
				out.TotalDiskBytes += jsonUint64(attrs["capacityBytes"])
			case "gpu":
				out.TotalGPUCount++
			case "usb_storage":
				out.USBStorageCount++
			case "printer":
				if isVirt, _ := attrs["isVirtual"].(bool); !isVirt {
					out.PrinterCount++
				}
			case "optical_drive":
				out.OpticalDriveCount++
			case "usb_device":
				out.USBDeviceCount++
			}
		}
		for _, id := range devIDs {
			if b := physMemByDev[id]; b > 0 {
				out.TotalMemoryBytes += b
			} else if b := osMemByDev[id]; b > 0 {
				out.TotalMemoryBytes += b
			}
		}
	}

	if len(devIDs) > 0 && h.db.WithContext(ctx).Migrator().HasTable("aurora_inventory_change") {
		_ = h.db.WithContext(ctx).
			Table("aurora_inventory_change").
			Where("device_id IN ? AND (ack_status = '' OR ack_status = 'unacked')", devIDs).
			Count(&out.UnackedChangeCount).Error
	}

	// Count scoped manual assets & warranty alerts.
	assetQ := h.db.WithContext(ctx).Model(&OpsAsset{}).Where("status = ?", StatusEnabled)
	if deptIDs != nil {
		if len(devIDs) > 0 {
			assetQ = assetQ.Where("department_id IN ? OR device_id IN ?", deptIDs, devIDs)
		} else {
			assetQ = assetQ.Where("department_id IN ?", deptIDs)
		}
	}
	if raw := strings.TrimSpace(c.Query("deviceId")); raw != "" && raw != "0" {
		assetQ = assetQ.Where("device_id = ?", raw)
	} else if len(locIDs) > 0 {
		if len(devIDs) > 0 {
			assetQ = assetQ.Where("location_id IN ? OR device_id IN ?", locIDs, devIDs)
		} else {
			assetQ = assetQ.Where("location_id IN ?", locIDs)
		}
	}
	var manualAssets []OpsAsset
	if err := assetQ.Select("id, device_id, asset_type, is_primary, observed_item_key, lifecycle_status, warranty_expire_at").Find(&manualAssets).Error; err == nil {
		out.ManualAssetCount = int64(len(manualAssets))
		devSet := make(map[uint64]struct{}, len(devIDs))
		for _, id := range devIDs {
			devSet[id] = struct{}{}
		}
		enrolledSet := make(map[uint64]struct{})
		today := time.Now().Format("2006-01-02")
		soon := time.Now().AddDate(0, 0, 30).Format("2006-01-02")
		for _, a := range manualAssets {
			lc := NormalizeLifecycleStatus(a.LifecycleStatus)
			out.LifecycleDistribution[lc]++
			at := strings.TrimSpace(a.AssetType)
			if at == "" {
				at = "other"
			}
			out.AssetTypeDistribution[at]++
			if isPrimaryHostAsset(a) {
				if _, ok := devSet[a.DeviceID]; ok {
					enrolledSet[a.DeviceID] = struct{}{}
				}
			} else {
				out.StandaloneAssetCount++
				if strings.TrimSpace(a.ObservedItemKey) != "" {
					out.RegisteredPeripheralCount++
				}
			}
			exp := strings.TrimSpace(a.WarrantyExpireAt)
			if len(exp) < 10 {
				continue
			}
			exp = exp[:10]
			if exp < today {
				out.ExpiredWarrantyCount++
			} else if exp <= soon {
				out.ExpiringWarrantyCount++
			}
		}
		out.EnrolledDeviceCount = int64(len(enrolledSet))
		out.UnenrolledDeviceCount = out.DeviceTotal - out.EnrolledDeviceCount
		if out.UnenrolledDeviceCount < 0 {
			out.UnenrolledDeviceCount = 0
		}
	} else {
		out.UnenrolledDeviceCount = out.DeviceTotal
	}

	response.OK(c, out)
}

type batchCollectReq struct {
	IDs []uint64 `json:"ids"`
}

type batchCollectItemResult struct {
	DeviceID      uint64 `json:"deviceId"`
	DeviceName    string `json:"deviceName"`
	OK            bool   `json:"ok"`
	Code          string `json:"code"`
	Message       string `json:"message"`
	SnapshotID    string `json:"snapshotId,omitempty"`
	Completeness  string `json:"completeness,omitempty"`
	HasChanges    bool   `json:"hasChanges,omitempty"`
	ChangeSummary string `json:"changeSummary,omitempty"`
}

// BatchCollectInventory triggers on-demand hardware & peripheral inventory collection via agent RPC.
func (h *Handler) BatchCollectInventory(c *gin.Context) {
	var req batchCollectReq
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "请求参数格式无效")
		return
	}
	seen := make(map[uint64]struct{}, len(req.IDs))
	uniqueIDs := make([]uint64, 0, len(req.IDs))
	for _, id := range req.IDs {
		if id == 0 {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		uniqueIDs = append(uniqueIDs, id)
	}
	if len(uniqueIDs) == 0 {
		response.Fail(c, response.CodeBadRequest, "请至少选择一台有效设备")
		return
	}
	if len(uniqueIDs) > 100 {
		response.Fail(c, response.CodeBadRequest, "单次批量采集最多支持 100 台设备")
		return
	}

	ctx := c.Request.Context()
	q := h.db.WithContext(ctx).Model(&OpsDevice{}).Where("id IN ?", uniqueIDs)
	if deptIDs, ok := h.departmentFilter(c); !ok {
		return
	} else if deptIDs != nil {
		q = q.Where("department_id IN ?", deptIDs)
	}

	var devices []OpsDevice
	if err := q.Find(&devices).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	byID := make(map[uint64]OpsDevice, len(devices))
	for _, d := range devices {
		byID[d.ID] = d
	}

	results := make([]batchCollectItemResult, len(uniqueIDs))
	sem := make(chan struct{}, batchWorkerLimit())
	var wg sync.WaitGroup

	for idx, id := range uniqueIDs {
		d, exists := byID[id]
		if !exists {
			results[idx] = batchCollectItemResult{
				DeviceID: id,
				OK:       false,
				Code:     "not_found",
				Message:  "设备不存在或不在当前账号权限范围内",
			}
			continue
		}
		wg.Add(1)
		go func(pos int, dev OpsDevice) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()

			if h.tunnel == nil || !h.tunnel.HasAgentChannel(dev.ID) {
				results[pos] = batchCollectItemResult{
					DeviceID:   dev.ID,
					DeviceName: dev.Name,
					OK:         false,
					Code:       "offline",
					Message:    "设备当前未建立在线通道，无法主动采集",
				}
				return
			}
			rpcCtx, cancel := context.WithTimeout(ctx, 25*time.Second)
			resp, err := h.tunnel.SendRPC(rpcCtx, dev.ID, agentproto.Frame{
				Type:   agentproto.FrameCollectInventory,
				Action: "admin_refresh",
			})
			cancel()
			if err != nil {
				results[pos] = batchCollectItemResult{
					DeviceID:   dev.ID,
					DeviceName: dev.Name,
					OK:         false,
					Code:       "rpc_failed",
					Message:    err.Error(),
				}
				return
			}
			if resp.Error != "" {
				results[pos] = batchCollectItemResult{
					DeviceID:   dev.ID,
					DeviceName: dev.Name,
					OK:         false,
					Code:       "error",
					Message:    resp.Error,
				}
				return
			}
			var out struct {
				SnapshotID    string `json:"snapshotId"`
				Completeness  string `json:"completeness"`
				HasChanges    bool   `json:"hasChanges"`
				ChangeSummary string `json:"changeSummary"`
			}
			_ = json.Unmarshal(resp.Payload, &out)
			msg := "已完成硬件与外设采集"
			if out.HasChanges && out.ChangeSummary != "" {
				msg = "采集完成（检测到变更：" + out.ChangeSummary + "）"
			}
			results[pos] = batchCollectItemResult{
				DeviceID:      dev.ID,
				DeviceName:    dev.Name,
				OK:            true,
				Code:          "ok",
				Message:       msg,
				SnapshotID:    out.SnapshotID,
				Completeness:  out.Completeness,
				HasChanges:    out.HasChanges,
				ChangeSummary: out.ChangeSummary,
			}
		}(idx, d)
	}
	wg.Wait()

	succeeded := 0
	for _, r := range results {
		if r.OK {
			succeeded++
		}
	}
	response.OK(c, gin.H{
		"total":     len(results),
		"succeeded": succeeded,
		"failed":    len(results) - succeeded,
		"results":   results,
	})
}

func jsonInt64(v any) int64 {
	switch n := v.(type) {
	case float64:
		return int64(n)
	case int64:
		return n
	case int:
		return int64(n)
	default:
		return 0
	}
}

func jsonUint64(v any) uint64 {
	switch n := v.(type) {
	case float64:
		if n < 0 {
			return 0
		}
		return uint64(n)
	case uint64:
		return n
	case int64:
		if n < 0 {
			return 0
		}
		return uint64(n)
	default:
		return 0
	}
}

func formatPeripheralsSummary(optical, printers, usbStorage, usbOther int) (string, int) {
	total := optical + printers + usbStorage + usbOther
	if total == 0 {
		return "", 0
	}
	parts := make([]string, 0, 4)
	if usbStorage > 0 {
		parts = append(parts, fmt.Sprintf("移动存储×%d", usbStorage))
	}
	if printers > 0 {
		parts = append(parts, fmt.Sprintf("打印机×%d", printers))
	}
	if optical > 0 {
		parts = append(parts, fmt.Sprintf("光驱×%d", optical))
	}
	if usbOther > 0 {
		parts = append(parts, fmt.Sprintf("USB×%d", usbOther))
	}
	return strings.Join(parts, " · "), total
}
