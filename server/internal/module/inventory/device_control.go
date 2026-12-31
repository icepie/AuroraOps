package inventory

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"auroraops/internal/module/ops"
	"auroraops/internal/module/system"
	"auroraops/internal/pkg/agentproto"
	"gorm.io/gorm"
)

// PolicyPusher abstracts tunnel frame push without creating an import cycle.
type PolicyPusher interface {
	HasAgentChannel(deviceID uint64) bool
	SendFrame(deviceID uint64, frame agentproto.Frame) error
}

const (
	ControlModeAuditOnly     = "audit_only"
	ControlModeReadOnly      = "read_only"
	ControlModeWhitelistOnly = "whitelist_only"
	ControlModeBlockAll      = "block_all"
)

type PeripheralControlRule struct {
	Category string `json:"category"`
	Mode     string `json:"mode"`
}

var defaultControlCategories = []string{
	"usb_storage",
	"mtp_ptp",
	"usb_network",
	"printer",
	"optical_drive",
	"bluetooth",
	"camera_audio",
	"usb_device",
}

var readOnlySupportedCategories = map[string]bool{
	"usb_storage":   true,
	"optical_drive": true,
}

func DefaultPeripheralControlRules() []PeripheralControlRule {
	out := make([]PeripheralControlRule, 0, len(defaultControlCategories))
	for _, cat := range defaultControlCategories {
		out = append(out, PeripheralControlRule{
			Category: cat,
			Mode:     ControlModeAuditOnly,
		})
	}
	return out
}

func normalizeControlMode(category, mode string) string {
	m := strings.ToLower(strings.TrimSpace(mode))
	switch m {
	case ControlModeAuditOnly, ControlModeWhitelistOnly, ControlModeBlockAll:
		return m
	case ControlModeReadOnly:
		if readOnlySupportedCategories[category] {
			return m
		}
		return ControlModeAuditOnly
	default:
		return ControlModeAuditOnly
	}
}

func normalizeControlRules(in []PeripheralControlRule) []PeripheralControlRule {
	byCat := make(map[string]string, len(in))
	for _, r := range in {
		cat := strings.ToLower(strings.TrimSpace(r.Category))
		if cat == "" {
			continue
		}
		byCat[cat] = normalizeControlMode(cat, r.Mode)
	}
	out := make([]PeripheralControlRule, 0, len(defaultControlCategories))
	for _, cat := range defaultControlCategories {
		mode := ControlModeAuditOnly
		if v, ok := byCat[cat]; ok {
			mode = v
		}
		out = append(out, PeripheralControlRule{Category: cat, Mode: mode})
	}
	return out
}

func normalizeScopeType(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "global", "location", "department", "device":
		return strings.ToLower(strings.TrimSpace(raw))
	default:
		return "global"
	}
}

type PeripheralPolicyDTO struct {
	ScopeType      string                  `json:"scopeType"`
	ScopeID        uint64                  `json:"scopeId"`
	Inherited      bool                    `json:"inherited"`
	Enabled        bool                    `json:"enabled"`
	PreferKylinKSC bool                    `json:"preferKylinKsc"`
	Rules          []PeripheralControlRule `json:"rules"`
	UpdatedBy      string                  `json:"updatedBy,omitempty"`
	UpdatedAt      *time.Time              `json:"updatedAt,omitempty"`
}

type EffectiveWhitelistEntry struct {
	ID       uint64 `json:"id"`
	Category string `json:"category"`
	Label    string `json:"label"`
	VID      string `json:"vid"`
	PID      string `json:"pid"`
	SerialNo string `json:"serialNo"`
}

type EffectiveTempAllowDTO struct {
	ID         uint64    `json:"id"`
	DeviceID   uint64    `json:"deviceId"`
	DeviceName string    `json:"deviceName,omitempty"`
	Categories []string  `json:"categories"`
	Reason     string    `json:"reason"`
	ExpiresAt  time.Time `json:"expiresAt"`
	CreatedBy  string    `json:"createdBy,omitempty"`
	CreatedAt  time.Time `json:"createdAt"`
}

type EffectivePeripheralPolicyDTO struct {
	DeviceID       uint64                   `json:"deviceId"`
	PreferKylinKSC bool                     `json:"preferKylinKsc"`
	Rules          []PeripheralControlRule  `json:"rules"`
	Whitelist      []EffectiveWhitelistEntry `json:"whitelist"`
	TempAllow      *EffectiveTempAllowDTO   `json:"tempAllow,omitempty"`
	Receipt        *PeripheralPolicyReceipt `json:"receipt,omitempty"`
	UpdatedAt      int64                    `json:"updatedAt"`
}

