package ops

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"unicode/utf8"

	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

const maxLocationDepth = 8

var validLocationTypes = map[string]bool{
	"":         true,
	"campus":   true,
	"building": true,
	"floor":    true,
	"room":     true,
	"rack":     true,
	"area":     true,
}

type locationRuleError string

func (e locationRuleError) Error() string { return string(e) }

// LocationNode represents a hierarchical location tree node returned to web/.
type LocationNode struct {
	OpsLocation
	Path        string          `json:"path"`
	ChildCount  int             `json:"childCount"`
	DeviceCount int64           `json:"deviceCount"`
	AssetCount  int64           `json:"assetCount"`
	Orphan      bool            `json:"orphan,omitempty"`
	Children    []*LocationNode `json:"children,omitempty"`
}

// LocationOption represents an enabled location tree choice for pickers and filters.
type LocationOption struct {
	ID       uint64            `json:"id"`
	Pid      uint64            `json:"pid"`
	Name     string            `json:"name"`
	Code     string            `json:"code,omitempty"`
	Type     string            `json:"type,omitempty"`
	Icon     string            `json:"icon,omitempty"`
	Path     string            `json:"path"`
	Label    string            `json:"label"`
	Value    uint64            `json:"value"`
	Children []*LocationOption `json:"children,omitempty"`
}

type locationMeta struct {
	Name string
	Path string
}

type locationEditReq struct {
	ID      uint64 `json:"id"`
	Pid     uint64 `json:"pid"`
	Name    string `json:"name"`
	Code    string `json:"code"`
	Type    string `json:"type"`
	Icon    string `json:"icon"`
	Address string `json:"address"`
	Sort    int    `json:"sort"`
	Remark  string `json:"remark"`
	Status  int    `json:"status"`
}

func isValidIconKey(raw string) bool {
	if raw == "" {
		return true
	}
	if len(raw) > 64 {
		return false
	}
	for i := 0; i < len(raw); i++ {
		c := raw[i]
		if (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_' {
			continue
		}
		return false
	}
	return (raw[0] >= 'a' && raw[0] <= 'z') || (raw[0] >= '0' && raw[0] <= '9')
}

func rejectLocationError(c *gin.Context, err error) {
	var rule locationRuleError
	switch {
	case errors.Is(err, gorm.ErrRecordNotFound):
		response.Fail(c, response.CodeNotFound, "位置不存在")
	case errors.As(err, &rule):
		response.Fail(c, response.CodeBadRequest, rule.Error())
	default:
		response.Fail(c, response.CodeInternal, "未能完成位置操作")
	}
}

func (h *Handler) LocationList(c *gin.Context) {
	ctx := c.Request.Context()
	var rows []OpsLocation
	if err := h.db.WithContext(ctx).Order("sort ASC, id ASC").Find(&rows).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	deviceCounts, err := h.loadLocationRefCounts(ctx, &OpsDevice{})
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	assetCounts, err := h.loadLocationRefCounts(ctx, &OpsAsset{})
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	tree := buildLocationTree(rows, deviceCounts, assetCounts)
	response.OK(c, gin.H{"list": tree})
}

func (h *Handler) LocationView(c *gin.Context) {
	id, err := strconv.ParseUint(c.Query("id"), 10, 64)
	if err != nil || id == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的位置ID")
		return
	}
	ctx := c.Request.Context()
	var rows []OpsLocation
	if err := h.db.WithContext(ctx).Order("sort ASC, id ASC").Find(&rows).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	byID := make(map[uint64]OpsLocation, len(rows))
	var childCount int
	for _, r := range rows {
		byID[r.ID] = r
		if r.Pid == id {
			childCount++
		}
	}
	loc, exists := byID[id]
	if !exists {
		response.Fail(c, response.CodeNotFound, "位置不存在")
		return
	}
	var deviceCount, assetCount int64
	if err := h.db.WithContext(ctx).Model(&OpsDevice{}).Where("location_id = ?", id).Count(&deviceCount).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	if err := h.db.WithContext(ctx).Model(&OpsAsset{}).Where("location_id = ?", id).Count(&assetCount).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	path := computeLocationPath(loc, byID)
	response.OK(c, LocationNode{
		OpsLocation: loc,
		Path:        path,
		ChildCount:  childCount,
		DeviceCount: deviceCount,
		AssetCount:  assetCount,
	})
}

