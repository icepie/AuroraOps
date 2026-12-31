package inventory

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"auroraops/internal/module/enrollment"
	"auroraops/internal/module/ops"
	"auroraops/internal/module/system"
	"gorm.io/gorm"
)

var (
	ErrInvalidSnapshot = errors.New("invalid inventory snapshot payload")
	ErrSnapshotNotFound = errors.New("inventory snapshot not found")
)

type DeviceAuthenticator interface {
	AuthenticateDevice(ctx context.Context, deviceUUID, credential string) (*enrollment.DeviceEnrollment, error)
}

type Service struct {
	db     *gorm.DB
	auth   DeviceAuthenticator
	pusher PolicyPusher
}

func NewService(db *gorm.DB, auth DeviceAuthenticator) *Service {
	return &Service{db: db, auth: auth}
}

func (s *Service) DB() *gorm.DB { return s.db }

var removableObservedCategories = map[string]bool{
	"disk":          true,
	"gpu":           true,
	"nic":           true,
	"monitor":       true,
	"optical_drive": true,
	"printer":       true,
	"usb_storage":   true,
	"usb_device":    true,
}

func (s *Service) IngestSnapshot(
	ctx context.Context,
	deviceUUID, credential, idempotencyKey string,
	payload SnapshotPayload,
) (*IngestResult, error) {
	binding, err := s.auth.AuthenticateDevice(ctx, deviceUUID, credential)
	if err != nil {
		return nil, err
	}

	if payload.SchemaVersion != SchemaVersion {
		return nil, fmt.Errorf("%w: unsupported schemaVersion %d", ErrInvalidSnapshot, payload.SchemaVersion)
	}
	snapID := strings.TrimSpace(payload.SnapshotID)
	if snapID == "" {
		snapID = strings.TrimSpace(idempotencyKey)
	}
	if snapID == "" {
		return nil, fmt.Errorf("%w: snapshotId is required", ErrInvalidSnapshot)
	}
	payload.SnapshotID = snapID

	collectedAt := time.Now().UTC()
	if strings.TrimSpace(payload.CollectedAt) != "" {
		if parsed, err := time.Parse(time.RFC3339, strings.TrimSpace(payload.CollectedAt)); err == nil {
			collectedAt = parsed.UTC()
		}
	}
	completeness := normalizeCompleteness(payload.Completeness)
	trigger := strings.TrimSpace(payload.Trigger)
	if trigger == "" {
		trigger = "manual"
	}

	var result IngestResult
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		// 1. Idempotency check by (device_id, snapshot_id)
		var existing InventorySnapshot
		if err := tx.Where("device_id = ? AND snapshot_id = ?", binding.DeviceID, snapID).First(&existing).Error; err == nil {
			result = IngestResult{
				SnapshotID:    existing.SnapshotID,
				Deduplicated:  true,
				IsBaseline:    existing.IsBaseline,
				HasChanges:    existing.HasChanges,
				ChangeSummary: existing.ChangeSummary,
				AddedCount:    existing.AddedCount,
				RemovedCount:  existing.RemovedCount,
				ModifiedCount: existing.ModifiedCount,
			}
			return nil
		} else if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}

		// 2. Check previous latest snapshot for baseline detection
		var prevSnap InventorySnapshot
		hasPrev := true
		if err := tx.Where("device_id = ?", binding.DeviceID).Order("id DESC").First(&prevSnap).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				hasPrev = false
			} else {
				return err
			}
		}

		// Load current observed items (strictly separate from manual OpsAsset ledger!)
		var existingItems []InventoryObservedItem
		if err := tx.Where("device_id = ?", binding.DeviceID).Find(&existingItems).Error; err != nil {
			return err
		}
		existingByKey := make(map[string]InventoryObservedItem, len(existingItems))
		for _, it := range existingItems {
			existingByKey[it.Category+"::"+it.ItemKey] = it
		}

		// 3. Build normalized candidates per observed section
		now := time.Now().UTC()
		incomingByKey, observedCategories := buildNormalizedItems(binding.DeviceID, snapID, collectedAt, now, payload)

		isBaseline := !hasPrev
		var events []InventoryChangeEvent
		var summaryParts []string

		if !isBaseline {
			events, summaryParts = diffObservedItems(
				binding.DeviceID, snapID, prevSnap.SnapshotID, collectedAt,
				completeness, existingByKey, incomingByKey, observedCategories,
			)
		}

		// Cross-device peripheral movement / enrolled-asset mismatch detection:
		// Whenever an active peripheral with a stable serial/key appears on this device
		// while already enrolled on ANOTHER device, annotate or emit an audit event immediately.
		crossEvents, crossSummary := detectCrossDevicePeripheralMoves(
			tx, binding.DeviceID, snapID, prevSnap.SnapshotID, collectedAt, existingByKey, incomingByKey, events,
		)
		if len(crossEvents) > 0 {
			events = append(events, crossEvents...)
		}
		if len(crossSummary) > 0 {
			summaryParts = append(summaryParts, crossSummary...)
		}

		// 4. Upsert observed items ONLY for sections that actually reported observations;
		// never overwrite manual OpsAsset ledger and never drop items on partial/failed sections.
		for k, next := range incomingByKey {
			if prev, ok := existingByKey[k]; ok {
				next.ID = prev.ID
				if err := tx.Save(&next).Error; err != nil {
					return err
				}
			} else {
				if err := tx.Create(&next).Error; err != nil {
					return err
				}
			}
		}

		// Mark confirmed removals ONLY for multi-item categories whose section was observed cleanly.
		if !isBaseline && completeness != CompletenessFailed {
			for k, prev := range existingByKey {
				if prev.State != ItemStateActive || !removableObservedCategories[prev.Category] || !observedCategories[prev.Category] {
					continue
				}
				if _, stillPresent := incomingByKey[k]; !stillPresent {
					prev.State = ItemStateRemoved
					prev.LastSnapshotID = snapID
					prev.UpdatedAt = now
					if err := tx.Save(&prev).Error; err != nil {
						return err
					}
				}
			}
		}

		added, removed, modified := 0, 0, 0
		for _, ev := range events {
			switch ev.ChangeType {
			case ChangeAdded:
				added++
			case ChangeRemoved:
				removed++
			case ChangeModified:
				modified++
			}
		}
		if len(events) > 0 {
			if err := tx.Create(&events).Error; err != nil {
				return err
			}
		}

		summary := ""
		if isBaseline {
			summary = "首次采集建立资产基线"
		} else if len(summaryParts) > 0 {
			summary = strings.Join(summaryParts, "，")
		}
		if len(summary) > 500 {
			runes := []rune(summary)
			if len(runes) > 160 {
				summary = string(runes[:160]) + "…"
			}
		}

		rawJSON, _ := json.Marshal(payload)
		snapRow := InventorySnapshot{
			DeviceID:      binding.DeviceID,
			DeviceUUID:    binding.DeviceUUID,
			SnapshotID:    snapID,
			SchemaVersion: payload.SchemaVersion,
			Trigger:       trigger,
			Completeness:  completeness,
			ClientCore:    strings.TrimSpace(payload.ClientCore),
			ClientGUI:     strings.TrimSpace(payload.ClientGUI),
			ClientVersion: strings.TrimSpace(payload.ClientVersion),
			CollectedAt:   collectedAt,
			ReceivedAt:    now,
			IsBaseline:    isBaseline,
			HasChanges:    len(events) > 0,
			ChangeSummary: summary,
			AddedCount:    added,
			RemovedCount:  removed,
			ModifiedCount: modified,
			PayloadJSON:   string(rawJSON),
		}
		if err := tx.Create(&snapRow).Error; err != nil {
			return err
		}
		if payload.Sections.NICs != nil && payload.Sections.NICs.Value != nil {
			if err := syncEmptyDeviceMAC(tx, binding.DeviceID, *payload.Sections.NICs.Value); err != nil {
				return err
			}
		}
		if cv := strings.TrimSpace(payload.ClientVersion); cv != "" {
			_ = tx.Model(&ops.OpsDevice{}).Where("id = ?", binding.DeviceID).Update("client_version", cv).Error
		}

		result = IngestResult{
			SnapshotID:    snapRow.SnapshotID,
			Deduplicated:  false,
			IsBaseline:    snapRow.IsBaseline,
			HasChanges:    snapRow.HasChanges,
			ChangeSummary: snapRow.ChangeSummary,
			AddedCount:    snapRow.AddedCount,
			RemovedCount:  snapRow.RemovedCount,
			ModifiedCount: snapRow.ModifiedCount,
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &result, nil
}

