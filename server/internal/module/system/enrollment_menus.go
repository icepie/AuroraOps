package system

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"gorm.io/gorm"
)

// EnsureDeviceAndEnrollmentMenus is additive (like EnsureMonitorMenus): it adds
// menu entries for Device Scan, Device Context views, and Device Registration
// Info without overwriting custom roles or operator changes.
func EnsureDeviceAndEnrollmentMenus(ctx context.Context, db *gorm.DB) error {
	return db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := ensureMenuGroupChildren(tx, AdminMenu{
			Name: "opsManage", Title: "运维管理", Path: "/ops", Icon: "ClusterOutlined",
			Component: "LAYOUT", Type: 1, Level: 1, Status: StatusEnabled, Sort: 30, AlwaysShow: 1,
		}, []AdminMenu{
			{Title: "设备扫描", Name: "opsDeviceScan", Path: "scan", Permissions: "GET:/opsDevice/list", Sort: 12},
			{Title: "桌面控制", Name: "opsDeviceDesktop", Path: "desktop", Permissions: "GET:/opsDevice/view", Sort: 14},
			{Title: "终端控制", Name: "opsDeviceTerminal", Path: "terminal", Permissions: "GET:/opsDevice/view", Sort: 15},
			{Title: "文件管理", Name: "opsDeviceFiles", Path: "files", Permissions: "GET:/opsDevice/view", Sort: 16, Hidden: 1},
			{Title: "性能监控", Name: "opsDeviceTelemetry", Path: "telemetry", Permissions: "GET:/opsDevice/view", Sort: 17, Hidden: 1},
		}); err != nil {
			return err
		}

		if err := ensureMenuGroupChildren(tx, AdminMenu{
			Name: "settings_root", Title: "系统设置", Path: "/settings", Icon: "SettingOutlined",
			Component: "LAYOUT", Type: 1, Level: 1, Status: StatusEnabled, Sort: 60, AlwaysShow: 1,
		}, []AdminMenu{
			{
				Title:       "设备注册信息",
				Name:        "settings_enrollment",
				Path:        "enrollment",
				Permissions: "GET:/enrollment/access-password,POST:/enrollment/access-password,GET:/enrollment/tokens,POST:/enrollment/tokens,POST:/enrollment/tokens/revoke,GET:/enrollment/fields,POST:/enrollment/fields/save,GET:/enrollment/devices,POST:/enrollment/devices/profile,POST:/enrollment/devices/revoke,POST:/enrollment/devices/rebind,GET:/enrollment/audits",
				Sort:        10,
			},
		}); err != nil {
			return err
		}

		// Remove the historical bundled read from existing installations without
		// copying any role grants onto the additional permission.
		var registration AdminMenu
		if err := tx.Where("name = ?", "settings_enrollment").First(&registration).Error; err != nil {
			return err
		}
		const readDiagnostics = "GET:/enrollment/diagnostics"
		perms := strings.FieldsFunc(registration.Permissions, func(r rune) bool { return r == ',' || r == ';' || r == '\n' })
		remaining := make([]string, 0, len(perms)+2)
		hasPerm := make(map[string]bool, len(perms)+2)
		changed := false
		for _, permission := range perms {
			trimmed := strings.TrimSpace(permission)
			if trimmed == "" {
				continue
			}
			if trimmed == readDiagnostics {
				changed = true
				continue
			}
			if !hasPerm[trimmed] {
				hasPerm[trimmed] = true
				remaining = append(remaining, trimmed)
			}
		}
		for _, needed := range []string{"GET:/enrollment/access-password", "POST:/enrollment/access-password"} {
			if !hasPerm[needed] {
				hasPerm[needed] = true
				remaining = append(remaining, needed)
				changed = true
			}
		}
		if changed {
			if err := tx.Model(&registration).Update("permissions", strings.Join(remaining, ",")).Error; err != nil {
				return err
			}
		}

		// Dedicated read-only permissions are not auto-assigned to existing roles.
		return ensureMenuButtonPermissions(tx, "settings_enrollment", []AdminMenu{
			{
				Title:       "查看设备诊断",
				Name:        "settings_enrollment_diagnostics",
				Permissions: readDiagnostics,
				Sort:        20,
			},
			{
				Title:       "查看登记图片",
				Name:        "settings_enrollment_images",
				Permissions: "GET:/enrollment/images/*",
				Sort:        10,
			},
		})
	})
}

func ensureMenuButtonPermissions(tx *gorm.DB, parentName string, buttons []AdminMenu) error {
	var parent AdminMenu
	if err := tx.Where("name = ? AND type = ?", parentName, 2).First(&parent).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil
		}
		return err
	}
	treePrefix := parent.Tree
	if treePrefix == "" && parent.Pid > 0 {
		treePrefix = fmt.Sprintf("tr_%d ", parent.Pid)
	}
	tree := fmt.Sprintf("%str_%d ", treePrefix, parent.ID)
	level := parent.Level + 1
	if level < 3 {
		level = 3
	}
	for _, btn := range buttons {
		var existing AdminMenu
		err := tx.Where("name = ?", btn.Name).First(&existing).Error
		if err == nil {
			continue
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		btn.Pid = parent.ID
		btn.Type = 3
		btn.Level = level
		btn.Status = StatusEnabled
		btn.Tree = tree
		if err := tx.Create(&btn).Error; err != nil {
			return err
		}
	}
	return nil
}

func ensureMenuGroupChildren(tx *gorm.DB, rootSpec AdminMenu, children []AdminMenu) error {
	var parent AdminMenu
	err := tx.Where("pid = ? AND path = ? AND type = ?", 0, rootSpec.Path, 1).First(&parent).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		parent = rootSpec
		if err := tx.Create(&parent).Error; err != nil {
			return err
		}
	} else if err != nil {
		return err
	}

	for _, child := range children {
		var existing AdminMenu
		err := tx.Where("name = ?", child.Name).First(&existing).Error
		if err == nil {
			continue
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		child.Pid = parent.ID
		child.Type = 2
		child.Level = 2
		child.Status = StatusEnabled
		child.Tree = fmt.Sprintf("tr_%d ", parent.ID)
		if err := tx.Create(&child).Error; err != nil {
			return err
		}
	}
	return nil
}
