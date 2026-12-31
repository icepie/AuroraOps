package ops

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

// NormalizeLifecycleStatus returns a canonical lifecycle status, defaulting to in_use.
func NormalizeLifecycleStatus(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case LifecycleIdle:
		return LifecycleIdle
	case LifecycleMaintenance:
		return LifecycleMaintenance
	case LifecycleLoaned:
		return LifecycleLoaned
	case LifecycleRetired:
		return LifecycleRetired
	default:
		return LifecycleInUse
	}
}

// UnifiedAssetRow represents a single row in the "one-device-one-record" unified
// asset ledger, merging managed devices (with their primary OpsAsset and live
// observed hardware summary) and standalone/attached OpsAsset records.
type UnifiedAssetRow struct {
	RowKey             string     `json:"rowKey"`
	RecordKind         string     `json:"recordKind"` // device | standalone
	Enrolled           bool       `json:"enrolled"`
	AssetID            uint64     `json:"assetId"`
	AssetCode          string     `json:"assetCode"`
	AssetName          string     `json:"assetName"`
	AssetType          string     `json:"assetType"`
	LifecycleStatus    string     `json:"lifecycleStatus"`
	IsPrimary          bool       `json:"isPrimary"`
	ObservedItemKey    string     `json:"observedItemKey,omitempty"`
	Brand              string     `json:"brand"`
	Model              string     `json:"model"`
	SerialNo           string     `json:"serialNo"`
	Specification      string     `json:"specification"`
	Custodian          string     `json:"custodian"`
	Supplier           string     `json:"supplier"`
	PurchasePrice      float64    `json:"purchasePrice"`
	PurchaseDate       string     `json:"purchaseDate"`
	WarrantyExpireAt   string     `json:"warrantyExpireAt"`
	Source             string     `json:"source"`
	Remark             string     `json:"remark"`
	DeviceID           uint64     `json:"deviceId"`
	DeviceName         string     `json:"deviceName"`
	Hostname           string     `json:"hostname"`
	IP                 string     `json:"ip"`
	Online             *bool      `json:"online,omitempty"`
	OsName             string     `json:"osName"`
	Architecture       string     `json:"architecture"`
	DepartmentID       int64      `json:"departmentId"`
	LocationID         uint64     `json:"locationId"`
	LocationName       string     `json:"locationName"`
	LocationPath       string     `json:"locationPath"`
	CPU                string     `json:"cpu"`
	GPU                string     `json:"gpu"`
	Memory             string     `json:"memory"`
	Disk               string     `json:"disk"`
	PeripheralsSummary string     `json:"peripheralsSummary"`
	PeripheralCount    int        `json:"peripheralCount"`
	Completeness       string     `json:"completeness"`
	LastCollectedAt    *time.Time `json:"lastCollectedAt"`
	UnackedChangeCount int64      `json:"unackedChangeCount"`
	AttachedAssetCount int        `json:"attachedAssetCount"`
	UpdatedAt          time.Time  `json:"updatedAt"`
}

func isPrimaryHostAsset(a OpsAsset) bool {
	if a.DeviceID == 0 {
		return false
	}
	if a.IsPrimary {
		return true
	}
	return strings.EqualFold(strings.TrimSpace(a.AssetType), "host") && strings.TrimSpace(a.ObservedItemKey) == ""
}

func matchesWarrantyFilter(expireAt, filter string) bool {
	if filter == "" || filter == "all" {
		return true
	}
	exp := strings.TrimSpace(expireAt)
	if len(exp) < 10 {
		return filter == "none"
	}
	exp = exp[:10]
	today := time.Now().Format("2006-01-02")
	soon := time.Now().AddDate(0, 0, 30).Format("2006-01-02")
	switch filter {
	case "expired":
		return exp < today
	case "expiring_30d":
		return exp >= today && exp <= soon
	case "warning":
		return exp <= soon
	case "valid":
		return exp > soon
	default:
		return true
	}
}