func syncEmptyDeviceMAC(tx *gorm.DB, deviceID uint64, nics []NICInfo) error {
	if deviceID == 0 || len(nics) == 0 {
		return nil
	}
	var dev ops.OpsDevice
	if err := tx.Select("id", "ip", "mac_address").First(&dev, deviceID).Error; err != nil {
		return nil
	}
	if strings.TrimSpace(dev.MacAddress) != "" {
		return nil
	}
	mac := pickPrimaryNICMAC(nics, dev.IP)
	if mac == "" {
		return nil
	}
	return tx.Model(&ops.OpsDevice{}).Where("id = ? AND mac_address = ''", deviceID).Update("mac_address", mac).Error
}

func pickPrimaryNICMAC(nics []NICInfo, deviceIP string) string {
	targetIP := strings.TrimSpace(deviceIP)
	validMAC := func(raw string) string {
		m := strings.ToUpper(strings.TrimSpace(raw))
		if m == "" || m == "00:00:00:00:00:00" || m == "00-00-00-00-00-00" {
			return ""
		}
		return m
	}
	hasNonLoopbackIP := func(n NICInfo) bool {
		for _, ip := range n.IPv4Addrs {
			ip = strings.TrimSpace(ip)
			if ip != "" && ip != "127.0.0.1" && !strings.HasPrefix(ip, "169.254.") {
				return true
			}
		}
		return false
	}
	// 1. Prefer non-virtual LinkUp NIC whose IPv4 matches OpsDevice.IP.
	if targetIP != "" {
		for _, n := range nics {
			if n.IsVirtual || !n.LinkUp {
				continue
			}
			mac := validMAC(n.MacAddress)
			if mac == "" {
				continue
			}
			for _, ip := range n.IPv4Addrs {
				if strings.TrimSpace(ip) == targetIP {
					return mac
				}
			}
		}
	}
	// 2. Prefer non-virtual LinkUp NIC with a routable IPv4 address.
	for _, n := range nics {
		if n.IsVirtual || !n.LinkUp || !hasNonLoopbackIP(n) {
			continue
		}
		if mac := validMAC(n.MacAddress); mac != "" {
			return mac
		}
	}
	// 3. Fallback to any non-virtual NIC with a valid MAC.
	for _, n := range nics {
		if n.IsVirtual {
			continue
		}
		if mac := validMAC(n.MacAddress); mac != "" {
			return mac
		}
	}
	return ""
}

func (s *Service) GetDeviceInventory(ctx context.Context, deviceID uint64) (*DeviceInventoryView, error) {
	view := &DeviceInventoryView{
		DeviceID:      deviceID,
		ObservedItems: []InventoryObservedItem{},
		ManualAssets:  []ops.OpsAsset{},
		ChangeBatches: []ChangeBatchDTO{},
	}

	var latest InventorySnapshot
	if err := s.db.WithContext(ctx).Where("device_id = ?", deviceID).Order("id DESC").First(&latest).Error; err == nil {
		view.LatestSnapshot = &latest
	} else if !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, err
	}

	if err := s.db.WithContext(ctx).
		Where("device_id = ? AND state = ?", deviceID, ItemStateActive).
		Order("category ASC, item_key ASC").
		Find(&view.ObservedItems).Error; err != nil {
		return nil, err
	}

	// Read manual ledger strictly separately from observed items.
	if err := s.db.WithContext(ctx).
		Where("device_id = ?", deviceID).
		Order("sort ASC, id DESC").
		Find(&view.ManualAssets).Error; err != nil {
		return nil, err
	}

	batches, err := s.ListChangeBatches(ctx, deviceID, 50)
	if err != nil {
		return nil, err
	}
	view.ChangeBatches = batches
	return view, nil
}

func (s *Service) ListChangeBatches(ctx context.Context, deviceID uint64, limit int) ([]ChangeBatchDTO, error) {
	return s.ListScopedChangeBatches(ctx, ChangeBatchScope{DeviceID: deviceID}, limit)
}

type ChangeBatchScope struct {
	DeviceID           uint64
	LocationID         uint64
	DepartmentID       int64
	Keyword            string
	AckStatus          string // "" | "unacked" | "acked"
	AllowedDepartments []int64
}

func (s *Service) ListScopedChangeBatches(ctx context.Context, scope ChangeBatchScope, limit int) ([]ChangeBatchDTO, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	q := s.db.WithContext(ctx).Model(&InventorySnapshot{}).Where("has_changes = ?", true)
	if scope.DeviceID > 0 {
		q = q.Where("device_id = ?", scope.DeviceID)
	}
	keyword := strings.TrimSpace(scope.Keyword)
	if scope.LocationID > 0 || scope.DepartmentID > 0 || keyword != "" || scope.AllowedDepartments != nil {
		devices := s.db.WithContext(ctx).Model(&ops.OpsDevice{}).Select("id")
		if scope.AllowedDepartments != nil {
			if len(scope.AllowedDepartments) == 0 {
				return []ChangeBatchDTO{}, nil
			}
			devices = devices.Where("department_id IN ?", scope.AllowedDepartments)
		}
		if scope.LocationID > 0 {
			locationIDs, err := ops.LocationSubtreeIDs(ctx, s.db, scope.LocationID)
			if err != nil {
				return nil, err
			}
			devices = devices.Where("location_id IN ?", locationIDs)
		}
		if scope.DepartmentID > 0 {
			ids, err := system.DeviceDepartmentIDs(ctx, s.db, scope.DepartmentID)
			if err != nil {
				return nil, err
			}
			if len(ids) == 0 {
				return []ChangeBatchDTO{}, nil
			}
			devices = devices.Where("department_id IN ?", ids)
		}
		if keyword != "" {
			like := "%" + keyword + "%"
			devices = devices.Where("(name LIKE ? OR hostname LIKE ? OR ip LIKE ?)", like, like, like)
		}
		q = q.Where("device_id IN (?)", devices)
	}
	var snaps []InventorySnapshot
	if err := q.Order("id DESC").Limit(limit).Find(&snaps).Error; err != nil {
		return nil, err
	}
	if len(snaps) == 0 {
		return []ChangeBatchDTO{}, nil
	}

	type snapshotKey struct {
		deviceID   uint64
		snapshotID string
	}
	snapIDs := make([]string, 0, len(snaps))
	deviceIDSet := make(map[uint64]struct{}, len(snaps))
	deviceIDs := make([]uint64, 0, len(snaps))
	bySnap := make(map[snapshotKey][]InventoryChangeEvent, len(snaps))
	for _, sn := range snaps {
		snapIDs = append(snapIDs, sn.SnapshotID)
		if _, seen := deviceIDSet[sn.DeviceID]; !seen {
			deviceIDSet[sn.DeviceID] = struct{}{}
			deviceIDs = append(deviceIDs, sn.DeviceID)
		}
		bySnap[snapshotKey{sn.DeviceID, sn.SnapshotID}] = nil
	}

	devNames := make(map[uint64]string, len(deviceIDs))
	var devs []ops.OpsDevice
	if err := s.db.WithContext(ctx).Select("id, name, hostname").Where("id IN ?", deviceIDs).Find(&devs).Error; err == nil {
		for _, d := range devs {
			devNames[d.ID] = fallbackString(d.Name, d.Hostname)
		}
	}

	var events []InventoryChangeEvent
	if err := s.db.WithContext(ctx).Where("device_id IN ? AND snapshot_id IN ?", deviceIDs, snapIDs).
		Order("id ASC").Find(&events).Error; err != nil {
		return nil, err
	}
	ackFilter := strings.TrimSpace(scope.AckStatus)
	for _, ev := range events {
		if strings.TrimSpace(ev.AckStatus) == "" {
			ev.AckStatus = AckStatusUnacked
		}
		if ackFilter != "" && ev.AckStatus != ackFilter {
			continue
		}
		key := snapshotKey{ev.DeviceID, ev.SnapshotID}
		if _, selected := bySnap[key]; selected {
			bySnap[key] = append(bySnap[key], ev)
		}
	}

	out := make([]ChangeBatchDTO, 0, len(snaps))
	for _, sn := range snaps {
		evs := bySnap[snapshotKey{sn.DeviceID, sn.SnapshotID}]
		if ackFilter != "" && len(evs) == 0 {
			continue
		}
		if evs == nil {
			evs = []InventoryChangeEvent{}
		}
		unacked := 0
		for _, ev := range evs {
			if ev.AckStatus != AckStatusAcked {
				unacked++
			}
		}
		out = append(out, ChangeBatchDTO{
			DeviceID:      sn.DeviceID,
			DeviceName:    devNames[sn.DeviceID],
			SnapshotID:    sn.SnapshotID,
			CollectedAt:   sn.CollectedAt,
			ReceivedAt:    sn.ReceivedAt,
			Completeness:  sn.Completeness,
			IsBaseline:    sn.IsBaseline,
			ChangeSummary: sn.ChangeSummary,
			AddedCount:    sn.AddedCount,
			RemovedCount:  sn.RemovedCount,
			ModifiedCount: sn.ModifiedCount,
			UnackedCount:  unacked,
			Events:        evs,
		})
	}
	return out, nil
}