type PeripheralControlSummaryDTO struct {
	DiscoveredPeripherals int64 `json:"discoveredPeripherals"`
	MismatchCount         int64 `json:"mismatchCount"`
	WhitelistCount        int64 `json:"whitelistCount"`
	Blocked24hCount       int64 `json:"blocked24hCount"`
	TempAllowActiveCount  int64 `json:"tempAllowActiveCount"`
	StrictPolicyCount     int64 `json:"strictPolicyCount"`
}

type PeripheralEventRowDTO struct {
	PeripheralAuditEvent
	DeviceName string `json:"deviceName"`
	Hostname   string `json:"hostname"`
	IP         string `json:"ip"`
}

func (s *Service) WithPolicyPusher(p PolicyPusher) *Service {
	s.pusher = p
	return s
}

func decodePolicyRules(raw string) []PeripheralControlRule {
	if strings.TrimSpace(raw) == "" {
		return DefaultPeripheralControlRules()
	}
	var parsed []PeripheralControlRule
	if err := json.Unmarshal([]byte(raw), &parsed); err != nil {
		return DefaultPeripheralControlRules()
	}
	return normalizeControlRules(parsed)
}

func (s *Service) GetScopedControlPolicy(ctx context.Context, scopeType string, scopeID uint64) (*PeripheralPolicyDTO, error) {
	st := normalizeScopeType(scopeType)
	if st == "global" {
		scopeID = 0
	}
	var row PeripheralControlPolicy
	err := s.db.WithContext(ctx).
		Where("scope_type = ? AND scope_id = ?", st, scopeID).
		First(&row).Error
	if err == nil {
		ts := row.UpdatedAt
		return &PeripheralPolicyDTO{
			ScopeType:      st,
			ScopeID:        scopeID,
			Inherited:      st != "global" && !row.Enabled,
			Enabled:        row.Enabled,
			PreferKylinKSC: row.PreferKylinKSC,
			Rules:          decodePolicyRules(row.RulesJSON),
			UpdatedBy:      row.UpdatedBy,
			UpdatedAt:      &ts,
		}, nil
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, err
	}

	// Fallback to global policy rules for display when a child scope has no override yet.
	rules := DefaultPeripheralControlRules()
	preferKSC := true
	if st != "global" {
		var globalRow PeripheralControlPolicy
		if gErr := s.db.WithContext(ctx).Where("scope_type = ? AND scope_id = ?", "global", 0).First(&globalRow).Error; gErr == nil {
			rules = decodePolicyRules(globalRow.RulesJSON)
			preferKSC = globalRow.PreferKylinKSC
		}
	}
	return &PeripheralPolicyDTO{
		ScopeType:      st,
		ScopeID:        scopeID,
		Inherited:      st != "global",
		Enabled:        st == "global",
		PreferKylinKSC: preferKSC,
		Rules:          rules,
	}, nil
}

type SavePeripheralPolicyInput struct {
	ScopeType      string                  `json:"scopeType"`
	ScopeID        uint64                  `json:"scopeId"`
	Enabled        bool                    `json:"enabled"`
	PreferKylinKSC bool                    `json:"preferKylinKsc"`
	Rules          []PeripheralControlRule `json:"rules"`
	TrialDeviceIDs []uint64                `json:"trialDeviceIds"`
	Actor          string                  `json:"-"`
}

type SavePeripheralPolicyResult struct {
	Policy         PeripheralPolicyDTO `json:"policy"`
	AffectedOnline int                 `json:"affectedOnline"`
	PushedCount    int                 `json:"pushedCount"`
}

func (s *Service) SaveControlPolicy(ctx context.Context, in SavePeripheralPolicyInput) (*SavePeripheralPolicyResult, error) {
	st := normalizeScopeType(in.ScopeType)
	scopeID := in.ScopeID
	if st == "global" {
		scopeID = 0
		in.Enabled = true
	}
	rules := normalizeControlRules(in.Rules)
	rawRules, _ := json.Marshal(rules)
	now := time.Now().UTC()

	// Trial rollout mode: create/update per-device override policies for selected test devices only.
	if len(in.TrialDeviceIDs) > 0 {
		pushed := 0
		online := 0
		for _, devID := range in.TrialDeviceIDs {
			if devID == 0 {
				continue
			}
			if err := s.upsertPolicyRow(ctx, "device", devID, true, in.PreferKylinKSC, string(rawRules), in.Actor, now); err != nil {
				return nil, err
			}
			if s.pusher != nil && s.pusher.HasAgentChannel(devID) {
				online++
				if s.PushEffectivePolicyToDevice(ctx, devID) == nil {
					pushed++
				}
			}
		}
		dto, err := s.GetScopedControlPolicy(ctx, st, scopeID)
		if err != nil {
			return nil, err
		}
		return &SavePeripheralPolicyResult{
			Policy:         *dto,
			AffectedOnline: online,
			PushedCount:    pushed,
		}, nil
	}

	if err := s.upsertPolicyRow(ctx, st, scopeID, in.Enabled, in.PreferKylinKSC, string(rawRules), in.Actor, now); err != nil {
		return nil, err
	}

	online, pushed := s.pushPolicyToScope(ctx, st, scopeID)
	dto, err := s.GetScopedControlPolicy(ctx, st, scopeID)
	if err != nil {
		return nil, err
	}
	return &SavePeripheralPolicyResult{
		Policy:         *dto,
		AffectedOnline: online,
		PushedCount:    pushed,
	}, nil
}