// AssetUnifiedList serves GET /opsAsset/unified.
func (h *Handler) AssetUnifiedList(c *gin.Context) {
	page, pageSize := parsePage(c)
	ctx := c.Request.Context()

	deptIDs, ok := h.departmentFilter(c)
	if !ok {
		return
	}

	var locIDs []uint64
	if lid := strings.TrimSpace(c.Query("locationId")); lid != "" && lid != "0" {
		locID, err := strconv.ParseUint(lid, 10, 64)
		if err != nil || locID == 0 {
			response.Fail(c, response.CodeBadRequest, "无效的位置ID")
			return
		}
		locIDs, err = h.locationSubtreeIDs(ctx, locID)
		if err != nil {
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
	}

	var exactDeviceID uint64
	if raw := strings.TrimSpace(c.Query("deviceId")); raw != "" && raw != "0" {
		id, err := strconv.ParseUint(raw, 10, 64)
		if err != nil || id == 0 {
			response.Fail(c, response.CodeBadRequest, "无效的设备ID")
			return
		}
		exactDeviceID = id
	}

	recordKind := strings.ToLower(strings.TrimSpace(c.Query("recordKind")))
	if recordKind == "" {
		recordKind = "all"
	}
	lifecycleFilter := strings.ToLower(strings.TrimSpace(c.Query("lifecycleStatus")))
	assetTypeFilter := strings.ToLower(strings.TrimSpace(c.Query("assetType")))
	warrantyFilter := strings.ToLower(strings.TrimSpace(c.Query("warrantyStatus")))
	keyword := strings.ToLower(strings.TrimSpace(c.Query("keyword")))
	if keyword == "" {
		keyword = strings.ToLower(strings.TrimSpace(c.Query("name")))
	}
	onlineOnly := c.Query("onlineOnly") == "1" || strings.EqualFold(c.Query("onlineOnly"), "true")
	hasUnacked := c.Query("hasUnacked") == "1" || strings.EqualFold(c.Query("hasUnacked"), "true")
	hasPeripherals := c.Query("hasPeripherals") == "1" || strings.EqualFold(c.Query("hasPeripherals"), "true")

	// 1. Load scoped devices.
	devQ := h.db.WithContext(ctx).Model(&OpsDevice{})
	if deptIDs != nil {
		devQ = devQ.Where("department_id IN ?", deptIDs)
	}
	if len(locIDs) > 0 {
		devQ = devQ.Where("location_id IN ?", locIDs)
	}
	if exactDeviceID > 0 {
		devQ = devQ.Where("id = ?", exactDeviceID)
	}
	var devices []OpsDevice
	if err := devQ.Order("sort ASC, id DESC").Find(&devices).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	devByID := make(map[uint64]OpsDevice, len(devices))
	devIDs := make([]uint64, 0, len(devices))
	for _, d := range devices {
		devByID[d.ID] = d
		devIDs = append(devIDs, d.ID)
	}

	// 2. Load scoped assets.
	assetQ := h.db.WithContext(ctx).Model(&OpsAsset{}).Where("status = ?", StatusEnabled)
	if deptIDs != nil {
		if len(devIDs) > 0 {
			assetQ = assetQ.Where("department_id IN ? OR device_id IN ?", deptIDs, devIDs)
		} else {
			assetQ = assetQ.Where("department_id IN ?", deptIDs)
		}
	}
	if exactDeviceID > 0 {
		assetQ = assetQ.Where("device_id = ?", exactDeviceID)
	} else if len(locIDs) > 0 {
		if len(devIDs) > 0 {
			assetQ = assetQ.Where("location_id IN ? OR device_id IN ?", locIDs, devIDs)
		} else {
			assetQ = assetQ.Where("location_id IN ?", locIDs)
		}
	}
	var allAssets []OpsAsset
	if err := assetQ.Order("sort ASC, id DESC").Find(&allAssets).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}

	// Split primary host assets vs standalone/attached assets.
	primaryByDevice := make(map[uint64]OpsAsset)
	attachedCountByDevice := make(map[uint64]int)
	standaloneAssets := make([]OpsAsset, 0)
	for _, a := range allAssets {
		if isPrimaryHostAsset(a) {
			if prev, exists := primaryByDevice[a.DeviceID]; !exists || (!prev.IsPrimary && a.IsPrimary) {
				primaryByDevice[a.DeviceID] = a
				continue
			}
		}
		if a.DeviceID > 0 {
			attachedCountByDevice[a.DeviceID]++
		}
		standaloneAssets = append(standaloneAssets, a)
	}

	// 3. Load observed hardware summaries for scoped devices.
	type obsRow struct {
		DeviceID       uint64 `gorm:"column:device_id"`
		Category       string `gorm:"column:category"`
		DisplayName    string `gorm:"column:display_name"`
		SpecSummary    string `gorm:"column:spec_summary"`
		AttributesJSON string `gorm:"column:attributes_json"`
	}
	type snapRow struct {
		DeviceID     uint64    `gorm:"column:device_id"`
		Completeness string    `gorm:"column:completeness"`
		CollectedAt  time.Time `gorm:"column:collected_at"`
	}
	type unackedRow struct {
		DeviceID uint64 `gorm:"column:device_id"`
		Cnt      int64  `gorm:"column:cnt"`
	}
	obsByDevice := make(map[uint64][]obsRow)
	snapByDevice := make(map[uint64]snapRow)
	unackedByDevice := make(map[uint64]int64)
	if len(devIDs) > 0 {
		if h.db.WithContext(ctx).Migrator().HasTable("aurora_inventory_item") {
			var obs []obsRow
			_ = h.db.WithContext(ctx).
				Table("aurora_inventory_item").
				Select("device_id, category, display_name, spec_summary, attributes_json").
				Where("device_id IN ? AND state = ?", devIDs, "active").
				Order("category ASC, id ASC").
				Find(&obs).Error
			for _, o := range obs {
				obsByDevice[o.DeviceID] = append(obsByDevice[o.DeviceID], o)
			}
		}
		if h.db.WithContext(ctx).Migrator().HasTable("aurora_inventory_snapshot") {
			var snaps []snapRow
			_ = h.db.WithContext(ctx).
				Table("aurora_inventory_snapshot").
				Select("device_id, completeness, collected_at").
				Where("id IN (SELECT MAX(id) FROM aurora_inventory_snapshot WHERE device_id IN ? GROUP BY device_id)", devIDs).
				Find(&snaps).Error
			for _, sn := range snaps {
				snapByDevice[sn.DeviceID] = sn
			}
		}
		if h.db.WithContext(ctx).Migrator().HasTable("aurora_inventory_change") {
			var unacked []unackedRow
			_ = h.db.WithContext(ctx).
				Table("aurora_inventory_change").
				Select("device_id, COUNT(*) AS cnt").
				Where("device_id IN ? AND (ack_status = '' OR ack_status = 'unacked')", devIDs).
				Group("device_id").
				Find(&unacked).Error
			for _, u := range unacked {
				unackedByDevice[u.DeviceID] = u.Cnt
			}
		}
	}

	// Ensure names for referenced devices outside current device list (for standalone attached assets).
	extraDevNames := make(map[uint64]string)
	missingDevIDs := make([]uint64, 0)
	for _, a := range standaloneAssets {
		if a.DeviceID > 0 {
			if _, ok := devByID[a.DeviceID]; !ok {
				missingDevIDs = append(missingDevIDs, a.DeviceID)
			}
		}
	}
	if len(missingDevIDs) > 0 {
		var extras []OpsDevice
		if err := h.db.WithContext(ctx).Select("id, name, hostname").Where("id IN ?", missingDevIDs).Find(&extras).Error; err == nil {
			for _, d := range extras {
				if strings.TrimSpace(d.Name) != "" {
					extraDevNames[d.ID] = d.Name
				} else {
					extraDevNames[d.ID] = d.Hostname
				}
			}
		}
	}

	locMeta := h.loadLocationMeta(ctx)
	rows := make([]UnifiedAssetRow, 0, len(devices)+len(standaloneAssets))

	// Build managed device rows.
	if recordKind != "standalone" {
		for _, d := range devices {
			prim, enrolled := primaryByDevice[d.ID]
			if recordKind == "unenrolled" && enrolled {
				continue
			}

			online := h.onlineStatus(d.ID, d.HeartbeatAt)
			var obsCPU, obsGPU, obsMemPhys, obsMemOS, obsDisk, obsBrand, obsModel, obsSerial string
			var cntOpt, cntPrt, cntUSBStore, cntUSBOther int
			for _, item := range obsByDevice[d.ID] {
				spec := strings.TrimSpace(item.SpecSummary)
				if spec == "" {
					spec = strings.TrimSpace(item.DisplayName)
				}
				switch item.Category {
				case "cpu":
					obsCPU = appendSummary(obsCPU, spec)
				case "gpu":
					obsGPU = appendSummary(obsGPU, spec)
				case "memory_physical":
					obsMemPhys = appendSummary(obsMemPhys, spec)
				case "memory_os":
					obsMemOS = appendSummary(obsMemOS, spec)
				case "disk":
					obsDisk = appendSummary(obsDisk, spec)
				case "motherboard":
					var attrs map[string]any
					if json.Unmarshal([]byte(item.AttributesJSON), &attrs) == nil {
						if v := firstNonEmptyString(attrs, "systemVendor", "boardVendor"); v != "" && obsBrand == "" {
							obsBrand = v
						}
						if v := firstNonEmptyString(attrs, "systemProduct", "boardName"); v != "" && obsModel == "" {
							obsModel = v
						}
						if v := firstNonEmptyString(attrs, "systemSerial", "boardSerial"); v != "" && obsSerial == "" {
							obsSerial = v
						}
					}
				case "optical_drive":
					cntOpt++
				case "printer":
					if !strings.Contains(item.AttributesJSON, `"isVirtual":true`) {
						cntPrt++
					}
				case "usb_storage":
					cntUSBStore++
				case "usb_device":
					cntUSBOther++
				}
			}
			obsMem := obsMemPhys
			if obsMem == "" {
				obsMem = obsMemOS
			}
			periphSummary, periphCount := formatPeripheralsSummary(cntOpt, cntPrt, cntUSBStore, cntUSBOther)

			effLocID := d.LocationID
			if enrolled && prim.LocationID > 0 {
				effLocID = prim.LocationID
			}
			lm := locMeta[effLocID]
			effDeptID := d.DepartmentID
			if enrolled && prim.DepartmentID > 0 {
				effDeptID = prim.DepartmentID
			}
			devName := strings.TrimSpace(d.Name)
			if devName == "" {
				devName = strings.TrimSpace(d.Hostname)
			}
			if devName == "" {
				devName = fmt.Sprintf("设备 #%d", d.ID)
			}

			row := UnifiedAssetRow{
				RowKey:             fmt.Sprintf("dev-%d", d.ID),
				RecordKind:         "device",
				Enrolled:           enrolled,
				AssetType:          "host",
				LifecycleStatus:    LifecycleInUse,
				IsPrimary:          true,
				AssetName:          devName,
				Brand:              obsBrand,
				Model:              obsModel,
				SerialNo:           obsSerial,
				Source:             "discovered",
				DeviceID:           d.ID,
				DeviceName:         devName,
				Hostname:           d.Hostname,
				IP:                 d.IP,
				Online:             &online,
				OsName:             d.OsName,
				Architecture:       d.Architecture,
				DepartmentID:       effDeptID,
				LocationID:         effLocID,
				LocationName:       lm.Name,
				LocationPath:       lm.Path,
				CPU:                obsCPU,
				GPU:                obsGPU,
				Memory:             obsMem,
				Disk:               obsDisk,
				PeripheralsSummary: periphSummary,
				PeripheralCount:    periphCount,
				UnackedChangeCount: unackedByDevice[d.ID],
				AttachedAssetCount: attachedCountByDevice[d.ID],
				UpdatedAt:          d.UpdatedAt,
			}
			if sn, ok := snapByDevice[d.ID]; ok {
				row.Completeness = sn.Completeness
				ts := sn.CollectedAt
				row.LastCollectedAt = &ts
			}
			if enrolled {
				row.AssetID = prim.ID
				row.AssetCode = prim.AssetCode
				if strings.TrimSpace(prim.AssetName) != "" {
					row.AssetName = prim.AssetName
				}
				if strings.TrimSpace(prim.AssetType) != "" {
					row.AssetType = prim.AssetType
				}
				row.LifecycleStatus = NormalizeLifecycleStatus(prim.LifecycleStatus)
				if strings.TrimSpace(prim.Brand) != "" {
					row.Brand = prim.Brand
				}
				if strings.TrimSpace(prim.Model) != "" {
					row.Model = prim.Model
				}
				if strings.TrimSpace(prim.SerialNo) != "" {
					row.SerialNo = prim.SerialNo
				}
				row.Specification = prim.Specification
				row.Custodian = prim.Custodian
				row.Supplier = prim.Supplier
				row.PurchasePrice = prim.PurchasePrice
				row.PurchaseDate = prim.PurchaseDate
				row.WarrantyExpireAt = prim.WarrantyExpireAt
				row.Source = prim.Source
				row.Remark = prim.Remark
				if prim.UpdatedAt.After(row.UpdatedAt) {
					row.UpdatedAt = prim.UpdatedAt
				}
			}

			if !matchUnifiedRowFilters(row, lifecycleFilter, assetTypeFilter, warrantyFilter, keyword, onlineOnly, hasUnacked, hasPeripherals) {
				continue
			}
			rows = append(rows, row)
		}
	}

	// Build standalone / attached asset rows.
	if recordKind == "all" || recordKind == "standalone" {
		for _, a := range standaloneAssets {
			effLocID := a.LocationID
			devName := extraDevNames[a.DeviceID]
			var devIP, devHostname string
			if d, ok := devByID[a.DeviceID]; ok {
				devName = strings.TrimSpace(d.Name)
				if devName == "" {
					devName = d.Hostname
				}
				devIP = d.IP
				devHostname = d.Hostname
				if effLocID == 0 {
					effLocID = d.LocationID
				}
			}
			lm := locMeta[effLocID]
			row := UnifiedAssetRow{
				RowKey:           fmt.Sprintf("asset-%d", a.ID),
				RecordKind:       "standalone",
				Enrolled:         true,
				AssetID:          a.ID,
				AssetCode:        a.AssetCode,
				AssetName:        a.AssetName,
				AssetType:        a.AssetType,
				LifecycleStatus:  NormalizeLifecycleStatus(a.LifecycleStatus),
				IsPrimary:        false,
				ObservedItemKey:  a.ObservedItemKey,
				Brand:            a.Brand,
				Model:            a.Model,
				SerialNo:         a.SerialNo,
				Specification:    a.Specification,
				Custodian:        a.Custodian,
				Supplier:         a.Supplier,
				PurchasePrice:    a.PurchasePrice,
				PurchaseDate:     a.PurchaseDate,
				WarrantyExpireAt: a.WarrantyExpireAt,
				Source:           a.Source,
				Remark:           a.Remark,
				DeviceID:         a.DeviceID,
				DeviceName:       devName,
				Hostname:         devHostname,
				IP:               devIP,
				DepartmentID:     a.DepartmentID,
				LocationID:       effLocID,
				LocationName:     lm.Name,
				LocationPath:     lm.Path,
				UpdatedAt:        a.UpdatedAt,
			}
			if !matchUnifiedRowFilters(row, lifecycleFilter, assetTypeFilter, warrantyFilter, keyword, onlineOnly, hasUnacked, hasPeripherals) {
				continue
			}
			rows = append(rows, row)
		}
	}

	sort.SliceStable(rows, func(i, j int) bool {
		// Unenrolled devices first when browsing unenrolled; otherwise devices before standalone, then newest.
		if rows[i].RecordKind != rows[j].RecordKind {
			return rows[i].RecordKind == "device"
		}
		if rows[i].RecordKind == "device" && rows[i].Enrolled != rows[j].Enrolled {
			return !rows[i].Enrolled
		}
		return rows[i].UpdatedAt.After(rows[j].UpdatedAt)
	})

	total := int64(len(rows))
	start := (page - 1) * pageSize
	if start >= len(rows) {
		response.OK(c, response.NewPageData([]UnifiedAssetRow{}, page, pageSize, total))
		return
	}
	end := start + pageSize
	if end > len(rows) {
		end = len(rows)
	}
	response.OK(c, response.NewPageData(rows[start:end], page, pageSize, total))
}