type ItemFilter struct {
	DeviceID           uint64
	LocationID         uint64
	DepartmentID       int64
	Category           string
	SubCategory        string
	Quality            string
	Keyword            string
	IncludeVirtual     bool
	Page               int
	PageSize           int
	AllowedDepartments []int64
}

func (s *Service) ListObservedItems(ctx context.Context, f ItemFilter) ([]ObservedItemRow, int64, error) {
	if f.Page <= 0 {
		f.Page = 1
	}
	if f.PageSize <= 0 || f.PageSize > 200 {
		f.PageSize = 20
	}

	devQ := s.db.WithContext(ctx).Model(&ops.OpsDevice{})
	if f.AllowedDepartments != nil {
		if len(f.AllowedDepartments) == 0 {
			return []ObservedItemRow{}, 0, nil
		}
		devQ = devQ.Where("department_id IN ?", f.AllowedDepartments)
	}
	if f.DeviceID > 0 {
		devQ = devQ.Where("id = ?", f.DeviceID)
	}
	if f.LocationID > 0 {
		locIDs, err := ops.LocationSubtreeIDs(ctx, s.db, f.LocationID)
		if err != nil {
			return nil, 0, err
		}
		devQ = devQ.Where("location_id IN ?", locIDs)
	}
	if f.DepartmentID > 0 {
		deptIDs, err := system.DeviceDepartmentIDs(ctx, s.db, f.DepartmentID)
		if err != nil {
			return nil, 0, err
		}
		if len(deptIDs) == 0 {
			return []ObservedItemRow{}, 0, nil
		}
		devQ = devQ.Where("department_id IN ?", deptIDs)
	}

	var devices []ops.OpsDevice
	if err := devQ.Find(&devices).Error; err != nil {
		return nil, 0, err
	}
	if len(devices) == 0 {
		return []ObservedItemRow{}, 0, nil
	}
	devMap := make(map[uint64]ops.OpsDevice, len(devices))
	devIDs := make([]uint64, 0, len(devices))
	for _, d := range devices {
		devMap[d.ID] = d
		devIDs = append(devIDs, d.ID)
	}

	itemQ := s.db.WithContext(ctx).Model(&InventoryObservedItem{}).
		Where("device_id IN ? AND state = ?", devIDs, ItemStateActive)

	switch strings.TrimSpace(f.Category) {
	case "", "all":
	case "peripherals":
		itemQ = itemQ.Where("category IN ?", []string{"usb_storage", "printer", "optical_drive", "usb_device", "monitor"})
	case "components":
		itemQ = itemQ.Where("category IN ?", []string{"cpu", "gpu", "memory_physical", "memory_os", "memory_module", "disk", "nic", "motherboard"})
	case "memory":
		itemQ = itemQ.Where("category IN ?", []string{"memory_physical", "memory_os", "memory_module"})
	default:
		itemQ = itemQ.Where("category = ?", strings.TrimSpace(f.Category))
	}
	if q := strings.TrimSpace(f.Quality); q != "" && q != "all" {
		itemQ = itemQ.Where("quality = ?", q)
	}

	var allItems []InventoryObservedItem
	if err := itemQ.Order("category ASC, device_id DESC, id ASC").Find(&allItems).Error; err != nil {
		return nil, 0, err
	}

	// Load linked OpsAsset records for peripheral/component reconciliation badges.
	type assetLink struct {
		ID              uint64
		DeviceID        uint64
		DeviceName      string
		AssetCode       string
		LifecycleStatus string
	}
	allDevNames := s.loadDeviceNameMap(ctx)
	linkByDeviceItem := map[string]assetLink{}
	linkBySerial := map[string]assetLink{}
	linkByStableKey := map[string]assetLink{}
	var linkedAssets []ops.OpsAsset
	if err := s.db.WithContext(ctx).
		Model(&ops.OpsAsset{}).
		Select("id, device_id, observed_item_key, serial_no, asset_code, lifecycle_status").
		Where("status = ? AND (observed_item_key <> '' OR serial_no <> '')", ops.StatusEnabled).
		Find(&linkedAssets).Error; err == nil {
		for _, a := range linkedAssets {
			al := assetLink{
				ID:              a.ID,
				DeviceID:        a.DeviceID,
				DeviceName:      allDevNames[a.DeviceID],
				AssetCode:       a.AssetCode,
				LifecycleStatus: ops.NormalizeLifecycleStatus(a.LifecycleStatus),
			}
			itemKey := strings.TrimSpace(a.ObservedItemKey)
			if a.DeviceID > 0 && itemKey != "" {
				linkByDeviceItem[fmt.Sprintf("%d:%s", a.DeviceID, itemKey)] = al
			}
			if sn := strings.ToLower(strings.TrimSpace(a.SerialNo)); sn != "" {
				linkBySerial[sn] = al
			}
			if isStableHardwareItemKey(itemKey, a.SerialNo) {
				linkByStableKey[strings.ToLower(itemKey)] = al
			}
		}
	}

	locPaths := loadLocationPathMap(ctx, s.db)
	kw := strings.ToLower(strings.TrimSpace(f.Keyword))
	subFilter := strings.ToLower(strings.TrimSpace(f.SubCategory))

	filtered := make([]ObservedItemRow, 0, len(allItems))
	for _, it := range allItems {
		subCat, serialNo, isVirt := extractItemMetadata(it.AttributesJSON)
		if !f.IncludeVirtual && isVirt && (it.Category == "printer" || it.Category == "nic") {
			continue
		}
		if subFilter != "" && subFilter != "all" && strings.ToLower(subCat) != subFilter {
			continue
		}
		d := devMap[it.DeviceID]
		if kw != "" {
			haystack := strings.ToLower(strings.Join([]string{
				d.Name, d.Hostname, d.IP,
				it.DisplayName, it.SpecSummary, it.ItemKey, it.Source, it.AttributesJSON,
				serialNo, subCat,
			}, " "))
			if !strings.Contains(haystack, kw) {
				continue
			}
		}
		row := ObservedItemRow{
			InventoryObservedItem: it,
			DeviceName:            fallbackString(d.Name, d.Hostname),
			Hostname:              d.Hostname,
			IP:                    d.IP,
			LocationID:            d.LocationID,
			LocationPath:          locPaths[d.LocationID],
			DepartmentID:          d.DepartmentID,
			SubCategory:           subCat,
			SerialNo:              serialNo,
			IsVirtual:             isVirt,
		}
		if al, ok := linkByDeviceItem[fmt.Sprintf("%d:%s", it.DeviceID, strings.TrimSpace(it.ItemKey))]; ok {
			row.LinkedAssetID = al.ID
			row.LinkedAssetCode = al.AssetCode
			row.LinkedLifecycleStatus = al.LifecycleStatus
			row.LinkedDeviceID = al.DeviceID
			row.LinkedDeviceName = al.DeviceName
			row.OwnershipMismatch = false
		} else if sn := strings.ToLower(strings.TrimSpace(serialNo)); sn != "" {
			if al, ok := linkBySerial[sn]; ok {
				row.LinkedAssetID = al.ID
				row.LinkedAssetCode = al.AssetCode
				row.LinkedLifecycleStatus = al.LifecycleStatus
				row.LinkedDeviceID = al.DeviceID
				row.LinkedDeviceName = al.DeviceName
				row.OwnershipMismatch = al.DeviceID > 0 && al.DeviceID != it.DeviceID
			}
		} else if isStableHardwareItemKey(it.ItemKey, serialNo) {
			if al, ok := linkByStableKey[strings.ToLower(strings.TrimSpace(it.ItemKey))]; ok {
				row.LinkedAssetID = al.ID
				row.LinkedAssetCode = al.AssetCode
				row.LinkedLifecycleStatus = al.LifecycleStatus
				row.LinkedDeviceID = al.DeviceID
				row.LinkedDeviceName = al.DeviceName
				row.OwnershipMismatch = al.DeviceID > 0 && al.DeviceID != it.DeviceID
			}
		}
		filtered = append(filtered, row)
	}

	total := int64(len(filtered))
	start := (f.Page - 1) * f.PageSize
	if start >= len(filtered) {
		return []ObservedItemRow{}, total, nil
	}
	end := start + f.PageSize
	if end > len(filtered) {
		end = len(filtered)
	}
	return filtered[start:end], total, nil
}