func (h *Handler) LocationOption(c *gin.Context) {
	ctx := c.Request.Context()
	var rows []OpsLocation
	if err := h.db.WithContext(ctx).
		Where("status = ?", StatusEnabled).
		Order("sort ASC, id ASC").
		Find(&rows).Error; err != nil {
		response.Fail(c, response.CodeInternal, "加载位置选项失败")
		return
	}
	byParent := make(map[uint64][]OpsLocation, len(rows))
	for _, r := range rows {
		byParent[r.Pid] = append(byParent[r.Pid], r)
	}
	list := buildLocationOptions(0, "", byParent, map[uint64]bool{0: true})
	response.OK(c, gin.H{"list": list})
}

func (h *Handler) LocationEdit(c *gin.Context) {
	var req locationEditReq
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "位置资料格式错误")
		return
	}
	loc, err := h.saveLocation(c.Request.Context(), req)
	if err != nil {
		rejectLocationError(c, err)
		return
	}
	response.OK(c, gin.H{"id": loc.ID})
}

func (h *Handler) LocationDelete(c *gin.Context) {
	var req uintIDReq
	if err := c.ShouldBindJSON(&req); err != nil || req.ID == 0 {
		response.Fail(c, response.CodeBadRequest, "请选择要删除的位置")
		return
	}
	if err := h.deleteLocation(c.Request.Context(), req.ID); err != nil {
		rejectLocationError(c, err)
		return
	}
	response.OK(c, nil)
}

func (h *Handler) LocationStatus(c *gin.Context) {
	var req statusReq
	if err := c.ShouldBindJSON(&req); err != nil || req.ID == 0 {
		response.Fail(c, response.CodeBadRequest, "请选择位置和状态")
		return
	}
	if req.Status != StatusEnabled && req.Status != StatusDisabled {
		response.Fail(c, response.CodeBadRequest, "无效的位置状态")
		return
	}
	h.locationMu.Lock()
	defer h.locationMu.Unlock()
	err := h.db.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		var loc OpsLocation
		if err := tx.First(&loc, req.ID).Error; err != nil {
			return err
		}
		return tx.Model(&OpsLocation{}).Where("id = ?", req.ID).Update("status", req.Status).Error
	})
	if err != nil {
		rejectLocationError(c, err)
		return
	}
	response.OK(c, nil)
}