func matchUnifiedRowFilters(
	row UnifiedAssetRow,
	lifecycleFilter, assetTypeFilter, warrantyFilter, keyword string,
	onlineOnly, hasUnacked, hasPeripherals bool,
) bool {
	if lifecycleFilter != "" && lifecycleFilter != "all" && row.LifecycleStatus != lifecycleFilter {
		return false
	}
	if assetTypeFilter != "" && assetTypeFilter != "all" && !strings.EqualFold(row.AssetType, assetTypeFilter) {
		return false
	}
	if !matchesWarrantyFilter(row.WarrantyExpireAt, warrantyFilter) {
		return false
	}
	if onlineOnly && (row.Online == nil || !*row.Online) {
		return false
	}
	if hasUnacked && row.UnackedChangeCount == 0 {
		return false
	}
	if hasPeripherals && row.PeripheralCount == 0 {
		return false
	}
	if keyword != "" {
		hay := strings.ToLower(strings.Join([]string{
			row.AssetCode, row.AssetName, row.DeviceName, row.Hostname, row.IP,
			row.Brand, row.Model, row.SerialNo, row.Custodian, row.Supplier,
			row.Specification, row.CPU, row.GPU, row.Memory, row.Disk, row.LocationPath, row.Remark,
		}, " "))
		if !strings.Contains(hay, keyword) {
			return false
		}
	}
	return true
}