type AckBatchRef struct {
	DeviceID   uint64 `json:"deviceId"`
	SnapshotID string `json:"snapshotId"`
}

type AckChangesInput struct {
	EventIDs           []uint64
	DeviceID           uint64
	SnapshotID         string
	Batches            []AckBatchRef
	ActorUsername      string
	Note               string
	AllowedDepartments []int64
}

func (s *Service) AckChangeEvents(ctx context.Context, in AckChangesInput) (int64, error) {
	now := time.Now().UTC()
	note := strings.TrimSpace(in.Note)
	if len([]rune(note)) > 240 {
		note = string([]rune(note)[:240])
	}
	updates := map[string]any{
		"ack_status": AckStatusAcked,
		"acked_by":   strings.TrimSpace(in.ActorUsername),
		"acked_at":   now,
		"ack_note":   note,
	}

	applyDeptScope := func(q *gorm.DB) (*gorm.DB, bool) {
		if in.AllowedDepartments == nil {
			return q, true
		}
		if len(in.AllowedDepartments) == 0 {
			return q, false
		}
		scopedDevs := s.db.WithContext(ctx).Model(&ops.OpsDevice{}).Select("id").Where("department_id IN ?", in.AllowedDepartments)
		return q.Where("device_id IN (?)", scopedDevs), true
	}

	if len(in.Batches) > 0 {
		var total int64
		for _, b := range in.Batches {
			sid := strings.TrimSpace(b.SnapshotID)
			if b.DeviceID == 0 || sid == "" {
				continue
			}
			q, ok := applyDeptScope(s.db.WithContext(ctx).Model(&InventoryChangeEvent{}).
				Where("device_id = ? AND snapshot_id = ?", b.DeviceID, sid))
			if !ok {
				return 0, nil
			}
			res := q.Updates(updates)
			if res.Error != nil {
				return total, res.Error
			}
			total += res.RowsAffected
		}
		return total, nil
	}

	q := s.db.WithContext(ctx).Model(&InventoryChangeEvent{})
	if len(in.EventIDs) > 0 {
		q = q.Where("id IN ?", in.EventIDs)
	} else if in.DeviceID > 0 && strings.TrimSpace(in.SnapshotID) != "" {
		q = q.Where("device_id = ? AND snapshot_id = ?", in.DeviceID, strings.TrimSpace(in.SnapshotID))
	} else {
		return 0, fmt.Errorf("%w: must provide eventIds, batches, or (deviceId, snapshotId)", ErrInvalidSnapshot)
	}
	q, ok := applyDeptScope(q)
	if !ok {
		return 0, nil
	}
	res := q.Updates(updates)
	return res.RowsAffected, res.Error
}

func (s *Service) ListDeviceSnapshots(ctx context.Context, deviceID uint64, limit int) ([]InventorySnapshot, error) {
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	var snaps []InventorySnapshot
	if err := s.db.WithContext(ctx).
		Where("device_id = ?", deviceID).
		Order("id DESC").
		Limit(limit).
		Find(&snaps).Error; err != nil {
		return nil, err
	}
	return snaps, nil
}

func (s *Service) DiffSnapshots(ctx context.Context, deviceID uint64, fromSnapID, toSnapID string) (*SnapshotDiffResult, error) {
	var fromSnap, toSnap InventorySnapshot
	if err := s.db.WithContext(ctx).Where("device_id = ? AND snapshot_id = ?", deviceID, strings.TrimSpace(fromSnapID)).First(&fromSnap).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrSnapshotNotFound
		}
		return nil, err
	}
	if err := s.db.WithContext(ctx).Where("device_id = ? AND snapshot_id = ?", deviceID, strings.TrimSpace(toSnapID)).First(&toSnap).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrSnapshotNotFound
		}
		return nil, err
	}

	var fromPayload, toPayload SnapshotPayload
	if err := json.Unmarshal([]byte(fromSnap.PayloadJSON), &fromPayload); err != nil {
		return nil, fmt.Errorf("parse from snapshot payload: %w", err)
	}
	if err := json.Unmarshal([]byte(toSnap.PayloadJSON), &toPayload); err != nil {
		return nil, fmt.Errorf("parse to snapshot payload: %w", err)
	}

	fromItems, _ := buildNormalizedItems(deviceID, fromSnap.SnapshotID, fromSnap.CollectedAt, fromSnap.ReceivedAt, fromPayload)
	toItems, _ := buildNormalizedItems(deviceID, toSnap.SnapshotID, toSnap.CollectedAt, toSnap.ReceivedAt, toPayload)

	allKeysSet := make(map[string]struct{}, len(fromItems)+len(toItems))
	for k := range fromItems {
		allKeysSet[k] = struct{}{}
	}
	for k := range toItems {
		allKeysSet[k] = struct{}{}
	}
	allKeys := make([]string, 0, len(allKeysSet))
	for k := range allKeysSet {
		allKeys = append(allKeys, k)
	}
	sort.Strings(allKeys)

	res := &SnapshotDiffResult{
		DeviceID:     deviceID,
		FromSnapshot: fromSnap,
		ToSnapshot:   toSnap,
		Items:        make([]SnapshotDiffItem, 0, len(allKeys)),
	}
	for _, k := range allKeys {
		before, hasBefore := fromItems[k]
		after, hasAfter := toItems[k]
		switch {
		case !hasBefore && hasAfter:
			res.AddedCount++
			res.Items = append(res.Items, SnapshotDiffItem{
				Category:    after.Category,
				ItemKey:     after.ItemKey,
				DisplayName: after.DisplayName,
				DiffType:    ChangeAdded,
				BeforeValue: "",
				AfterValue:  after.SpecSummary,
				Source:      after.Source,
			})
		case hasBefore && !hasAfter:
			res.RemovedCount++
			res.Items = append(res.Items, SnapshotDiffItem{
				Category:    before.Category,
				ItemKey:     before.ItemKey,
				DisplayName: before.DisplayName,
				DiffType:    ChangeRemoved,
				BeforeValue: before.SpecSummary,
				AfterValue:  "",
				Source:      before.Source,
			})
		case before.SpecSummary != after.SpecSummary:
			res.ModifiedCount++
			res.Items = append(res.Items, SnapshotDiffItem{
				Category:    after.Category,
				ItemKey:     after.ItemKey,
				DisplayName: after.DisplayName,
				DiffType:    ChangeModified,
				BeforeValue: before.SpecSummary,
				AfterValue:  after.SpecSummary,
				Source:      after.Source,
			})
		default:
			res.UnchangedCount++
			res.Items = append(res.Items, SnapshotDiffItem{
				Category:    after.Category,
				ItemKey:     after.ItemKey,
				DisplayName: after.DisplayName,
				DiffType:    "unchanged",
				BeforeValue: before.SpecSummary,
				AfterValue:  after.SpecSummary,
				Source:      after.Source,
			})
		}
	}
	return res, nil
}

func normalizeCompleteness(c string) string {
	switch strings.TrimSpace(c) {
	case CompletenessComplete, CompletenessPartial, CompletenessFailed:
		return strings.TrimSpace(c)
	default:
		return CompletenessPartial
	}
}