func (h *Handler) saveLocation(ctx context.Context, req locationEditReq) (OpsLocation, error) {
	name := strings.TrimSpace(req.Name)
	code := strings.TrimSpace(req.Code)
	locType := strings.TrimSpace(req.Type)
	icon := strings.TrimSpace(req.Icon)
	address := strings.TrimSpace(req.Address)
	remark := strings.TrimSpace(req.Remark)
	status := req.Status
	if status == 0 {
		status = StatusEnabled
	}

	if name == "" || utf8.RuneCountInString(name) > 64 {
		return OpsLocation{}, locationRuleError("位置名称不能为空且不能超过 64 个字符")
	}
	if utf8.RuneCountInString(code) > 64 {
		return OpsLocation{}, locationRuleError("位置编码不能超过 64 个字符")
	}
	if !validLocationTypes[locType] {
		return OpsLocation{}, locationRuleError("无效的位置类型")
	}
	if !isValidIconKey(icon) {
		return OpsLocation{}, locationRuleError("无效的位置图标标识")
	}
	if utf8.RuneCountInString(address) > 255 {
		return OpsLocation{}, locationRuleError("物理地址不能超过 255 个字符")
	}
	if utf8.RuneCountInString(remark) > 255 {
		return OpsLocation{}, locationRuleError("备注不能超过 255 个字符")
	}
	if req.Sort < 0 || req.Sort > 999999 {
		return OpsLocation{}, locationRuleError("排序必须为 0 至 999999 的整数")
	}
	if status != StatusEnabled && status != StatusDisabled {
		return OpsLocation{}, locationRuleError("无效的位置状态")
	}

	h.locationMu.Lock()
	defer h.locationMu.Unlock()

	var saved OpsLocation
	err := h.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var rows []OpsLocation
		if err := tx.Order("sort ASC, id ASC").Find(&rows).Error; err != nil {
			return err
		}
		byID := make(map[uint64]OpsLocation, len(rows))
		byParent := make(map[uint64][]OpsLocation, len(rows))
		for _, r := range rows {
			byID[r.ID] = r
			byParent[r.Pid] = append(byParent[r.Pid], r)
		}

		var existing OpsLocation
		if req.ID > 0 {
			var found bool
			existing, found = byID[req.ID]
			if !found {
				return gorm.ErrRecordNotFound
			}
		}

		if code != "" {
			for _, other := range rows {
				if other.ID != req.ID && other.Code != "" && strings.EqualFold(other.Code, code) {
					return locationRuleError("位置编码已被使用")
				}
			}
		}

		if req.ID > 0 && req.Pid == req.ID {
			return locationRuleError("上级位置不能是自身")
		}

		ancestors, err := locationAncestors(req.ID, req.Pid, byID)
		if err != nil {
			return err
		}
		level := len(ancestors) + 1
		if level > maxLocationDepth {
			return locationRuleError("位置层级不能超过 8 级")
		}
		if req.ID > 0 {
			subHeight := locationSubtreeHeight(req.ID, byParent, map[uint64]bool{req.ID: true})
			if level+subHeight > maxLocationDepth {
				return locationRuleError("移动后位置层级不能超过 8 级")
			}
		}
		tree := formatLocationTree(ancestors)

		if req.ID == 0 {
			saved = OpsLocation{
				Pid:     req.Pid,
				Name:    name,
				Code:    code,
				Type:    locType,
				Icon:    icon,
				Address: address,
				Level:   level,
				Tree:    tree,
				Sort:    req.Sort,
				Remark:  remark,
				Status:  status,
			}
			return tx.Create(&saved).Error
		}

		saved = existing
		saved.Pid = req.Pid
		saved.Name = name
		saved.Code = code
		saved.Type = locType
		saved.Icon = icon
		saved.Address = address
		saved.Level = level
		saved.Tree = tree
		saved.Sort = req.Sort
		saved.Remark = remark
		saved.Status = status

		if err := tx.Model(&OpsLocation{}).Where("id = ?", req.ID).Updates(map[string]interface{}{
			"pid":     saved.Pid,
			"name":    saved.Name,
			"code":    saved.Code,
			"type":    saved.Type,
			"icon":    saved.Icon,
			"address": saved.Address,
			"level":   saved.Level,
			"tree":    saved.Tree,
			"sort":    saved.Sort,
			"remark":  saved.Remark,
			"status":  saved.Status,
		}).Error; err != nil {
			return err
		}

		if existing.Pid != saved.Pid {
			if err := updateDescendantLocationPaths(tx, saved, byParent, map[uint64]bool{saved.ID: true}); err != nil {
				return err
			}
		}
		return nil
	})
	return saved, err
}

func (h *Handler) deleteLocation(ctx context.Context, id uint64) error {
	h.locationMu.Lock()
	defer h.locationMu.Unlock()

	return h.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var loc OpsLocation
		if err := tx.First(&loc, id).Error; err != nil {
			return err
		}

		var childCount int64
		if err := tx.Model(&OpsLocation{}).Where("pid = ?", id).Count(&childCount).Error; err != nil {
			return err
		}
		if childCount > 0 {
			return locationRuleError("该位置存在下级位置，请先移动或删除下级位置")
		}

		var deviceCount int64
		if err := tx.Model(&OpsDevice{}).Where("location_id = ?", id).Count(&deviceCount).Error; err != nil {
			return err
		}
		if deviceCount > 0 {
			return locationRuleError("仍有设备关联此位置，请先调整设备位置")
		}

		var assetCount int64
		if err := tx.Model(&OpsAsset{}).Where("location_id = ?", id).Count(&assetCount).Error; err != nil {
			return err
		}
		if assetCount > 0 {
			return locationRuleError("仍有资产关联此位置，请先调整资产位置")
		}

		return tx.Delete(&loc).Error
	})
}