func firstNonEmptyString(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if v, ok := m[k].(string); ok {
			if s := strings.TrimSpace(v); s != "" {
				return s
			}
		}
	}
	return ""
}

type enrollDevicesReq struct {
	DeviceIDs       []uint64 `json:"deviceIds"`
	CodePrefix      string   `json:"codePrefix"`
	Custodian       string   `json:"custodian"`
	LifecycleStatus string   `json:"lifecycleStatus"`
}

type enrollDeviceItemResult struct {
	DeviceID   uint64 `json:"deviceId"`
	DeviceName string `json:"deviceName"`
	AssetID    uint64 `json:"assetId,omitempty"`
	AssetCode  string `json:"assetCode,omitempty"`
	Status     string `json:"status"` // created | skipped | not_found
	Message    string `json:"message"`
}

// AssetEnrollDevices serves POST /opsAsset/enrollDevices.
// Idempotently creates primary OpsAsset records for managed devices, auto-populating
// brand/model/serial/specs from the latest observed hardware snapshot.
func (h *Handler) AssetEnrollDevices(c *gin.Context) {
	var req enrollDevicesReq
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "请求参数格式无效")
		return
	}
	prefix := strings.TrimSpace(req.CodePrefix)
	if prefix == "" {
		prefix = "AST-"
	}
	lifecycle := NormalizeLifecycleStatus(req.LifecycleStatus)
	custodian := strings.TrimSpace(req.Custodian)

	ctx := c.Request.Context()
	deptIDs, ok := h.departmentFilter(c)
	if !ok {
		return
	}

	seen := map[uint64]struct{}{}
	uniqueIDs := make([]uint64, 0, len(req.DeviceIDs))
	for _, id := range req.DeviceIDs {
		if id == 0 {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		uniqueIDs = append(uniqueIDs, id)
	}

	devQ := h.db.WithContext(ctx).Model(&OpsDevice{})
	if deptIDs != nil {
		devQ = devQ.Where("department_id IN ?", deptIDs)
	}
	if len(uniqueIDs) > 0 {
		devQ = devQ.Where("id IN ?", uniqueIDs)
	}
	var devices []OpsDevice
	if err := devQ.Order("id ASC").Find(&devices).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	if len(uniqueIDs) == 0 && len(devices) == 0 {
		response.OK(c, gin.H{"total": 0, "created": 0, "skipped": 0, "items": []enrollDeviceItemResult{}})
		return
	}
	byID := make(map[uint64]OpsDevice, len(devices))
	targetIDs := make([]uint64, 0, len(devices))
	for _, d := range devices {
		byID[d.ID] = d
		targetIDs = append(targetIDs, d.ID)
	}
	if len(uniqueIDs) == 0 {
		uniqueIDs = targetIDs
	}

	// Load existing primary host assets for target devices.
	existingPrimary := make(map[uint64]OpsAsset)
	if len(targetIDs) > 0 {
		var existing []OpsAsset
		_ = h.db.WithContext(ctx).
			Where("device_id IN ? AND status = ?", targetIDs, StatusEnabled).
			Find(&existing).Error
		for _, a := range existing {
			if isPrimaryHostAsset(a) {
				existingPrimary[a.DeviceID] = a
			}
		}
	}

	obsMeta := h.loadDeviceEnrollHardwareMeta(ctx, targetIDs)

	results := make([]enrollDeviceItemResult, 0, len(uniqueIDs))
	created := 0
	skipped := 0
	now := time.Now().UTC()

	for _, id := range uniqueIDs {
		d, exists := byID[id]
		if !exists {
			results = append(results, enrollDeviceItemResult{
				DeviceID: id,
				Status:   "not_found",
				Message:  "设备不存在或不在当前部门权限范围内",
			})
			continue
		}
		devName := strings.TrimSpace(d.Name)
		if devName == "" {
			devName = strings.TrimSpace(d.Hostname)
		}
		if devName == "" {
			devName = fmt.Sprintf("设备 #%d", d.ID)
		}
		if prev, has := existingPrimary[d.ID]; has {
			skipped++
			results = append(results, enrollDeviceItemResult{
				DeviceID:   d.ID,
				DeviceName: devName,
				AssetID:    prev.ID,
				AssetCode:  prev.AssetCode,
				Status:     "skipped",
				Message:    "该终端已存在主资产档案",
			})
			continue
		}

		meta := obsMeta[d.ID]
		asset := OpsAsset{
			DeviceID:        d.ID,
			DepartmentID:    d.DepartmentID,
			LocationID:      d.LocationID,
			AssetCode:       fmt.Sprintf("%s%04d", prefix, d.ID),
			AssetType:       "host",
			UniqueKey:       fmt.Sprintf("device:%d", d.ID),
			AssetName:       devName,
			Brand:           meta.Brand,
			Model:           meta.Model,
			SerialNo:        meta.SerialNo,
			Specification:   meta.Spec,
			Custodian:       custodian,
			LifecycleStatus: lifecycle,
			IsPrimary:       true,
			Source:          "discovered",
			LastSeenAt:      &now,
			Status:          StatusEnabled,
		}
		if err := h.db.WithContext(ctx).Create(&asset).Error; err != nil {
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
		created++
		results = append(results, enrollDeviceItemResult{
			DeviceID:   d.ID,
			DeviceName: devName,
			AssetID:    asset.ID,
			AssetCode:  asset.AssetCode,
			Status:     "created",
			Message:    "已自动建档",
		})
	}

	response.OK(c, gin.H{
		"total":   len(results),
		"created": created,
		"skipped": skipped,
		"items":   results,
	})
}

type deviceEnrollMeta struct {
	Brand    string
	Model    string
	SerialNo string
	Spec     string
}

func (h *Handler) loadDeviceEnrollHardwareMeta(ctx context.Context, devIDs []uint64) map[uint64]deviceEnrollMeta {
	out := make(map[uint64]deviceEnrollMeta, len(devIDs))
	if len(devIDs) == 0 || !h.db.WithContext(ctx).Migrator().HasTable("aurora_inventory_item") {
		return out
	}
	type obsRow struct {
		DeviceID       uint64 `gorm:"column:device_id"`
		Category       string `gorm:"column:category"`
		DisplayName    string `gorm:"column:display_name"`
		SpecSummary    string `gorm:"column:spec_summary"`
		AttributesJSON string `gorm:"column:attributes_json"`
	}
	var rows []obsRow
	_ = h.db.WithContext(ctx).
		Table("aurora_inventory_item").
		Select("device_id, category, display_name, spec_summary, attributes_json").
		Where("device_id IN ? AND state = ? AND category IN ?", devIDs, "active", []string{"motherboard", "cpu", "memory_physical", "memory_os", "disk", "gpu"}).
		Find(&rows).Error

	type acc struct {
		brand, model, serial string
		cpu, memPhys, memOS, disk, gpu string
	}
	byDev := make(map[uint64]*acc, len(devIDs))
	for _, r := range rows {
		a := byDev[r.DeviceID]
		if a == nil {
			a = &acc{}
			byDev[r.DeviceID] = a
		}
		spec := strings.TrimSpace(r.SpecSummary)
		if spec == "" {
			spec = strings.TrimSpace(r.DisplayName)
		}
		switch r.Category {
		case "motherboard":
			var attrs map[string]any
			if json.Unmarshal([]byte(r.AttributesJSON), &attrs) == nil {
				if a.brand == "" {
					a.brand = firstNonEmptyString(attrs, "systemVendor", "boardVendor")
				}
				if a.model == "" {
					a.model = firstNonEmptyString(attrs, "systemProduct", "boardName")
				}
				if a.serial == "" {
					a.serial = firstNonEmptyString(attrs, "systemSerial", "boardSerial")
				}
			}
		case "cpu":
			a.cpu = appendSummary(a.cpu, spec)
		case "memory_physical":
			a.memPhys = appendSummary(a.memPhys, spec)
		case "memory_os":
			a.memOS = appendSummary(a.memOS, spec)
		case "disk":
			a.disk = appendSummary(a.disk, spec)
		case "gpu":
			a.gpu = appendSummary(a.gpu, spec)
		}
	}
	for id, a := range byDev {
		parts := make([]string, 0, 4)
		if a.cpu != "" {
			parts = append(parts, "CPU: "+a.cpu)
		}
		mem := a.memPhys
		if mem == "" {
			mem = a.memOS
		}
		if mem != "" {
			parts = append(parts, "内存: "+mem)
		}
		if a.disk != "" {
			parts = append(parts, "磁盘: "+a.disk)
		}
		if a.gpu != "" {
			parts = append(parts, "显卡: "+a.gpu)
		}
		out[id] = deviceEnrollMeta{
			Brand:    a.brand,
			Model:    a.model,
			SerialNo: a.serial,
			Spec:     strings.Join(parts, " | "),
		}
	}
	return out
}

type enrollItemReq struct {
	DeviceID        uint64 `json:"deviceId"`
	ItemKey         string `json:"itemKey"`
	AssetCode       string `json:"assetCode"`
	AssetName       string `json:"assetName"`
	Custodian       string `json:"custodian"`
	LifecycleStatus string `json:"lifecycleStatus"`
	Remark          string `json:"remark"`
	Transfer        bool   `json:"transfer"`
}

// AssetEnrollObservedItem serves POST /opsAsset/enrollItem.
// Promotes a discovered peripheral or component into a tracked OpsAsset record.
func (h *Handler) AssetEnrollObservedItem(c *gin.Context) {
	var req enrollItemReq
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "请求参数格式无效")
		return
	}
	req.ItemKey = strings.TrimSpace(req.ItemKey)
	if req.DeviceID == 0 || req.ItemKey == "" {
		response.Fail(c, response.CodeBadRequest, "必须指定所属设备与观测项标识")
		return
	}

	ctx := c.Request.Context()
	deptIDs, ok := h.departmentFilter(c)
	if !ok {
		return
	}

	var dev OpsDevice
	devQ := h.db.WithContext(ctx).Model(&OpsDevice{}).Where("id = ?", req.DeviceID)
	if deptIDs != nil {
		devQ = devQ.Where("department_id IN ?", deptIDs)
	}
	if err := devQ.First(&dev).Error; err != nil {
		response.Fail(c, response.CodeNotFound, "设备不存在或无权操作")
		return
	}

	// Prevent duplicate enrollment for the same (device_id, observed_item_key).
	var existing OpsAsset
	if err := h.db.WithContext(ctx).
		Where("device_id = ? AND observed_item_key = ? AND status = ?", dev.ID, req.ItemKey, StatusEnabled).
		First(&existing).Error; err == nil {
		response.OK(c, gin.H{"id": existing.ID, "assetCode": existing.AssetCode, "created": false})
		return
	}

	type obsItem struct {
		Category       string `gorm:"column:category"`
		DisplayName    string `gorm:"column:display_name"`
		SpecSummary    string `gorm:"column:spec_summary"`
		AttributesJSON string `gorm:"column:attributes_json"`
	}
	var item obsItem
	if err := h.db.WithContext(ctx).
		Table("aurora_inventory_item").
		Select("category, display_name, spec_summary, attributes_json").
		Where("device_id = ? AND item_key = ? AND state = ?", dev.ID, req.ItemKey, "active").
		First(&item).Error; err != nil {
		response.Fail(c, response.CodeNotFound, "未找到对应的硬件/外设观测项")
		return
	}

	var attrs map[string]any
	_ = json.Unmarshal([]byte(item.AttributesJSON), &attrs)

	assetType := mapObservedCategoryToAssetType(item.Category)
	name := strings.TrimSpace(req.AssetName)
	if name == "" {
		name = strings.TrimSpace(item.DisplayName)
	}
	if name == "" {
		name = req.ItemKey
	}
	brand := firstNonEmptyString(attrs, "manufacturer", "vendor", "boardVendor")
	model := firstNonEmptyString(attrs, "model", "product", "driverName")
	serial := firstNonEmptyString(attrs, "serialNo", "boardSerial")

	// Cross-device ownership conflict check: prevent duplicate OpsAsset rows when
	// the same physical peripheral (by serial or stable hardware key) is moved from another host.
	var otherAsset OpsAsset
	otherFound := false
	if serial != "" {
		if err := h.db.WithContext(ctx).
			Where("device_id <> ? AND status = ? AND LOWER(serial_no) = ?", dev.ID, StatusEnabled, strings.ToLower(serial)).
			First(&otherAsset).Error; err == nil {
			otherFound = true
		}
	}
	if !otherFound && isStablePeripheralKey(req.ItemKey, serial) {
		if err := h.db.WithContext(ctx).
			Where("device_id <> ? AND status = ? AND LOWER(observed_item_key) = ?", dev.ID, StatusEnabled, strings.ToLower(req.ItemKey)).
			First(&otherAsset).Error; err == nil {
			otherFound = true
		}
	}
	if otherFound {
		prevDevName := fmt.Sprintf("#%d", otherAsset.DeviceID)
		if otherAsset.DeviceID > 0 {
			var prevDev OpsDevice
			if err := h.db.WithContext(ctx).Select("id, name, hostname").First(&prevDev, otherAsset.DeviceID).Error; err == nil {
				if strings.TrimSpace(prevDev.Name) != "" {
					prevDevName = strings.TrimSpace(prevDev.Name)
				} else if strings.TrimSpace(prevDev.Hostname) != "" {
					prevDevName = strings.TrimSpace(prevDev.Hostname)
				}
			}
		}
		if !req.Transfer {
			response.OK(c, gin.H{
				"id":                 otherAsset.ID,
				"assetCode":          otherAsset.AssetCode,
				"created":            false,
				"conflict":           true,
				"existingDeviceId":   otherAsset.DeviceID,
				"existingDeviceName": prevDevName,
			})
			return
		}
		newDevName := strings.TrimSpace(dev.Name)
		if newDevName == "" {
			newDevName = strings.TrimSpace(dev.Hostname)
		}
		if newDevName == "" {
			newDevName = fmt.Sprintf("#%d", dev.ID)
		}
		prevID := otherAsset.DeviceID
		note := fmt.Sprintf("[%s 跨机过户] 原属 %s → %s", time.Now().Format("2006-01-02 15:04"), prevDevName, newDevName)
		if strings.TrimSpace(otherAsset.Remark) != "" {
			otherAsset.Remark = strings.TrimSpace(otherAsset.Remark) + "；" + note
		} else {
			otherAsset.Remark = note
		}
		otherAsset.DeviceID = dev.ID
		otherAsset.DepartmentID = dev.DepartmentID
		otherAsset.LocationID = dev.LocationID
		otherAsset.ObservedItemKey = req.ItemKey
		otherAsset.UniqueKey = fmt.Sprintf("item:%d:%s", dev.ID, req.ItemKey)
		if err := h.db.WithContext(ctx).Save(&otherAsset).Error; err != nil {
			response.Fail(c, response.CodeInternal, "跨机过户保存失败")
			return
		}
		response.OK(c, gin.H{
			"id":                 otherAsset.ID,
			"assetCode":          otherAsset.AssetCode,
			"created":            false,
			"transferred":        true,
			"previousDeviceId":   prevID,
			"previousDeviceName": prevDevName,
		})
		return
	}

	code := strings.TrimSpace(req.AssetCode)
	if code == "" {
		code = fmt.Sprintf("PER-%d-%d", dev.ID, time.Now().Unix()%100000)
	}
	now := time.Now().UTC()

	asset := OpsAsset{
		DeviceID:        dev.ID,
		DepartmentID:    dev.DepartmentID,
		LocationID:      dev.LocationID,
		AssetCode:       code,
		AssetType:       assetType,
		UniqueKey:       fmt.Sprintf("item:%d:%s", dev.ID, req.ItemKey),
		ObservedItemKey: req.ItemKey,
		AssetName:       name,
		Brand:           brand,
		Model:           model,
		SerialNo:        serial,
		Specification:   strings.TrimSpace(item.SpecSummary),
		Custodian:       strings.TrimSpace(req.Custodian),
		LifecycleStatus: NormalizeLifecycleStatus(req.LifecycleStatus),
		IsPrimary:       false,
		Source:          "discovered_peripheral",
		LastSeenAt:      &now,
		Remark:          strings.TrimSpace(req.Remark),
		Status:          StatusEnabled,
	}
	if err := h.db.WithContext(ctx).Create(&asset).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, gin.H{"id": asset.ID, "assetCode": asset.AssetCode, "created": true})
}