func buildNormalizedItems(
	deviceID uint64,
	snapID string,
	collectedAt, now time.Time,
	payload SnapshotPayload,
) (map[string]InventoryObservedItem, map[string]bool) {
	items := map[string]InventoryObservedItem{}
	observedCats := map[string]bool{}

	// 1. OS Version
	if payload.Sections.OS.Quality == QualityObserved && payload.Sections.OS.Value != nil {
		v := payload.Sections.OS.Value
		spec := strings.TrimSpace(strings.Join(nonEmpty(v.OSName, v.KernelVersion, v.Architecture), " · "))
		attrs, _ := json.Marshal(v)
		observedCats["os"] = true
		items["os::os"] = InventoryObservedItem{
			DeviceID:       deviceID,
			Category:       "os",
			ItemKey:        "os",
			DisplayName:    "操作系统",
			SpecSummary:    spec,
			AttributesJSON: string(attrs),
			Source:         fallbackString(payload.Sections.OS.Source, "unknown"),
			Quality:        QualityObserved,
			State:          ItemStateActive,
			LastSnapshotID: snapID,
			ObservedAt:     collectedAt,
			UpdatedAt:      now,
		}
	}

	// 2. Motherboard & BIOS (optional)
	if payload.Sections.Motherboard != nil && payload.Sections.Motherboard.Quality == QualityObserved && payload.Sections.Motherboard.Value != nil {
		mb := payload.Sections.Motherboard.Value
		boardLabel := strings.TrimSpace(strings.Join(nonEmpty(mb.BoardVendor, mb.BoardName), " "))
		if boardLabel == "" {
			boardLabel = strings.TrimSpace(strings.Join(nonEmpty(mb.SystemVendor, mb.SystemModel), " "))
		}
		biosLabel := ""
		if strings.TrimSpace(mb.BIOSVersion) != "" {
			biosLabel = "BIOS " + strings.TrimSpace(mb.BIOSVersion)
			if strings.TrimSpace(mb.BIOSDate) != "" {
				biosLabel += " (" + strings.TrimSpace(mb.BIOSDate) + ")"
			}
		}
		spec := strings.Join(nonEmpty(boardLabel, biosLabel), " · ")
		if spec != "" {
			attrs, _ := json.Marshal(mb)
			observedCats["motherboard"] = true
			items["motherboard::motherboard"] = InventoryObservedItem{
				DeviceID:       deviceID,
				Category:       "motherboard",
				ItemKey:        "motherboard",
				DisplayName:    "主板与 BIOS",
				SpecSummary:    spec,
				AttributesJSON: string(attrs),
				Source:         fallbackString(payload.Sections.Motherboard.Source, "unknown"),
				Quality:        QualityObserved,
				State:          ItemStateActive,
				LastSnapshotID: snapID,
				ObservedAt:     collectedAt,
				UpdatedAt:      now,
			}
		}
	}

	// 3. CPU
	if payload.Sections.CPU.Quality == QualityObserved && payload.Sections.CPU.Value != nil {
		v := payload.Sections.CPU.Value
		spec := formatCPUSpec(*v)
		attrs, _ := json.Marshal(v)
		observedCats["cpu"] = true
		items["cpu::cpu"] = InventoryObservedItem{
			DeviceID:       deviceID,
			Category:       "cpu",
			ItemKey:        "cpu",
			DisplayName:    "处理器 (CPU)",
			SpecSummary:    spec,
			AttributesJSON: string(attrs),
			Source:         fallbackString(payload.Sections.CPU.Source, "unknown"),
			Quality:        QualityObserved,
			State:          ItemStateActive,
			LastSnapshotID: snapID,
			ObservedAt:     collectedAt,
			UpdatedAt:      now,
		}
	}

	// 4. Memory: keep OS-visible, Physical installed, and per-DIMM modules cleanly separated
	if payload.Sections.Memory.Value != nil {
		m := payload.Sections.Memory.Value
		if m.OSVisibleQuality == QualityObserved && m.OSVisibleBytes != nil && *m.OSVisibleBytes > 0 {
			observedCats["memory_os"] = true
			attrs, _ := json.Marshal(map[string]any{
				"bytes":  *m.OSVisibleBytes,
				"source": m.OSVisibleSource,
			})
			items["memory_os::memory:os_visible"] = InventoryObservedItem{
				DeviceID:       deviceID,
				Category:       "memory_os",
				ItemKey:        "memory:os_visible",
				DisplayName:    "内存（OS 可见容量）",
				SpecSummary:    formatCapacityBytes(*m.OSVisibleBytes),
				AttributesJSON: string(attrs),
				Source:         fallbackString(m.OSVisibleSource, payload.Sections.Memory.Source),
				Quality:        QualityObserved,
				State:          ItemStateActive,
				LastSnapshotID: snapID,
				ObservedAt:     collectedAt,
				UpdatedAt:      now,
			}
		}
		if m.PhysicalQuality == QualityObserved && m.PhysicalInstalledBytes != nil && *m.PhysicalInstalledBytes > 0 {
			observedCats["memory_physical"] = true
			attrs, _ := json.Marshal(map[string]any{
				"bytes":       *m.PhysicalInstalledBytes,
				"moduleCount": len(m.Modules),
				"modules":     m.Modules,
			})
			spec := formatCapacityBytes(*m.PhysicalInstalledBytes)
			if len(m.Modules) > 0 {
				spec = fmt.Sprintf("%s（%d 根内存条）", spec, len(m.Modules))
			}
			items["memory_physical::memory:physical_installed"] = InventoryObservedItem{
				DeviceID:       deviceID,
				Category:       "memory_physical",
				ItemKey:        "memory:physical_installed",
				DisplayName:    "内存（物理安装容量）",
				SpecSummary:    spec,
				AttributesJSON: string(attrs),
				Source:         fallbackString(m.PhysicalSource, payload.Sections.Memory.Source),
				Quality:        QualityObserved,
				State:          ItemStateActive,
				LastSnapshotID: snapID,
				ObservedAt:     collectedAt,
				UpdatedAt:      now,
			}
		}
	}

	// 5. Physical Disks (whole disks only; partitions never mixed in)
	if payload.Sections.Disks.Quality == QualityObserved && payload.Sections.Disks.Value != nil {
		observedCats["disk"] = true
		for _, d := range *payload.Sections.Disks.Value {
			if strings.TrimSpace(d.DiskKey) == "" || d.CapacityBytes == 0 {
				continue
			}
			attrs, _ := json.Marshal(d)
			title := strings.TrimSpace(d.Model)
			if title == "" {
				title = d.DeviceName
			}
			if d.IsVirtual {
				title = title + " [虚拟盘]"
			}
			spec := strings.Join(nonEmpty(
				formatCapacityBytes(d.CapacityBytes),
				d.BusType,
				d.MediaType,
			), " · ")
			key := "disk::" + strings.TrimSpace(d.DiskKey)
			items[key] = InventoryObservedItem{
				DeviceID:       deviceID,
				Category:       "disk",
				ItemKey:        strings.TrimSpace(d.DiskKey),
				DisplayName:    "磁盘 " + title,
				SpecSummary:    spec,
				AttributesJSON: string(attrs),
				Source:         fallbackString(d.Source, payload.Sections.Disks.Source),
				Quality:        QualityObserved,
				State:          ItemStateActive,
				LastSnapshotID: snapID,
				ObservedAt:     collectedAt,
				UpdatedAt:      now,
			}
		}
	}

	// 6. GPUs
	if payload.Sections.GPUs.Quality == QualityObserved && payload.Sections.GPUs.Value != nil {
		observedCats["gpu"] = true
		for i, g := range *payload.Sections.GPUs.Value {
			name := strings.TrimSpace(g.Name)
			if name == "" {
				continue
			}
			gpuKey := strings.TrimSpace(g.GPUKey)
			if gpuKey == "" {
				gpuKey = fmt.Sprintf("gpu:%d", i)
			}
			attrs, _ := json.Marshal(g)
			parts := []string{name}
			if g.MemoryBytes > 0 {
				parts = append(parts, formatCapacityBytes(g.MemoryBytes))
			}
			if g.Cores > 0 {
				parts = append(parts, fmt.Sprintf("%d 核", g.Cores))
			}
			if strings.TrimSpace(g.BusType) != "" {
				parts = append(parts, strings.TrimSpace(g.BusType))
			}
			key := "gpu::" + gpuKey
			items[key] = InventoryObservedItem{
				DeviceID:       deviceID,
				Category:       "gpu",
				ItemKey:        gpuKey,
				DisplayName:    "显卡 " + name,
				SpecSummary:    strings.Join(parts, " · "),
				AttributesJSON: string(attrs),
				Source:         fallbackString(g.Source, payload.Sections.GPUs.Source),
				Quality:        QualityObserved,
				State:          ItemStateActive,
				LastSnapshotID: snapID,
				ObservedAt:     collectedAt,
				UpdatedAt:      now,
			}
		}
	}

	// 7. Network Adapters (NICs)
	if payload.Sections.NICs != nil && payload.Sections.NICs.Quality == QualityObserved && payload.Sections.NICs.Value != nil {
		observedCats["nic"] = true
		for i, n := range *payload.Sections.NICs.Value {
			name := strings.TrimSpace(n.Name)
			if name == "" {
				name = strings.TrimSpace(n.Description)
			}
			if name == "" {
				continue
			}
			nicKey := strings.TrimSpace(n.NICKey)
			if nicKey == "" {
				nicKey = fallbackString(n.MacAddress, fmt.Sprintf("nic:%d", i))
			}
			attrs, _ := json.Marshal(n)
			speedStr := ""
			if n.SpeedMbps >= 1000 {
				speedStr = fmt.Sprintf("%.1f Gbps", float64(n.SpeedMbps)/1000.0)
			} else if n.SpeedMbps > 0 {
				speedStr = fmt.Sprintf("%d Mbps", n.SpeedMbps)
			}
			ipStr := ""
			if len(n.IPv4Addrs) > 0 {
				ipStr = n.IPv4Addrs[0]
			}
			title := name
			if n.IsVirtual {
				title += " [虚拟]"
			}
			spec := strings.Join(nonEmpty(n.Description, n.MacAddress, speedStr, ipStr), " · ")
			key := "nic::" + nicKey
			items[key] = InventoryObservedItem{
				DeviceID:       deviceID,
				Category:       "nic",
				ItemKey:        nicKey,
				DisplayName:    "网卡 " + title,
				SpecSummary:    spec,
				AttributesJSON: string(attrs),
				Source:         fallbackString(n.Source, payload.Sections.NICs.Source),
				Quality:        QualityObserved,
				State:          ItemStateActive,
				LastSnapshotID: snapID,
				ObservedAt:     collectedAt,
				UpdatedAt:      now,
			}
		}
	}

	// 8. Monitors / Displays
	if payload.Sections.Monitors != nil && payload.Sections.Monitors.Quality == QualityObserved && payload.Sections.Monitors.Value != nil {
		observedCats["monitor"] = true
		for i, m := range *payload.Sections.Monitors.Value {
			monKey := strings.TrimSpace(m.MonitorKey)
			if monKey == "" {
				monKey = fmt.Sprintf("monitor:%d", i)
			}
			title := fallbackString(strings.TrimSpace(strings.Join(nonEmpty(m.Manufacturer, m.Model), " ")), m.Name)
			if title == "" {
				title = monKey
			}
			resStr := ""
			if m.WidthPx > 0 && m.HeightPx > 0 {
				resStr = fmt.Sprintf("%dx%d", m.WidthPx, m.HeightPx)
			}
			diagStr := ""
			if m.DiagonalInches > 0 {
				diagStr = fmt.Sprintf("%.1f\"", m.DiagonalInches)
			}
			spec := strings.Join(nonEmpty(resStr, diagStr, m.InterfaceType, m.SerialNo), " · ")
			attrs, _ := json.Marshal(m)
			key := "monitor::" + monKey
			items[key] = InventoryObservedItem{
				DeviceID:       deviceID,
				Category:       "monitor",
				ItemKey:        monKey,
				DisplayName:    "显示器 " + title,
				SpecSummary:    spec,
				AttributesJSON: string(attrs),
				Source:         fallbackString(m.Source, payload.Sections.Monitors.Source),
				Quality:        QualityObserved,
				State:          ItemStateActive,
				LastSnapshotID: snapID,
				ObservedAt:     collectedAt,
				UpdatedAt:      now,
			}
		}
	}

	// 9. Optical Drives (CD / DVD / BD)
	if payload.Sections.OpticalDrives != nil && payload.Sections.OpticalDrives.Quality == QualityObserved && payload.Sections.OpticalDrives.Value != nil {
		observedCats["optical_drive"] = true
		for i, od := range *payload.Sections.OpticalDrives.Value {
			driveKey := strings.TrimSpace(od.DriveKey)
			if driveKey == "" {
				driveKey = fallbackString(od.DeviceName, fmt.Sprintf("optical:%d", i))
			}
			title := fallbackString(strings.TrimSpace(strings.Join(nonEmpty(od.Vendor, od.Model), " ")), od.DeviceName)
			if title == "" {
				title = driveKey
			}
			mediaStr := ""
			if len(od.MediaTypes) > 0 {
				mediaStr = strings.Join(od.MediaTypes, "/")
			}
			spec := strings.Join(nonEmpty(od.DeviceName, od.BusType, mediaStr, od.FirmwareRev), " · ")
			attrs, _ := json.Marshal(od)
			key := "optical_drive::" + driveKey
			items[key] = InventoryObservedItem{
				DeviceID:       deviceID,
				Category:       "optical_drive",
				ItemKey:        driveKey,
				DisplayName:    "光驱 " + title,
				SpecSummary:    spec,
				AttributesJSON: string(attrs),
				Source:         fallbackString(od.Source, payload.Sections.OpticalDrives.Source),
				Quality:        QualityObserved,
				State:          ItemStateActive,
				LastSnapshotID: snapID,
				ObservedAt:     collectedAt,
				UpdatedAt:      now,
			}
		}
	}

	// 10. Printers (Physical USB/Network/CUPS + tagged virtual printers)
	if payload.Sections.Printers != nil && payload.Sections.Printers.Quality == QualityObserved && payload.Sections.Printers.Value != nil {
		observedCats["printer"] = true
		for i, p := range *payload.Sections.Printers.Value {
			name := strings.TrimSpace(p.Name)
			if name == "" {
				continue
			}
			pKey := strings.TrimSpace(p.PrinterKey)
			if pKey == "" {
				pKey = fmt.Sprintf("printer:%d", i)
			}
			title := name
			if p.IsVirtual {
				title += " [虚拟]"
			}
			connLabel := printerConnectionLabel(p.ConnectionType, p.IsVirtual)
			spec := strings.Join(nonEmpty(connLabel, p.DriverName, p.PortName), " · ")
			attrs, _ := json.Marshal(p)
			key := "printer::" + pKey
			items[key] = InventoryObservedItem{
				DeviceID:       deviceID,
				Category:       "printer",
				ItemKey:        pKey,
				DisplayName:    "打印机 " + title,
				SpecSummary:    spec,
				AttributesJSON: string(attrs),
				Source:         fallbackString(p.Source, payload.Sections.Printers.Source),
				Quality:        QualityObserved,
				State:          ItemStateActive,
				LastSnapshotID: snapID,
				ObservedAt:     collectedAt,
				UpdatedAt:      now,
			}
		}
	}

	// 11. USB Devices & Removable Storage (U盘/移动硬盘 separated into usb_storage for instant lookup & hotplug audit)
	if payload.Sections.USBDevices != nil && payload.Sections.USBDevices.Quality == QualityObserved && payload.Sections.USBDevices.Value != nil {
		observedCats["usb_storage"] = true
		observedCats["usb_device"] = true
		for i, u := range *payload.Sections.USBDevices.Value {
			uKey := strings.TrimSpace(u.USBKey)
			if uKey == "" {
				uKey = fmt.Sprintf("usb:%d", i)
			}
			subCat := strings.ToLower(strings.TrimSpace(u.SubCategory))
			if subCat == "" {
				subCat = "other"
			}
			cat := "usb_device"
			prefix := usbSubCategoryLabel(subCat)
			if subCat == "usb_storage" {
				cat = "usb_storage"
				prefix = "移动存储"
			}
			title := fallbackString(strings.TrimSpace(u.Name), strings.TrimSpace(strings.Join(nonEmpty(u.Manufacturer, u.Product), " ")))
			if title == "" {
				if u.VendorID != "" && u.ProductID != "" {
					title = fmt.Sprintf("USB %s:%s", u.VendorID, u.ProductID)
				} else {
					title = uKey
				}
			}
			vidPid := ""
			if u.VendorID != "" && u.ProductID != "" {
				vidPid = fmt.Sprintf("%s:%s", u.VendorID, u.ProductID)
			}
			capStr := ""
			if u.CapacityBytes > 0 {
				capStr = formatCapacityBytes(u.CapacityBytes)
			}
			speedStr := formatUSBSpeed(u.SpeedMbps)
			spec := strings.Join(nonEmpty(capStr, speedStr, vidPid, u.SerialNo), " · ")
			attrs, _ := json.Marshal(u)
			key := cat + "::" + uKey
			items[key] = InventoryObservedItem{
				DeviceID:       deviceID,
				Category:       cat,
				ItemKey:        uKey,
				DisplayName:    prefix + " " + title,
				SpecSummary:    spec,
				AttributesJSON: string(attrs),
				Source:         fallbackString(u.Source, payload.Sections.USBDevices.Source),
				Quality:        QualityObserved,
				State:          ItemStateActive,
				LastSnapshotID: snapID,
				ObservedAt:     collectedAt,
				UpdatedAt:      now,
			}
		}
	}

	return items, observedCats
}