func (s *Service) upsertPolicyRow(
	ctx context.Context,
	scopeType string,
	scopeID uint64,
	enabled bool,
	preferKSC bool,
	rulesJSON string,
	actor string,
	now time.Time,
) error {
	var row PeripheralControlPolicy
	err := s.db.WithContext(ctx).
		Where("scope_type = ? AND scope_id = ?", scopeType, scopeID).
		First(&row).Error
	if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
		return err
	}
	row.ScopeType = scopeType
	row.ScopeID = scopeID
	row.Enabled = enabled
	row.PreferKylinKSC = preferKSC
	row.RulesJSON = rulesJSON
	row.UpdatedBy = strings.TrimSpace(actor)
	row.UpdatedAt = now
	if row.ID == 0 {
		return s.db.WithContext(ctx).Create(&row).Error
	}
	return s.db.WithContext(ctx).Save(&row).Error
}

func (s *Service) ResolveEffectivePolicy(ctx context.Context, deviceID uint64) (*EffectivePeripheralPolicyDTO, error) {
	var dev ops.OpsDevice
	if err := s.db.WithContext(ctx).First(&dev, deviceID).Error; err != nil {
		return nil, err
	}

	// Collect scope chain from lowest to highest precedence: global -> location -> department -> device
	var policies []PeripheralControlPolicy
	_ = s.db.WithContext(ctx).Where("enabled = ?", true).Find(&policies).Error
	policyByKey := make(map[string]PeripheralControlPolicy, len(policies))
	for _, p := range policies {
		policyByKey[fmt.Sprintf("%s:%d", p.ScopeType, p.ScopeID)] = p
	}

	merged := make(map[string]string, len(defaultControlCategories))
	for _, r := range DefaultPeripheralControlRules() {
		merged[r.Category] = r.Mode
	}
	preferKSC := true
	var latestUpdated time.Time

	applyPol := func(p PeripheralControlPolicy) {
		preferKSC = p.PreferKylinKSC
		if p.UpdatedAt.After(latestUpdated) {
			latestUpdated = p.UpdatedAt
		}
		for _, r := range decodePolicyRules(p.RulesJSON) {
			merged[r.Category] = r.Mode
		}
	}

	if p, ok := policyByKey["global:0"]; ok {
		applyPol(p)
	}
	if dev.LocationID > 0 {
		for _, locID := range s.locationAncestorChain(ctx, dev.LocationID) {
			if p, ok := policyByKey[fmt.Sprintf("location:%d", locID)]; ok {
				applyPol(p)
			}
		}
	}
	if dev.DepartmentID > 0 {
		for _, deptID := range s.departmentAncestorChain(ctx, dev.DepartmentID) {
			if p, ok := policyByKey[fmt.Sprintf("department:%d", deptID)]; ok {
				applyPol(p)
			}
		}
	}
	if p, ok := policyByKey[fmt.Sprintf("device:%d", dev.ID)]; ok {
		applyPol(p)
	}

	rules := make([]PeripheralControlRule, 0, len(defaultControlCategories))
	for _, cat := range defaultControlCategories {
		rules = append(rules, PeripheralControlRule{
			Category: cat,
			Mode:     normalizeControlMode(cat, merged[cat]),
		})
	}

	// Active whitelist entries applicable to this device
	now := time.Now().UTC()
	var wlRows []PeripheralWhitelistItem
	_ = s.db.WithContext(ctx).
		Where("enabled = ? AND (expires_at IS NULL OR expires_at > ?)", true, now).
		Order("id DESC").
		Find(&wlRows).Error

	locSet := make(map[uint64]bool)
	for _, id := range s.locationAncestorChain(ctx, dev.LocationID) {
		locSet[id] = true
	}
	deptSet := make(map[int64]bool)
	for _, id := range s.departmentAncestorChain(ctx, dev.DepartmentID) {
		deptSet[id] = true
	}

	whitelist := make([]EffectiveWhitelistEntry, 0, len(wlRows))
	for _, w := range wlRows {
		applies := false
		switch w.ScopeType {
		case "", "global":
			applies = true
		case "location":
			applies = locSet[w.ScopeID]
		case "department":
			applies = deptSet[int64(w.ScopeID)]
		case "device":
			applies = w.ScopeID == dev.ID
		}
		if !applies {
			continue
		}
		if w.UpdatedAt.After(latestUpdated) {
			latestUpdated = w.UpdatedAt
		}
		whitelist = append(whitelist, EffectiveWhitelistEntry{
			ID:       w.ID,
			Category: w.Category,
			Label:    w.Label,
			VID:      strings.ToLower(strings.TrimSpace(w.VID)),
			PID:      strings.ToLower(strings.TrimSpace(w.PID)),
			SerialNo: strings.TrimSpace(w.SerialNo),
		})
	}

	// Active temp allow for this device
	var tempAllowDTO *EffectiveTempAllowDTO
	var ta PeripheralTempAllow
	if err := s.db.WithContext(ctx).
		Where("device_id = ? AND revoked = ? AND expires_at > ?", dev.ID, false, now).
		Order("expires_at DESC").
		First(&ta).Error; err == nil {
		var cats []string
		_ = json.Unmarshal([]byte(ta.CategoriesJSON), &cats)
		if ta.CreatedAt.After(latestUpdated) {
			latestUpdated = ta.CreatedAt
		}
		tempAllowDTO = &EffectiveTempAllowDTO{
			ID:         ta.ID,
			DeviceID:   ta.DeviceID,
			DeviceName: fallbackString(dev.Name, dev.Hostname),
			Categories: cats,
			Reason:     ta.Reason,
			ExpiresAt:  ta.ExpiresAt,
			CreatedBy:  ta.CreatedBy,
			CreatedAt:  ta.CreatedAt,
		}
	}

	var receiptPtr *PeripheralPolicyReceipt
	var receipt PeripheralPolicyReceipt
	if err := s.db.WithContext(ctx).Where("device_id = ?", dev.ID).First(&receipt).Error; err == nil {
		receiptPtr = &receipt
	}
	if latestUpdated.IsZero() {
		latestUpdated = now
	}

	return &EffectivePeripheralPolicyDTO{
		DeviceID:       dev.ID,
		PreferKylinKSC: preferKSC,
		Rules:          rules,
		Whitelist:      whitelist,
		TempAllow:      tempAllowDTO,
		Receipt:        receiptPtr,
		UpdatedAt:      latestUpdated.Unix(),
	}, nil
}

