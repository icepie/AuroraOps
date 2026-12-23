package system

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"unicode/utf8"

	"gorm.io/gorm"
)

const maxMenuDepth = 8

var menuStableKeys = map[string]bool{
	"dashboard": true, "dashboard_console": true, "org": true, "user": true,
	"org_dept": true, "org_post": true, "opsmanage": true, "opsdevice": true,
	"opsdevicescan": true, "opsdevicedesktop": true, "opsdeviceterminal": true,
	"opsdevicefiles": true, "opsdevicebatch": true, "opsschedule": true, "opswallpaper": true, "opscontrolsettings": true, "opsdevicetelemetry": true,
	"opshardware": true, "opsinventorysnapshot": true, "opsinventorychanges": true,
	"opslocation": true, "permission": true, "permission_menu": true, "permission_role": true,
	"monitor_system": true, "monitor_online": true, "monitor_serve_monitor": true,
	"settings_root": true, "settings_enrollment": true, "settings_enrollment_images": true, "settings_enrollment_diagnostics": true,
}

var (
	menuName = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_-]{0,63}$`)
	menuPath = regexp.MustCompile(`^/?[a-z0-9][a-z0-9_-]*(/[a-z0-9][a-z0-9_-]*)*$`)
)

func safeMenuInternalPath(raw string) string {
	if strings.HasPrefix(raw, "/") && menuPath.MatchString(raw) {
		return raw
	}
	return ""
}

func safeMenuURL(raw string) string {
	if len(raw) > 255 || strings.ContainsAny(raw, "\\\r\n\t ") {
		return ""
	}
	u, err := url.Parse(raw)
	if err != nil || !strings.EqualFold(u.Scheme, "https") || u.Opaque != "" ||
		u.Hostname() == "" || u.User != nil {
		return ""
	}
	return u.String()
}

func markManagedMenus(menus []AdminMenu) {
	byID := make(map[int64]int, len(menus))
	for i := range menus {
		byID[menus[i].ID] = i
	}
	for i := range menus {
		m := &menus[i]
		m.Builtin = menuStableKeys[strings.ToLower(m.Name)]
		if strings.EqualFold(m.Name, "permission_menu") || m.Path == "/permission/menu" ||
			m.Component == "/permission/menu/menu" {
			for id := m.ID; id > 0; {
				j, exists := byID[id]
				if !exists || menus[j].Protected {
					break
				}
				menus[j].Protected = true
				id = menus[j].Pid
			}
		}
	}
}

func menuRows(db *gorm.DB) ([]AdminMenu, error) {
	var menus []AdminMenu
	err := db.Order("sort ASC, id ASC").Find(&menus).Error
	markManagedMenus(menus)
	return menus, err
}

func menuFields(raw map[string]json.RawMessage, m *AdminMenu) error {
	// Update only client-editable fields; metadata is derived independently.
	fields := map[string]any{
		"pid": &m.Pid, "title": &m.Title, "name": &m.Name, "path": &m.Path,
		"icon": &m.Icon, "iconData": &m.IconData, "type": &m.Type, "redirect": &m.Redirect,
		"permissions": &m.Permissions, "permissionName": &m.PermissionName, "component": &m.Component,
		"alwaysShow": &m.AlwaysShow, "activeMenu": &m.ActiveMenu, "isRoot": &m.IsRoot,
		"isFrame": &m.IsFrame, "frameSrc": &m.FrameSrc, "keepAlive": &m.KeepAlive, "hidden": &m.Hidden,
		"affix": &m.Affix, "sort": &m.Sort, "remark": &m.Remark, "status": &m.Status,
	}
	for key, dest := range fields {
		if src, ok := raw[key]; ok && (string(src) == "null" || json.Unmarshal(src, dest) != nil) {
			return adminRuleError("菜单字段格式错误：" + key)
		}
	}
	if _, set := raw["icon"]; set && m.IconData != "" {
		if _, hasImage := raw["iconData"]; !hasImage && m.Icon != "" {
			m.IconData = ""
		}
	}
	if data, set := raw["iconData"]; set && string(data) != `""` && m.IconData != "" {
		if _, hasIcon := raw["icon"]; !hasIcon {
			m.Icon = ""
		}
	}
	return nil
}

func (s *Service) saveMenu(ctx context.Context, fields map[string]json.RawMessage) (AdminMenu, error) {
	var id int64
	if value, ok := fields["id"]; ok && (string(value) == "null" || json.Unmarshal(value, &id) != nil || id < 0) {
		return AdminMenu{}, adminRuleError("无效的菜单 ID")
	}
	s.adminMu.Lock()
	defer s.adminMu.Unlock()
	var next AdminMenu
	var syncPolicy bool
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		menus, err := menuRows(tx)
		if err != nil {
			return err
		}
		byID := make(map[int64]AdminMenu, len(menus))
		for _, menu := range menus {
			byID[menu.ID] = menu
		}
		original, found := byID[id]
		if id > 0 && !found {
			return gorm.ErrRecordNotFound
		}
		if id > 0 {
			if original.Builtin || original.Protected {
				return adminRuleError("内置菜单不可编辑")
			}
			next = original
		} else {
			next = AdminMenu{Type: 2, Status: StatusEnabled, Sort: 10}
		}
		if err := menuFields(fields, &next); err != nil {
			return err
		}
		if _, supplied := fields["status"]; supplied && next.Status == 0 {
			next.Status = StatusEnabled
		}
		if next, err = validateManagedMenu(next, original, byID); err != nil {
			return err
		}
		if id == 0 {
			return tx.Create(&next).Error
		}

		byID[id] = next
		if original.Permissions != next.Permissions {
			var refs int64
			if err := tx.Model(&AdminRoleMenu{}).Where("menu_id = ?", id).Count(&refs).Error; err != nil {
				return err
			}
			if refs > 0 {
				return adminRuleError("仍有角色使用此权限，请先取消相关授权")
			}
		}
		syncPolicy = original.Permissions != next.Permissions || original.Status != next.Status
		if err := tx.Save(&next).Error; err != nil {
			return err
		}
		if original.Pid == next.Pid {
			return nil
		}
		for _, child := range byID {
			if child.ID == id {
				continue
			}
			parents, err := menuAncestors(child, byID)
			if err != nil || !ancestorContains(parents, id) {
				continue
			}
			if err := tx.Model(&child).Updates(map[string]any{"level": len(parents) + 1, "tree": pathTree(parents)}).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return next, err
	}
	if syncPolicy {
		if err := s.SyncAllRolesCasbin(ctx); err != nil {
			return next, err
		}
	}
	return next, nil
}

func validateManagedMenu(next, old AdminMenu, rows map[int64]AdminMenu) (AdminMenu, error) {
	next.Title, next.Name, next.Path = strings.TrimSpace(next.Title), strings.TrimSpace(next.Name), strings.TrimSpace(next.Path)
	if next.Title == "" || utf8.RuneCountInString(next.Title) > 64 || utf8.RuneCountInString(next.Remark) > 255 ||
		(next.Status != StatusEnabled && next.Status != StatusDisabled) || next.Type < 1 || next.Type > 3 || next.Pid < 0 ||
		next.Sort < 0 || next.Sort > 999999 {
		return next, adminRuleError("请填写有效的菜单标题、状态和顺序")
	}
	for _, flag := range []int{next.AlwaysShow, next.IsRoot, next.IsFrame, next.KeepAlive, next.Hidden, next.Affix} {
		if flag != 0 && flag != 1 {
			return next, adminRuleError("菜单开关必须为 0 或 1")
		}
	}
	if (!menuName.MatchString(next.Name) && next.Name != old.Name) || (next.ID == 0 && next.Name == "") {
		return next, adminRuleError("菜单标识必须以英文字母开头，只能包含字母数字、下划线或短横线")
	}
	if old.Builtin || old.Protected {
		if next.Name != old.Name || next.Path != old.Path || next.Type != old.Type || next.Pid != old.Pid ||
			next.Component != old.Component || next.Permissions != old.Permissions || next.Redirect != old.Redirect ||
			next.FrameSrc != old.FrameSrc || next.IsFrame != old.IsFrame {
			return next, adminRuleError("内置菜单的标识、路由和 API 权限不可更改")
		}
		if old.Protected && (next.Status != StatusEnabled || next.Hidden != 0) {
			return next, adminRuleError("菜单管理及其上级必须保持启用和可见")
		}
	} else {
		if (next.Redirect != old.Redirect && next.Redirect != "" && safeMenuInternalPath(next.Redirect) == "") ||
			(next.ActiveMenu != old.ActiveMenu && next.ActiveMenu != "" && safeMenuInternalPath(next.ActiveMenu) == "") ||
			len(next.Permissions) > 4096 || utf8.RuneCountInString(next.PermissionName) > 128 {
			return next, adminRuleError("菜单导航或权限字段无效")
		}
		if menuStableKeys[strings.ToLower(next.Name)] {
			return next, adminRuleError("菜单标识已保留")
		}
		if next.Path != old.Path || next.Type != old.Type || next.Pid != old.Pid || next.ID == 0 {
			if next.Type == 3 {
				if next.Path != "" {
					return next, adminRuleError("按钮权限不能分配页面路由")
				}
			} else if len(next.Path) > 200 || !menuPath.MatchString(next.Path) ||
				(next.Pid > 0 && strings.HasPrefix(next.Path, "/")) {
				return next, adminRuleError("路由只能使用小写字母、数字、下划线或短横线")
			}
		}
		if next.Pid == 0 && next.Type != 3 && (next.ID == 0 || next.Path != old.Path || next.Pid != old.Pid) {
			next.Path = "/" + strings.TrimPrefix(next.Path, "/")
		}
		if next.Type == 1 && next.ID == 0 {
			next.Component = "LAYOUT"
		}
		if next.Type != 3 && next.Permissions != old.Permissions {
			return next, adminRuleError("API 权限请配置为单独的按钮权限")
		}
		if next.Type == 3 && (next.FrameSrc != "" || next.IsFrame != 0 || next.Component != "") {
			return next, adminRuleError("按钮权限不能配置外部页面")
		}
		if next.Type != 2 && (next.FrameSrc != "" || next.IsFrame != 0) {
			return next, adminRuleError("只有菜单可以添加外部链接")
		}
		if next.Type == 2 {
			if next.FrameSrc != "" {
				if safeMenuURL(next.FrameSrc) == "" || next.Permissions != "" {
					return next, adminRuleError("外部菜单必须是 HTTPS 链接，且不能附加 API 权限")
				}
				if next.Component != "" && next.Component != old.Component {
					return next, adminRuleError("外部菜单不能设置应用组件")
				}
			} else if next.ID == 0 || old.FrameSrc != "" || next.Component != old.Component || next.IsFrame != 0 {
				return next, adminRuleError("新菜单必须填写 HTTPS 链接，不能安装应用组件")
			}
		}
		if next.Type == 1 && next.Component != "LAYOUT" && next.Component != old.Component {
			return next, adminRuleError("目录不能设置应用组件")
		}
	}
	if next.Icon != old.Icon && !isValidBuiltinIcon(next.Icon) || next.Icon != "" && next.IconData != "" {
		return next, adminRuleError("请选择图标库图标或上传图片，不能同时使用")
	}
	if next.IconData != old.IconData {
		var err error
		if next.IconData, err = normalizeMenuIcon(next.IconData); err != nil {
			return next, err
		}
	}
	if next.Name != old.Name {
		for _, other := range rows {
			if other.ID != next.ID && strings.EqualFold(other.Name, next.Name) {
				return next, adminRuleError("菜单标识已被使用")
			}
		}
	}
	return validateMenuPlacement(next, old, rows)
}

func validateMenuPlacement(next, old AdminMenu, rows map[int64]AdminMenu) (AdminMenu, error) {
	if next.ID != 0 && next.Pid == old.Pid && next.Type == old.Type && next.Path == old.Path {
		return next, nil
	}
	if next.Type != 1 {
		for _, row := range rows {
			if row.Pid == next.ID && next.ID > 0 && (next.Type == 3 || row.Type != 3) {
				return next, adminRuleError("菜单仍有子项，不能更改类型")
			}
		}
	}
	if next.Pid > 0 {
		p, found := rows[next.Pid]
		if !found || (p.Type != 1 && !(p.Type == 2 && next.Type == 3)) {
			return next, adminRuleError("上级必须是有效目录，按钮也可放在菜单下")
		}
	} else if next.Type == 3 {
		return next, adminRuleError("按钮必须归属于菜单或目录")
	}
	parents, err := menuAncestors(next, rows)
	if err != nil {
		return next, err
	}
	next.Level, next.Tree = len(parents)+1, pathTree(parents)
	before := rows[next.ID]
	placementID := next.ID
	if placementID == 0 {
		placementID = -1
	}
	rows[placementID] = next
	defer func() {
		if placementID == -1 {
			delete(rows, -1)
		} else {
			rows[placementID] = before
		}
	}()
	target := make(map[int64]string)
	for key, candidate := range rows {
		if key != placementID {
			pBefore, err := menuAncestors(candidate, rows)
			if err != nil {
				// With old placement restored, identify affected descendants before rejecting.
				rows[placementID] = before
				oldParents, _ := menuAncestors(candidate, rows)
				rows[placementID] = next
				if ancestorContains(oldParents, next.ID) {
					return next, err
				}
				continue
			}
			if !ancestorContains(pBefore, next.ID) {
				continue
			}
		}
		if candidate.Type == 3 {
			continue
		}
		p, err := menuAncestors(candidate, rows)
		if err != nil {
			return next, err
		}
		target[key] = menuFullPath(candidate, p)
	}
	for key, candidate := range rows {
		if candidate.Type == 3 {
			continue
		}
		p, err := menuAncestors(candidate, rows)
		if err != nil {
			continue
		}
		path := menuFullPath(candidate, p)
		for targetKey, expected := range target {
			if key != targetKey && path == expected {
				return next, adminRuleError("菜单路由已被使用")
			}
		}
	}
	return next, nil
}

func menuAncestors(row AdminMenu, rows map[int64]AdminMenu) ([]AdminMenu, error) {
	var parents []AdminMenu
	seen := map[int64]bool{row.ID: true}
	for pid := row.Pid; pid > 0; {
		if seen[pid] || len(parents) >= maxMenuDepth-1 {
			return nil, adminRuleError("菜单不能形成循环或超过 8 级")
		}
		seen[pid] = true
		parent, exists := rows[pid]
		if !exists {
			return nil, adminRuleError("菜单上级不存在")
		}
		parents = append(parents, parent)
		pid = parent.Pid
	}
	return parents, nil
}

func ancestorContains(rows []AdminMenu, id int64) bool {
	if id == 0 {
		return false
	}
	for _, row := range rows {
		if row.ID == id {
			return true
		}
	}
	return false
}

func pathTree(parents []AdminMenu) string {
	var b strings.Builder
	for i := len(parents) - 1; i >= 0; i-- {
		fmt.Fprintf(&b, "tr_%d ", parents[i].ID)
	}
	return b.String()
}

func menuFullPath(menu AdminMenu, parents []AdminMenu) string {
	parts := make([]string, 0, len(parents)+1)
	for i := len(parents) - 1; i >= 0; i-- {
		path := parents[i].Path
		if strings.HasPrefix(path, "/") {
			parts = parts[:0]
		}
		if path = strings.Trim(path, "/"); path != "" {
			parts = append(parts, path)
		}
	}
	path := menu.Path
	if strings.HasPrefix(path, "/") {
		parts = parts[:0]
	}
	if path = strings.Trim(path, "/"); path != "" {
		parts = append(parts, path)
	}
	return "/" + strings.ToLower(strings.Join(parts, "/"))
}

func (s *Service) deleteMenu(ctx context.Context, id int64) error {
	s.adminMu.Lock()
	defer s.adminMu.Unlock()
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		menus, err := menuRows(tx)
		if err != nil {
			return err
		}
		for _, m := range menus {
			if m.ID != id {
				continue
			}
			if m.Builtin || m.Protected {
				return adminRuleError("内置或管理菜单不可删除")
			}
			for _, child := range menus {
				if child.Pid == id {
					return adminRuleError("请先移动或删除下级菜单")
				}
			}
			var refs int64
			if err := tx.Model(&AdminRoleMenu{}).Where("menu_id = ?", id).Count(&refs).Error; err != nil {
				return err
			}
			if refs > 0 {
				return adminRuleError("仍有角色使用此菜单，请先取消授权")
			}
			return tx.Delete(&m).Error
		}
		return gorm.ErrRecordNotFound
	})
}