func diffObservedItems(
	deviceID uint64,
	snapID, prevSnapID string,
	occurredAt time.Time,
	completeness string,
	existingByKey map[string]InventoryObservedItem,
	incomingByKey map[string]InventoryObservedItem,
	observedCategories map[string]bool,
) ([]InventoryChangeEvent, []string) {
	var events []InventoryChangeEvent
	var summaryParts []string

	incomingKeys := make([]string, 0, len(incomingByKey))
	for k := range incomingByKey {
		incomingKeys = append(incomingKeys, k)
	}
	sort.Strings(incomingKeys)

	addedCounts := map[string]int{}
	removedCounts := map[string]int{}

	for _, k := range incomingKeys {
		next := incomingByKey[k]
		prev, existed := existingByKey[k]
		if !existed || prev.State != ItemStateActive {
			beforeState := ValueStateNone
			if existed && prev.State == ItemStateRemoved {
				beforeState = ValueStateRemoved
			}
			events = append(events, InventoryChangeEvent{
				DeviceID:       deviceID,
				SnapshotID:     snapID,
				PrevSnapshotID: prevSnapID,
				Category:       next.Category,
				ItemKey:        next.ItemKey,
				ChangeType:     ChangeAdded,
				FieldLabel:     next.DisplayName,
				BeforeValue:    "",
				AfterValue:     next.SpecSummary,
				BeforeState:    beforeState,
				AfterState:     ValueStateValue,
				Source:         next.Source,
				OccurredAt:     occurredAt,
				AckStatus:      AckStatusUnacked,
			})
			if removableObservedCategories[next.Category] {
				addedCounts[next.Category]++
			} else {
				summaryParts = append(summaryParts, fmt.Sprintf("新增%s（%s）", next.DisplayName, next.SpecSummary))
			}
			continue
		}

		if prev.SpecSummary != next.SpecSummary {
			events = append(events, InventoryChangeEvent{
				DeviceID:       deviceID,
				SnapshotID:     snapID,
				PrevSnapshotID: prevSnapID,
				Category:       next.Category,
				ItemKey:        next.ItemKey,
				ChangeType:     ChangeModified,
				FieldLabel:     next.DisplayName,
				BeforeValue:    prev.SpecSummary,
				AfterValue:     next.SpecSummary,
				BeforeState:    ValueStateValue,
				AfterState:     ValueStateValue,
				Source:         next.Source,
				OccurredAt:     occurredAt,
				AckStatus:      AckStatusUnacked,
			})
			summaryParts = append(summaryParts, fmt.Sprintf("%s %s → %s", next.DisplayName, prev.SpecSummary, next.SpecSummary))
		}
	}

	// Only evaluate removals for categories whose section succeeded AND snapshot did NOT fail!
	if completeness != CompletenessFailed {
		existingKeys := make([]string, 0, len(existingByKey))
		for k := range existingByKey {
			existingKeys = append(existingKeys, k)
		}
		sort.Strings(existingKeys)
		for _, k := range existingKeys {
			prev := existingByKey[k]
			if prev.State != ItemStateActive || !removableObservedCategories[prev.Category] || !observedCategories[prev.Category] {
				continue
			}
			if _, present := incomingByKey[k]; !present {
				events = append(events, InventoryChangeEvent{
					DeviceID:       deviceID,
					SnapshotID:     snapID,
					PrevSnapshotID: prevSnapID,
					Category:       prev.Category,
					ItemKey:        prev.ItemKey,
					ChangeType:     ChangeRemoved,
					FieldLabel:     prev.DisplayName,
					BeforeValue:    prev.SpecSummary,
					AfterValue:     "",
					BeforeState:    ValueStateValue,
					AfterState:     ValueStateRemoved,
					Source:         prev.Source,
					OccurredAt:     occurredAt,
					AckStatus:      AckStatusUnacked,
				})
				removedCounts[prev.Category]++
			}
		}
	}

	summaryOrder := []struct {
		cat  string
		unit string
	}{
		{"disk", "块物理磁盘"},
		{"gpu", "张显卡"},
		{"memory_module", "根内存条"},
		{"nic", "块网卡"},
		{"monitor", "台显示器"},
		{"optical_drive", "台光驱"},
		{"printer", "台打印机"},
		{"usb_storage", "个移动存储"},
		{"usb_device", "个 USB 外设"},
	}
	for _, s := range summaryOrder {
		if n := addedCounts[s.cat]; n > 0 {
			summaryParts = append(summaryParts, fmt.Sprintf("新增 %d %s", n, s.unit))
		}
		if n := removedCounts[s.cat]; n > 0 {
			summaryParts = append(summaryParts, fmt.Sprintf("移除 %d %s", n, s.unit))
		}
	}
	return events, summaryParts
}