func locationAncestors(selfID, pid uint64, byID map[uint64]OpsLocation) ([]OpsLocation, error) {
	if pid == 0 {
		return nil, nil
	}
	var parents []OpsLocation
	seen := make(map[uint64]bool)
	if selfID > 0 {
		seen[selfID] = true
	}
	for curr := pid; curr > 0; {
		if selfID > 0 && curr == selfID {
			return nil, locationRuleError("不能将位置移动到自身或其下级位置下")
		}
		if seen[curr] {
			return nil, locationRuleError("上级位置存在循环引用")
		}
		seen[curr] = true
		parent, ok := byID[curr]
		if !ok {
			return nil, locationRuleError("所选上级位置不存在")
		}
		parents = append(parents, parent)
		if len(parents) >= maxLocationDepth {
			return nil, locationRuleError("位置层级不能超过 8 级")
		}
		curr = parent.Pid
	}
	return parents, nil
}

func locationSubtreeHeight(id uint64, byParent map[uint64][]OpsLocation, seen map[uint64]bool) int {
	maxChild := 0
	for _, child := range byParent[id] {
		if seen[child.ID] {
			continue
		}
		seen[child.ID] = true
		h := 1 + locationSubtreeHeight(child.ID, byParent, seen)
		if h > maxChild {
			maxChild = h
		}
	}
	return maxChild
}

func formatLocationTree(ancestors []OpsLocation) string {
	var b strings.Builder
	for i := len(ancestors) - 1; i >= 0; i-- {
		fmt.Fprintf(&b, "tr_%d ", ancestors[i].ID)
	}
	return b.String()
}

func updateDescendantLocationPaths(tx *gorm.DB, parent OpsLocation, byParent map[uint64][]OpsLocation, seen map[uint64]bool) error {
	childTree := fmt.Sprintf("%str_%d ", parent.Tree, parent.ID)
	childLevel := parent.Level + 1
	for _, child := range byParent[parent.ID] {
		if seen[child.ID] {
			continue
		}
		seen[child.ID] = true
		if err := tx.Model(&OpsLocation{}).Where("id = ?", child.ID).Updates(map[string]interface{}{
			"level": childLevel,
			"tree":  childTree,
		}).Error; err != nil {
			return err
		}
		child.Level = childLevel
		child.Tree = childTree
		if err := updateDescendantLocationPaths(tx, child, byParent, seen); err != nil {
			return err
		}
	}
	return nil
}

func buildLocationTree(rows []OpsLocation, deviceCounts, assetCounts map[uint64]int64) []*LocationNode {
	byParent := make(map[uint64][]OpsLocation, len(rows))
	for _, r := range rows {
		byParent[r.Pid] = append(byParent[r.Pid], r)
	}
	seen := make(map[uint64]bool, len(rows))

	var build func(item OpsLocation, prefix string, orphan bool) *LocationNode
	build = func(item OpsLocation, prefix string, orphan bool) *LocationNode {
		seen[item.ID] = true
		path := item.Name
		if prefix != "" {
			path = prefix + " / " + item.Name
		}
		node := &LocationNode{
			OpsLocation: item,
			Path:        path,
			DeviceCount: deviceCounts[item.ID],
			AssetCount:  assetCounts[item.ID],
			Orphan:      orphan,
		}
		for _, child := range byParent[item.ID] {
			if seen[child.ID] {
				continue
			}
			node.Children = append(node.Children, build(child, path, orphan))
		}
		node.ChildCount = len(node.Children)
		return node
	}

	roots := make([]*LocationNode, 0)
	for _, root := range byParent[0] {
		if seen[root.ID] {
			continue
		}
		roots = append(roots, build(root, "", false))
	}
	// Preserve any corrupted/imported orphan or cyclic rows at top level so nothing disappears silently.
	for _, item := range rows {
		if seen[item.ID] {
			continue
		}
		roots = append(roots, build(item, "", true))
	}
	return roots
}