func (s *Service) locationAncestorChain(ctx context.Context, locID uint64) []uint64 {
	if locID == 0 {
		return nil
	}
	var all []ops.OpsLocation
	if err := s.db.WithContext(ctx).Select("id, pid").Find(&all).Error; err != nil {
		return []uint64{locID}
	}
	parent := make(map[uint64]uint64, len(all))
	for _, l := range all {
		parent[l.ID] = l.Pid
	}
	var rev []uint64
	seen := map[uint64]bool{}
	cur := locID
	for cur > 0 && !seen[cur] {
		seen[cur] = true
		rev = append(rev, cur)
		cur = parent[cur]
	}
	for i, j := 0, len(rev)-1; i < j; i, j = i+1, j-1 {
		rev[i], rev[j] = rev[j], rev[i]
	}
	return rev
}

func (s *Service) departmentAncestorChain(ctx context.Context, deptID int64) []int64 {
	if deptID <= 0 {
		return nil
	}
	var all []system.AdminDept
	if err := s.db.WithContext(ctx).Select("id, pid").Find(&all).Error; err != nil {
		return []int64{deptID}
	}
	parent := make(map[int64]int64, len(all))
	for _, d := range all {
		parent[d.ID] = d.Pid
	}
	var rev []int64
	seen := map[int64]bool{}
	cur := deptID
	for cur > 0 && !seen[cur] {
		seen[cur] = true
		rev = append(rev, cur)
		cur = parent[cur]
	}
	for i, j := 0, len(rev)-1; i < j; i, j = i+1, j-1 {
		rev[i], rev[j] = rev[j], rev[i]
	}
	return rev
}

func (s *Service) PushEffectivePolicyToDevice(ctx context.Context, deviceID uint64) error {
	if s.pusher == nil || deviceID == 0 || !s.pusher.HasAgentChannel(deviceID) {
		return nil
	}
	eff, err := s.ResolveEffectivePolicy(ctx, deviceID)
	if err != nil {
		return err
	}
	raw, err := json.Marshal(eff)
	if err != nil {
		return err
	}
	return s.pusher.SendFrame(deviceID, agentproto.Frame{
		Type:    agentproto.FramePeripheralPolicy,
		Payload: raw,
	})
}

func (s *Service) OnDeviceOnlinePeripheralPolicy(ctx context.Context, deviceID uint64) {
	if err := s.PushEffectivePolicyToDevice(ctx, deviceID); err != nil {
		slog.Debug("push peripheral policy on online skipped", "deviceId", deviceID, "err", err)
	}
}