func mapObservedCategoryToAssetType(cat string) string {
	switch strings.ToLower(strings.TrimSpace(cat)) {
	case "usb_storage":
		return "usb_storage"
	case "printer":
		return "printer"
	case "optical_drive":
		return "optical_drive"
	case "monitor":
		return "monitor"
	case "nic":
		return "network"
	case "usb_device":
		return "peripheral"
	default:
		return "peripheral"
	}
}

type batchUpdateAssetsReq struct {
	AssetIDs        []uint64 `json:"assetIds"`
	LifecycleStatus *string  `json:"lifecycleStatus"`
	Custodian       *string  `json:"custodian"`
	LocationID      *uint64  `json:"locationId"`
	DepartmentID    *int64   `json:"departmentId"`
}

// AssetBatchUpdate serves POST /opsAsset/batchUpdate.
func (h *Handler) AssetBatchUpdate(c *gin.Context) {
	var req batchUpdateAssetsReq
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "请求参数格式无效")
		return
	}
	ids := make([]uint64, 0, len(req.AssetIDs))
	seen := map[uint64]struct{}{}
	for _, id := range req.AssetIDs {
		if id > 0 {
			if _, ok := seen[id]; !ok {
				seen[id] = struct{}{}
				ids = append(ids, id)
			}
		}
	}
	if len(ids) == 0 {
		response.Fail(c, response.CodeBadRequest, "请至少选择一条已建档资产")
		return
	}

	updates := map[string]any{}
	if req.LifecycleStatus != nil && strings.TrimSpace(*req.LifecycleStatus) != "" {
		updates["lifecycle_status"] = NormalizeLifecycleStatus(*req.LifecycleStatus)
	}
	if req.Custodian != nil {
		updates["custodian"] = strings.TrimSpace(*req.Custodian)
	}
	ctx := c.Request.Context()
	if req.LocationID != nil {
		if *req.LocationID > 0 {
			ok, err := h.locationExists(ctx, *req.LocationID)
			if err != nil {
				response.Fail(c, response.CodeInternal, err.Error())
				return
			}
			if !ok {
				response.Fail(c, response.CodeBadRequest, "所选位置不存在")
				return
			}
		}
		updates["location_id"] = *req.LocationID
	}
	if req.DepartmentID != nil {
		updates["department_id"] = *req.DepartmentID
	}
	if len(updates) == 0 {
		response.Fail(c, response.CodeBadRequest, "未指定任何需要批量修改的字段")
		return
	}

	deptIDs, ok := h.departmentFilter(c)
	if !ok {
		return
	}
	q := h.db.WithContext(ctx).Model(&OpsAsset{}).Where("id IN ?", ids)
	if deptIDs != nil {
		scopedDevs := h.db.WithContext(ctx).Model(&OpsDevice{}).Select("id").Where("department_id IN ?", deptIDs)
		q = q.Where("department_id IN ? OR device_id IN (?)", deptIDs, scopedDevs)
	}
	res := q.Updates(updates)
	if res.Error != nil {
		response.Fail(c, response.CodeInternal, res.Error.Error())
		return
	}
	response.OK(c, gin.H{"updated": res.RowsAffected})
}

func isStablePeripheralKey(itemKey, serialNo string) bool {
	if strings.TrimSpace(serialNo) != "" {
		return true
	}
	lk := strings.ToLower(strings.TrimSpace(itemKey))
	return strings.HasPrefix(lk, "edid:") ||
		strings.HasPrefix(lk, "sr:serial:") ||
		strings.HasPrefix(lk, "wwn:") ||
		strings.HasPrefix(lk, "serial:") ||
		strings.HasPrefix(lk, "usbdisk:")
}
