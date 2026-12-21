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
)

type DeviceAuthenticator interface {
	AuthenticateDevice(ctx context.Context, deviceUUID, credential string) (*enrollment.DeviceEnrollment, error)
}

type Service struct {
	db   *gorm.DB
	auth DeviceAuthenticator
}

func NewService(db *gorm.DB, auth DeviceAuthenticator) *Service {
	return &Service{db: db, auth: auth}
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

		// Load current active observed items (separate from manual OpsAsset ledger!)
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

		// Mark confirmed disk removals ONLY when disks section was observed cleanly (not partial/failed).
		if !isBaseline && completeness != CompletenessFailed && observedCategories["disk"] {
			for k, prev := range existingByKey {
				if prev.Category != "disk" || prev.State != ItemStateActive {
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
	DeviceID     uint64
	LocationID   uint64
	DepartmentID int64
	Keyword      string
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
	if scope.LocationID > 0 || scope.DepartmentID > 0 || keyword != "" {
		devices := s.db.WithContext(ctx).Model(&ops.OpsDevice{}).Select("id")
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
	deviceIDs := make([]uint64, 0, len(snaps))
	bySnap := make(map[snapshotKey][]InventoryChangeEvent, len(snaps))
	for _, sn := range snaps {
		snapIDs = append(snapIDs, sn.SnapshotID)
		deviceIDs = append(deviceIDs, sn.DeviceID)
		bySnap[snapshotKey{sn.DeviceID, sn.SnapshotID}] = nil
	}
	var events []InventoryChangeEvent
	if err := s.db.WithContext(ctx).Where("device_id IN ? AND snapshot_id IN ?", deviceIDs, snapIDs).
		Order("id ASC").Find(&events).Error; err != nil {
		return nil, err
	}
	for _, ev := range events {
		key := snapshotKey{ev.DeviceID, ev.SnapshotID}
		if _, selected := bySnap[key]; selected {
			bySnap[key] = append(bySnap[key], ev)
		}
	}

	out := make([]ChangeBatchDTO, 0, len(snaps))
	for _, sn := range snaps {
		evs := bySnap[snapshotKey{sn.DeviceID, sn.SnapshotID}]
		if evs == nil {
			evs = []InventoryChangeEvent{}
		}
		out = append(out, ChangeBatchDTO{
			DeviceID:      sn.DeviceID,
			SnapshotID:    sn.SnapshotID,
			CollectedAt:   sn.CollectedAt,
			ReceivedAt:    sn.ReceivedAt,
			Completeness:  sn.Completeness,
			IsBaseline:    sn.IsBaseline,
			ChangeSummary: sn.ChangeSummary,
			AddedCount:    sn.AddedCount,
			RemovedCount:  sn.RemovedCount,
			ModifiedCount: sn.ModifiedCount,
			Events:        evs,
		})
	}
	return out, nil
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

	// 2. CPU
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

	// 3. Memory: strictly keep OS-visible capacity and Physical installed capacity separate!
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

	// 4. Physical Disks (whole disks only; partitions never mixed in)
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

	// 5. GPUs (optional section; omitted by older clients)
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

	// Sort keys for deterministic diff ordering
	incomingKeys := make([]string, 0, len(incomingByKey))
	for k := range incomingByKey {
		incomingKeys = append(incomingKeys, k)
	}
	sort.Strings(incomingKeys)

	addedDisks := 0
	removedDisks := 0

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
			})
			if next.Category == "disk" {
				addedDisks++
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
			})
			summaryParts = append(summaryParts, fmt.Sprintf("%s %s → %s", next.DisplayName, prev.SpecSummary, next.SpecSummary))
		}
	}

	// Only evaluate disk removals if disk collection succeeded AND snapshot did NOT fail!
	if completeness != CompletenessFailed && observedCategories["disk"] {
		existingKeys := make([]string, 0, len(existingByKey))
		for k := range existingByKey {
			existingKeys = append(existingKeys, k)
		}
		sort.Strings(existingKeys)
		for _, k := range existingKeys {
			prev := existingByKey[k]
			if prev.Category != "disk" || prev.State != ItemStateActive {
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
				})
				removedDisks++
			}
		}
	}

	if addedDisks > 0 {
		summaryParts = append(summaryParts, fmt.Sprintf("新增 %d 块物理磁盘", addedDisks))
	}
	if removedDisks > 0 {
		summaryParts = append(summaryParts, fmt.Sprintf("移除 %d 块物理磁盘", removedDisks))
	}
	return events, summaryParts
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

// FormatCapacityBytes formats bytes in a stable human-readable binary unit
// (e.g. "16 GB", "32 GB", "512 GB", "15.7 GiB") for diff comparison & summaries.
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