func (s *Service) pushPolicyToScope(ctx context.Context, scopeType string, scopeID uint64) (int, int) {
	if s.pusher == nil {
		return 0, 0
	}
	devQ := s.db.WithContext(ctx).Model(&ops.OpsDevice{}).Select("id")
	switch scopeType {
	case "device":
		devQ = devQ.Where("id = ?", scopeID)
	case "location":
		if scopeID > 0 {
			if ids, err := ops.LocationSubtreeIDs(ctx, s.db, scopeID); err == nil && len(ids) > 0 {
				devQ = devQ.Where("location_id IN ?", ids)
			}
		}
	case "department":
		if scopeID > 0 {
			if deptIDs, err := system.DeviceDepartmentIDs(ctx, s.db, int64(scopeID)); err == nil && len(deptIDs) > 0 {
				devQ = devQ.Where("department_id IN ?", deptIDs)
			} else {
				return 0, 0
			}
		}
	}
	var devices []ops.OpsDevice
	if err := devQ.Find(&devices).Error; err != nil {
		return 0, 0
	}
	online, pushed := 0, 0
	for _, dev := range devices {
		if s.pusher.HasAgentChannel(dev.ID) {
			online++
			if err := s.PushEffectivePolicyToDevice(ctx, dev.ID); err == nil {
				pushed++
			}
		}
	}
	return online, pushed
}

// ---------- Whitelist CRUD ----------

func (s *Service) ListWhitelist(ctx context.Context, category, keyword string) ([]PeripheralWhitelistItem, error) {
	q := s.db.WithContext(ctx).Model(&PeripheralWhitelistItem{})
	if c := strings.TrimSpace(category); c != "" && c != "all" {
		q = q.Where("category = ?", c)
	}
	var rows []PeripheralWhitelistItem
	if err := q.Order("id DESC").Find(&rows).Error; err != nil {
		return nil, err
	}
	kw := strings.ToLower(strings.TrimSpace(keyword))
	if kw == "" {
		return rows, nil
	}
	out := make([]PeripheralWhitelistItem, 0, len(rows))
	for _, r := range rows {
		hay := strings.ToLower(strings.Join([]string{r.Label, r.VID, r.PID, r.SerialNo, r.Remark, r.Category}, " "))
		if strings.Contains(hay, kw) {
			out = append(out, r)
		}
	}
	return out, nil
}

type SaveWhitelistInput struct {
	ID        uint64     `json:"id"`
	Category  string     `json:"category"`
	Label     string     `json:"label"`
	VID       string     `json:"vid"`
	PID       string     `json:"pid"`
	SerialNo  string     `json:"serialNo"`
	ScopeType string     `json:"scopeType"`
	ScopeID   uint64     `json:"scopeId"`
	Enabled   *bool      `json:"enabled"`
	ExpiresAt *time.Time `json:"expiresAt"`
	Remark    string     `json:"remark"`
	Actor     string     `json:"-"`
}

func (s *Service) SaveWhitelistItem(ctx context.Context, in SaveWhitelistInput) (*PeripheralWhitelistItem, error) {
	cat := strings.ToLower(strings.TrimSpace(in.Category))
	if cat == "" {
		cat = "usb_storage"
	}
	vid := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(in.VID), "0x"))
	pid := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(in.PID), "0x"))
	serial := strings.TrimSpace(in.SerialNo)
	if vid == "" && pid == "" && serial == "" {
		return nil, fmt.Errorf("必须至少填写 VID:PID 或硬件序列号")
	}
	label := strings.TrimSpace(in.Label)
	if label == "" {
		if serial != "" {
			label = serial
		} else {
			label = fmt.Sprintf("USB %s:%s", vid, pid)
		}
	}
	st := normalizeScopeType(in.ScopeType)
	scopeID := in.ScopeID
	if st == "global" {
		scopeID = 0
	}
	enabled := true
	if in.Enabled != nil {
		enabled = *in.Enabled
	}
	now := time.Now().UTC()

	var row PeripheralWhitelistItem
	if in.ID > 0 {
		if err := s.db.WithContext(ctx).First(&row, in.ID).Error; err != nil {
			return nil, err
		}
	} else {
		row.CreatedBy = strings.TrimSpace(in.Actor)
		row.CreatedAt = now
	}
	row.Category = cat
	row.Label = label
	row.VID = vid
	row.PID = pid
	row.SerialNo = serial
	row.ScopeType = st
	row.ScopeID = scopeID
	row.Enabled = enabled
	row.ExpiresAt = in.ExpiresAt
	row.Remark = strings.TrimSpace(in.Remark)
	row.UpdatedAt = now

	if row.ID == 0 {
		if err := s.db.WithContext(ctx).Create(&row).Error; err != nil {
			return nil, err
		}
	} else {
		if err := s.db.WithContext(ctx).Save(&row).Error; err != nil {
			return nil, err
		}
	}
	go s.pushPolicyToScope(context.Background(), row.ScopeType, row.ScopeID)
	return &row, nil
}