func buildLocationOptions(parent uint64, prefix string, byParent map[uint64][]OpsLocation, seen map[uint64]bool) []*LocationOption {
	list := make([]*LocationOption, 0, len(byParent[parent]))
	for _, item := range byParent[parent] {
		if seen[item.ID] {
			continue
		}
		seen[item.ID] = true
		path := item.Name
		if prefix != "" {
			path = prefix + " / " + item.Name
		}
		list = append(list, &LocationOption{
			ID:       item.ID,
			Pid:      item.Pid,
			Name:     item.Name,
			Code:     item.Code,
			Type:     item.Type,
			Icon:     item.Icon,
			Path:     path,
			Label:    item.Name,
			Value:    item.ID,
			Children: buildLocationOptions(item.ID, path, byParent, seen),
		})
	}
	return list
}

func computeLocationPath(loc OpsLocation, byID map[uint64]OpsLocation) string {
	parts := []string{loc.Name}
	seen := map[uint64]bool{loc.ID: true}
	for pid := loc.Pid; pid > 0; {
		if seen[pid] {
			break
		}
		seen[pid] = true
		parent, ok := byID[pid]
		if !ok {
			break
		}
		parts = append(parts, parent.Name)
		pid = parent.Pid
	}
	for i, j := 0, len(parts)-1; i < j; i, j = i+1, j-1 {
		parts[i], parts[j] = parts[j], parts[i]
	}
	return strings.Join(parts, " / ")
}

func (h *Handler) loadLocationRefCounts(ctx context.Context, model interface{}) (map[uint64]int64, error) {
	type refRow struct {
		LocationID uint64
		Count      int64
	}
	var results []refRow
	if err := h.db.WithContext(ctx).
		Model(model).
		Select("location_id, COUNT(*) AS count").
		Where("location_id > 0").
		Group("location_id").
		Scan(&results).Error; err != nil {
		return nil, err
	}
	counts := make(map[uint64]int64, len(results))
	for _, r := range results {
		counts[r.LocationID] = r.Count
	}
	return counts, nil
}

func (h *Handler) loadLocationMeta(ctx context.Context) map[uint64]locationMeta {
	var rows []OpsLocation
	h.db.WithContext(ctx).Order("sort ASC, id ASC").Find(&rows)
	byID := make(map[uint64]OpsLocation, len(rows))
	for _, r := range rows {
		byID[r.ID] = r
	}
	meta := make(map[uint64]locationMeta, len(rows))
	for _, r := range rows {
		meta[r.ID] = locationMeta{
			Name: r.Name,
			Path: computeLocationPath(r, byID),
		}
	}
	return meta
}

func (h *Handler) locationExists(ctx context.Context, id uint64) (bool, error) {
	if id == 0 {
		return true, nil
	}
	var count int64
	if err := h.db.WithContext(ctx).Model(&OpsLocation{}).Where("id = ?", id).Count(&count).Error; err != nil {
		return false, err
	}
	return count > 0, nil
}

func (h *Handler) locationSubtreeIDs(ctx context.Context, rootID uint64) ([]uint64, error) {
	return LocationSubtreeIDs(ctx, h.db, rootID)
}

// LocationSubtreeIDs resolves the same location scope for hardware rows and
// inventory changes, including descendants of the selected node.
func LocationSubtreeIDs(ctx context.Context, db *gorm.DB, rootID uint64) ([]uint64, error) {
	var rows []OpsLocation
	if err := db.WithContext(ctx).Select("id", "pid").Find(&rows).Error; err != nil {
		return nil, err
	}
	byParent := make(map[uint64][]uint64, len(rows))
	for _, r := range rows {
		byParent[r.Pid] = append(byParent[r.Pid], r.ID)
	}
	ids := []uint64{rootID}
	seen := map[uint64]bool{rootID: true}
	for i := 0; i < len(ids); i++ {
		for _, childID := range byParent[ids[i]] {
			if !seen[childID] {
				seen[childID] = true
				ids = append(ids, childID)
			}
		}
	}
	return ids, nil
}