func extractItemMetadata(attrsJSON string) (subCategory, serialNo string, isVirtual bool) {
	if strings.TrimSpace(attrsJSON) == "" {
		return "", "", false
	}
	var m map[string]any
	if err := json.Unmarshal([]byte(attrsJSON), &m); err != nil {
		return "", "", false
	}
	if v, ok := m["subCategory"].(string); ok {
		subCategory = v
	}
	for _, key := range []string{"serialNo", "boardSerial", "systemSerial", "wwn", "macAddress"} {
		if v, ok := m[key].(string); ok && strings.TrimSpace(v) != "" {
			serialNo = strings.TrimSpace(v)
			break
		}
	}
	if v, ok := m["isVirtual"].(bool); ok {
		isVirtual = v
	}
	return subCategory, serialNo, isVirtual
}

func loadLocationPathMap(ctx context.Context, db *gorm.DB) map[uint64]string {
	var locs []ops.OpsLocation
	if err := db.WithContext(ctx).Find(&locs).Error; err != nil {
		return map[uint64]string{}
	}
	byID := make(map[uint64]ops.OpsLocation, len(locs))
	for _, l := range locs {
		byID[l.ID] = l
	}
	paths := make(map[uint64]string, len(locs))
	for _, l := range locs {
		parts := []string{}
		cur := l
		seen := map[uint64]bool{}
		for cur.ID != 0 && !seen[cur.ID] {
			seen[cur.ID] = true
			parts = append([]string{cur.Name}, parts...)
			if cur.Pid == 0 {
				break
			}
			parent, ok := byID[cur.Pid]
			if !ok {
				break
			}
			cur = parent
		}
		paths[l.ID] = strings.Join(parts, " / ")
	}
	return paths
}

func printerConnectionLabel(conn string, isVirtual bool) string {
	if isVirtual || strings.EqualFold(conn, "virtual") {
		return "虚拟打印"
	}
	switch strings.ToLower(strings.TrimSpace(conn)) {
	case "usb":
		return "USB"
	case "network":
		return "网络"
	case "local":
		return "本地"
	default:
		return conn
	}
}

func usbSubCategoryLabel(sub string) string {
	switch strings.ToLower(strings.TrimSpace(sub)) {
	case "usb_storage":
		return "移动存储"
	case "printer":
		return "USB 打印机"
	case "optical":
		return "USB 光驱"
	case "smartcard":
		return "智能卡/UKey"
	case "camera":
		return "摄像头"
	case "audio":
		return "音频设备"
	case "hid":
		return "键鼠/HID"
	case "hub":
		return "USB 集线器"
	case "wireless":
		return "无线/蓝牙"
	default:
		return "USB 外设"
	}
}

func formatUSBSpeed(mbps uint32) string {
	switch {
	case mbps >= 10000:
		return fmt.Sprintf("USB 3.2 (%d Gbps)", mbps/1000)
	case mbps >= 5000:
		return "USB 3.0 (5 Gbps)"
	case mbps >= 480:
		return "USB 2.0"
	case mbps > 0:
		return fmt.Sprintf("USB (%d Mbps)", mbps)
	default:
		return ""
	}
}