func (s *Service) DeleteWhitelistItem(ctx context.Context, id uint64) error {
	var row PeripheralWhitelistItem
	if err := s.db.WithContext(ctx).First(&row, id).Error; err != nil {
		return err
	}
	if err := s.db.WithContext(ctx).Delete(&row).Error; err != nil {
		return err
	}
	go s.pushPolicyToScope(context.Background(), row.ScopeType, row.ScopeID)
	return nil
}

// ---------- Temp Allow ----------

type GrantTempAllowInput struct {
	DeviceID        uint64   `json:"deviceId"`
	DurationMinutes int      `json:"durationMinutes"`
	Categories      []string `json:"categories"`
	Reason          string   `json:"reason"`
	Actor           string   `json:"-"`
}

func (s *Service) GrantTempAllow(ctx context.Context, in GrantTempAllowInput) (*EffectiveTempAllowDTO, error) {
	if in.DeviceID == 0 {
		return nil, fmt.Errorf("必须指定目标终端")
	}
	var dev ops.OpsDevice
	if err := s.db.WithContext(ctx).First(&dev, in.DeviceID).Error; err != nil {
		return nil, err
	}
	mins := in.DurationMinutes
	if mins <= 0 {
		mins = 30
	}
	if mins > 24*60 {
		mins = 24 * 60
	}
	cats := in.Categories
	if len(cats) == 0 {
		cats = append([]string{}, defaultControlCategories...)
	}
	rawCats, _ := json.Marshal(cats)
	now := time.Now().UTC()
	row := PeripheralTempAllow{
		DeviceID:       dev.ID,
		CategoriesJSON: string(rawCats),
		Reason:         strings.TrimSpace(in.Reason),
		ExpiresAt:      now.Add(time.Duration(mins) * time.Minute),
		Revoked:        false,
		CreatedBy:      strings.TrimSpace(in.Actor),
		CreatedAt:      now,
	}
	if err := s.db.WithContext(ctx).Create(&row).Error; err != nil {
		return nil, err
	}
	_ = s.db.WithContext(ctx).Create(&PeripheralAuditEvent{
		DeviceID:    dev.ID,
		Action:      "temp_allowed",
		Category:    strings.Join(cats, ","),
		DisplayName: fmt.Sprintf("临时放行 %d 分钟", mins),
		PolicyMode:  "temp_allow",
		Engine:      "server",
		Message:     strings.TrimSpace(in.Reason),
		OccurredAt:  now,
		CreatedAt:   now,
	}).Error
	go func() { _ = s.PushEffectivePolicyToDevice(context.Background(), dev.ID) }()
	return &EffectiveTempAllowDTO{
		ID:         row.ID,
		DeviceID:   row.DeviceID,
		DeviceName: fallbackString(dev.Name, dev.Hostname),
		Categories: cats,
		Reason:     row.Reason,
		ExpiresAt:  row.ExpiresAt,
		CreatedBy:  row.CreatedBy,
		CreatedAt:  row.CreatedAt,
	}, nil
}

func (s *Service) RevokeTempAllow(ctx context.Context, id uint64, deviceID uint64) error {
	q := s.db.WithContext(ctx).Model(&PeripheralTempAllow{}).Where("revoked = ?", false)
	if id > 0 {
		var row PeripheralTempAllow
		if err := s.db.WithContext(ctx).First(&row, id).Error; err == nil {
			deviceID = row.DeviceID
		}
		q = q.Where("id = ?", id)
	} else if deviceID > 0 {
		q = q.Where("device_id = ?", deviceID)
	} else {
		return fmt.Errorf("必须指定临时放行记录或设备 ID")
	}
	if err := q.Update("revoked", true).Error; err != nil {
		return err
	}
	if deviceID > 0 {
		go func() { _ = s.PushEffectivePolicyToDevice(context.Background(), deviceID) }()
	}
	return nil
}

func (s *Service) ListActiveTempAllows(ctx context.Context) ([]EffectiveTempAllowDTO, error) {
	now := time.Now().UTC()
	var rows []PeripheralTempAllow
	if err := s.db.WithContext(ctx).
		Where("revoked = ? AND expires_at > ?", false, now).
		Order("expires_at ASC").
		Find(&rows).Error; err != nil {
		return nil, err
	}
	devNames := s.loadDeviceNameMap(ctx)
	out := make([]EffectiveTempAllowDTO, 0, len(rows))
	for _, r := range rows {
		var cats []string
		_ = json.Unmarshal([]byte(r.CategoriesJSON), &cats)
		out = append(out, EffectiveTempAllowDTO{
			ID:         r.ID,
			DeviceID:   r.DeviceID,
			DeviceName: devNames[r.DeviceID],
			Categories: cats,
			Reason:     r.Reason,
			ExpiresAt:  r.ExpiresAt,
			CreatedBy:  r.CreatedBy,
			CreatedAt:  r.CreatedAt,
		})
	}
	return out, nil
}

// ---------- Receipts, Audit Events & Summary ----------

type PolicyAckPayload struct {
	Engine           string `json:"engine"`
	KylinKSCStatus   string `json:"kylinKscStatus"`
	AppliedRuleCount int    `json:"appliedRuleCount"`
	Error            string `json:"error"`
}

func (s *Service) RecordPolicyAck(ctx context.Context, deviceID uint64, raw json.RawMessage) {
	if deviceID == 0 || len(raw) == 0 {
		return
	}
	var ack PolicyAckPayload
	if err := json.Unmarshal(raw, &ack); err != nil {
		return
	}
	now := time.Now().UTC()
	var row PeripheralPolicyReceipt
	err := s.db.WithContext(ctx).Where("device_id = ?", deviceID).First(&row).Error
	row.DeviceID = deviceID
	row.Engine = strings.TrimSpace(ack.Engine)
	row.KylinKSCStatus = strings.TrimSpace(ack.KylinKSCStatus)
	row.AppliedRuleCount = ack.AppliedRuleCount
	row.LastError = strings.TrimSpace(ack.Error)
	row.AppliedAt = now
	if errors.Is(err, gorm.ErrRecordNotFound) {
		_ = s.db.WithContext(ctx).Create(&row).Error
	} else if err == nil {
		_ = s.db.WithContext(ctx).Save(&row).Error
	}
}

type PeripheralEventPayload struct {
	Action      string `json:"action"`
	Category    string `json:"category"`
	DisplayName string `json:"displayName"`
	VID         string `json:"vid"`
	PID         string `json:"pid"`
	SerialNo    string `json:"serialNo"`
	PolicyMode  string `json:"policyMode"`
	Engine      string `json:"engine"`
	Message     string `json:"message"`
	OccurredAt  string `json:"occurredAt"`
}

func (s *Service) RecordPeripheralEvent(ctx context.Context, deviceID uint64, raw json.RawMessage) error {
	if deviceID == 0 || len(raw) == 0 {
		return nil
	}
	var ev PeripheralEventPayload
	if err := json.Unmarshal(raw, &ev); err != nil {
		return err
	}
	now := time.Now().UTC()
	occurred := now
	if ts := strings.TrimSpace(ev.OccurredAt); ts != "" {
		if parsed, err := time.Parse(time.RFC3339, ts); err == nil {
			occurred = parsed.UTC()
		}
	}
	row := PeripheralAuditEvent{
		DeviceID:    deviceID,
		Action:      strings.ToLower(strings.TrimSpace(ev.Action)),
		Category:    strings.ToLower(strings.TrimSpace(ev.Category)),
		DisplayName: strings.TrimSpace(ev.DisplayName),
		VID:         strings.ToLower(strings.TrimSpace(ev.VID)),
		PID:         strings.ToLower(strings.TrimSpace(ev.PID)),
		SerialNo:    strings.TrimSpace(ev.SerialNo),
		PolicyMode:  strings.ToLower(strings.TrimSpace(ev.PolicyMode)),
		Engine:      strings.ToLower(strings.TrimSpace(ev.Engine)),
		Message:     strings.TrimSpace(ev.Message),
		OccurredAt:  occurred,
		CreatedAt:   now,
	}
	if row.Action == "" {
		row.Action = "plugged"
	}
	if row.Category == "" {
		row.Category = "usb_device"
	}
	return s.db.WithContext(ctx).Create(&row).Error
}

type PeripheralEventFilter struct {
	Action             string
	Category           string
	Keyword            string
	DeviceID           uint64
	LocationID         uint64
	DepartmentID       int64
	AllowedDepartments []int64
	Limit              int
}