func formatCPUSpec(c CPUInfo) string {
	parts := []string{}
	if strings.TrimSpace(c.ModelName) != "" {
		parts = append(parts, strings.TrimSpace(c.ModelName))
	} else if arch := strings.TrimSpace(c.Architecture); arch != "" {
		parts = append(parts, arch)
	}
	switch {
	case c.PhysicalCores > 0 && c.LogicalCores > 0:
		parts = append(parts, fmt.Sprintf("%d 核 %d 线程", c.PhysicalCores, c.LogicalCores))
	case c.PhysicalCores > 0:
		parts = append(parts, fmt.Sprintf("%d 核", c.PhysicalCores))
	case c.LogicalCores > 0:
		parts = append(parts, fmt.Sprintf("%d 线程", c.LogicalCores))
	}
	if c.MaxFreqMHz > 0 {
		parts = append(parts, fmt.Sprintf("%.2f GHz", float64(c.MaxFreqMHz)/1000.0))
	}
	return strings.Join(parts, " · ")
}

func formatCapacityBytes(b uint64) string {
	const (
		kib = 1024.0
		mib = 1024.0 * 1024.0
		gib = 1024.0 * 1024.0 * 1024.0
		tib = 1024.0 * 1024.0 * 1024.0 * 1024.0
	)
	fb := float64(b)
	switch {
	case fb >= tib:
		v := fb / tib
		if math.Abs(v-math.Round(v)) < 0.02 {
			return fmt.Sprintf("%.0f TiB", math.Round(v))
		}
		return fmt.Sprintf("%.2f TiB", v)
	case fb >= gib:
		v := fb / gib
		if math.Abs(v-math.Round(v)) < 0.02 {
			return fmt.Sprintf("%.0f GiB", math.Round(v))
		}
		return fmt.Sprintf("%.2f GiB", v)
	case fb >= mib:
		return fmt.Sprintf("%.0f MiB", fb/mib)
	case fb >= kib:
		return fmt.Sprintf("%.0f KiB", fb/kib)
	default:
		return fmt.Sprintf("%d B", b)
	}
}

func nonEmpty(vals ...string) []string {
	out := make([]string, 0, len(vals))
	for _, v := range vals {
		if t := strings.TrimSpace(v); t != "" {
			out = append(out, t)
		}
	}
	return out
}

func fallbackString(s, def string) string {
	if strings.TrimSpace(s) != "" {
		return strings.TrimSpace(s)
	}
	return def
}

var peripheralMoveCategories = map[string]bool{
	"usb_storage":   true,
	"printer":       true,
	"optical_drive": true,
	"usb_device":    true,
	"monitor":       true,
}

func isStableHardwareItemKey(itemKey, serialNo string) bool {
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

// detectCrossDevicePeripheralMoves checks newly appeared peripheral items against
// OpsAsset records owned by OTHER devices, enriching or emitting unacked audit events
// so admins immediately see when an enrolled peripheral is unplugged from Host A and plugged into Host B.
func detectCrossDevicePeripheralMoves(
	tx *gorm.DB,
	deviceID uint64,
	snapshotID, prevSnapshotID string,
	collectedAt time.Time,
	existingByKey map[string]InventoryObservedItem,
	incomingByKey map[string]InventoryObservedItem,
	existingEvents []InventoryChangeEvent,
) ([]InventoryChangeEvent, []string) {
	// Collect newly active peripherals (not previously active on this device).
	type candidate struct {
		item     InventoryObservedItem
		serialNo string
	}
	var candidates []candidate
	for k, item := range incomingByKey {
		if !peripheralMoveCategories[item.Category] || item.State != ItemStateActive {
			continue
		}
		if prev, ok := existingByKey[k]; ok && prev.State == ItemStateActive {
			continue
		}
		_, sn, _ := extractItemMetadata(item.AttributesJSON)
		if !isStableHardwareItemKey(item.ItemKey, sn) {
			continue
		}
		candidates = append(candidates, candidate{item: item, serialNo: sn})
	}
	if len(candidates) == 0 {
		return nil, nil
	}

	var otherAssets []ops.OpsAsset
	if err := tx.Model(&ops.OpsAsset{}).
		Select("id, device_id, asset_code, asset_name, observed_item_key, serial_no").
		Where("status = ? AND device_id <> ? AND (serial_no <> '' OR observed_item_key <> '')", ops.StatusEnabled, deviceID).
		Find(&otherAssets).Error; err != nil || len(otherAssets) == 0 {
		return nil, nil
	}

	bySerial := make(map[string]ops.OpsAsset, len(otherAssets))
	byStableKey := make(map[string]ops.OpsAsset, len(otherAssets))
	otherDevIDs := make([]uint64, 0, len(otherAssets))
	seenDev := map[uint64]bool{}
	for _, a := range otherAssets {
		if sn := strings.ToLower(strings.TrimSpace(a.SerialNo)); sn != "" {
			bySerial[sn] = a
		}
		if ik := strings.ToLower(strings.TrimSpace(a.ObservedItemKey)); ik != "" && isStableHardwareItemKey(ik, a.SerialNo) {
			byStableKey[ik] = a
		}
		if a.DeviceID > 0 && !seenDev[a.DeviceID] {
			seenDev[a.DeviceID] = true
			otherDevIDs = append(otherDevIDs, a.DeviceID)
		}
	}

	devNames := map[uint64]string{}
	if len(otherDevIDs) > 0 {
		var devs []ops.OpsDevice
		if err := tx.Select("id, name, hostname").Where("id IN ?", otherDevIDs).Find(&devs).Error; err == nil {
			for _, d := range devs {
				devNames[d.ID] = fallbackString(d.Name, d.Hostname)
			}
		}
	}

	// Track which (category, itemKey) already have an added event in existingEvents so we enrich in place.
	existingEventIdx := make(map[string]int, len(existingEvents))
	for idx, ev := range existingEvents {
		if ev.ChangeType == ChangeAdded {
			existingEventIdx[ev.Category+"::"+ev.ItemKey] = idx
		}
	}

	var extraEvents []InventoryChangeEvent
	var summaries []string

	for _, c := range candidates {
		var matched ops.OpsAsset
		ok := false
		if sn := strings.ToLower(strings.TrimSpace(c.serialNo)); sn != "" {
			matched, ok = bySerial[sn]
		}
		if !ok {
			matched, ok = byStableKey[strings.ToLower(strings.TrimSpace(c.item.ItemKey))]
		}
		if !ok {
			continue
		}
		origDevName := devNames[matched.DeviceID]
		if origDevName == "" {
			origDevName = fmt.Sprintf("设备 #%d", matched.DeviceID)
		}
		beforeNote := fmt.Sprintf("原归属终端：%s（已入账 %s）", origDevName, matched.AssetCode)
		afterNote := c.item.SpecSummary
		if afterNote != "" {
			afterNote = fmt.Sprintf("跨机接入本机 · %s", afterNote)
		} else {
			afterNote = "跨机接入本机（归属不一致，请核查或过户）"
		}
		label := fmt.Sprintf("[跨机接入] %s", c.item.DisplayName)
		summaries = append(summaries, fmt.Sprintf("跨机接入已入账外设「%s」（原属 %s）", c.item.DisplayName, origDevName))

		evKey := c.item.Category + "::" + c.item.ItemKey
		if idx, exists := existingEventIdx[evKey]; exists {
			existingEvents[idx].FieldLabel = label
			existingEvents[idx].BeforeValue = beforeNote
			existingEvents[idx].AfterValue = afterNote
			continue
		}
		extraEvents = append(extraEvents, InventoryChangeEvent{
			DeviceID:       deviceID,
			SnapshotID:     snapshotID,
			PrevSnapshotID: prevSnapshotID,
			Category:       c.item.Category,
			ItemKey:        c.item.ItemKey,
			ChangeType:     ChangeAdded,
			FieldLabel:     label,
			BeforeValue:    beforeNote,
			AfterValue:     afterNote,
			BeforeState:    "enrolled_elsewhere",
			AfterState:     ItemStateActive,
			Source:         c.item.Source,
			OccurredAt:     collectedAt,
			AckStatus:      AckStatusUnacked,
		})
	}
	return extraEvents, summaries
}