func (s *Service) ListPeripheralEvents(ctx context.Context, f PeripheralEventFilter) ([]PeripheralEventRowDTO, error) {
	if f.Limit <= 0 || f.Limit > 200 {
		f.Limit = 80
	}
	devQ := s.db.WithContext(ctx).Model(&ops.OpsDevice{})
	if f.DeviceID > 0 {
		devQ = devQ.Where("id = ?", f.DeviceID)
	}
	if f.LocationID > 0 {
		if locIDs, err := ops.LocationSubtreeIDs(ctx, s.db, f.LocationID); err == nil && len(locIDs) > 0 {
			devQ = devQ.Where("location_id IN ?", locIDs)
		} else {
			return []PeripheralEventRowDTO{}, nil
		}
	}
	if len(f.AllowedDepartments) > 0 {
		devQ = devQ.Where("department_id IN ?", f.AllowedDepartments)
	}
	if f.DepartmentID > 0 {
		deptIDs, err := system.DeviceDepartmentIDs(ctx, s.db, f.DepartmentID)
		if err != nil || len(deptIDs) == 0 {
			return []PeripheralEventRowDTO{}, nil
		}
		devQ = devQ.Where("department_id IN ?", deptIDs)
	}
	var devices []ops.OpsDevice
	if err := devQ.Find(&devices).Error; err != nil {
		return nil, err
	}
	if len(devices) == 0 {
		return []PeripheralEventRowDTO{}, nil
	}
	devMap := make(map[uint64]ops.OpsDevice, len(devices))
	devIDs := make([]uint64, 0, len(devices))
	for _, d := range devices {
		devMap[d.ID] = d
		devIDs = append(devIDs, d.ID)
	}

	q := s.db.WithContext(ctx).Model(&PeripheralAuditEvent{}).Where("device_id IN ?", devIDs)
	if a := strings.TrimSpace(f.Action); a != "" && a != "all" {
		q = q.Where("action = ?", a)
	}
	if c := strings.TrimSpace(f.Category); c != "" && c != "all" {
		q = q.Where("category = ?", c)
	}
	var events []PeripheralAuditEvent
	if err := q.Order("occurred_at DESC, id DESC").Limit(f.Limit).Find(&events).Error; err != nil {
		return nil, err
	}

	kw := strings.ToLower(strings.TrimSpace(f.Keyword))
	out := make([]PeripheralEventRowDTO, 0, len(events))
	for _, ev := range events {
		d := devMap[ev.DeviceID]
		row := PeripheralEventRowDTO{
			PeripheralAuditEvent: ev,
			DeviceName:           fallbackString(d.Name, d.Hostname),
			Hostname:             d.Hostname,
			IP:                   d.IP,
		}
		if kw != "" {
			hay := strings.ToLower(strings.Join([]string{
				row.DeviceName, row.Hostname, row.IP,
				ev.DisplayName, ev.VID, ev.PID, ev.SerialNo, ev.Message, ev.Category, ev.Action,
			}, " "))
			if !strings.Contains(hay, kw) {
				continue
			}
		}
		out = append(out, row)
	}
	return out, nil
}

func (s *Service) GetPeripheralControlSummary(ctx context.Context) (*PeripheralControlSummaryDTO, error) {
	now := time.Now().UTC()
	since := now.Add(-24 * time.Hour)
	var out PeripheralControlSummaryDTO

	_ = s.db.WithContext(ctx).Model(&InventoryObservedItem{}).
		Where("state = ? AND category IN ?", ItemStateActive, []string{"usb_storage", "printer", "optical_drive", "usb_device", "monitor"}).
		Count(&out.DiscoveredPeripherals).Error

	_ = s.db.WithContext(ctx).Model(&PeripheralWhitelistItem{}).
		Where("enabled = ? AND (expires_at IS NULL OR expires_at > ?)", true, now).
		Count(&out.WhitelistCount).Error

	_ = s.db.WithContext(ctx).Model(&PeripheralAuditEvent{}).
		Where("action IN ? AND occurred_at >= ?", []string{"blocked", "readonly"}, since).
		Count(&out.Blocked24hCount).Error

	_ = s.db.WithContext(ctx).Model(&PeripheralTempAllow{}).
		Where("revoked = ? AND expires_at > ?", false, now).
		Count(&out.TempAllowActiveCount).Error

	var policies []PeripheralControlPolicy
	_ = s.db.WithContext(ctx).Where("enabled = ?", true).Find(&policies).Error
	for _, p := range policies {
		for _, r := range decodePolicyRules(p.RulesJSON) {
			if r.Mode != ControlModeAuditOnly {
				out.StrictPolicyCount++
				break
			}
		}
	}

	// Compute active cross-device ownership mismatches
	items, _, err := s.ListObservedItems(ctx, ItemFilter{
		Category: "peripherals",
		Page:     1,
		PageSize: 500,
	})
	if err == nil {
		for _, it := range items {
			if it.OwnershipMismatch {
				out.MismatchCount++
			}
		}
	}
	return &out, nil
}

func (s *Service) loadDeviceNameMap(ctx context.Context) map[uint64]string {
	var devs []ops.OpsDevice
	out := map[uint64]string{}
	if err := s.db.WithContext(ctx).Select("id, name, hostname").Find(&devs).Error; err == nil {
		for _, d := range devs {
			out[d.ID] = fallbackString(d.Name, d.Hostname)
		}
	}
	return out
}
