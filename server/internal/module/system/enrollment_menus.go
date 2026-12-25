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
			{Title: "设备扫描", Name: "opsDeviceScan", Path: "scan", Permissions: "GET:/opsDevice/list,GET:/opsDevice/scan,POST:/opsDevice/scan,POST:/opsDevice/scan/adopt", Sort: 12},
			{Title: "桌面控制", Name: "opsDeviceDesktop", Path: "desktop", Permissions: "GET:/opsDevice/view", Sort: 14},
			{Title: "终端控制", Name: "opsDeviceTerminal", Path: "terminal", Permissions: "GET:/opsDevice/view", Sort: 15},
			{Title: "文件管理", Name: "opsDeviceFiles", Path: "files", Permissions: "GET:/opsDevice/view", Sort: 16},
			{Title: "定时任务", Name: "opsSchedule", Path: "schedule", Permissions: "GET:/opsSchedule/list,POST:/opsSchedule/save,POST:/opsSchedule/*/toggle,POST:/opsSchedule/*/delete,POST:/opsSchedule/*/run,GET:/opsSchedule/*/runs,GET:/opsDevice/list", Sort: 17},
			{Title: "壁纸设置", Name: "opsWallpaper", Path: "wallpaper", Permissions: "GET:/opsDevice/list,POST:/opsDevice/batchWallpaper,GET:/opsDevice/batchWallpaper/*,GET:/opsDevice/wallpaperPolicy,POST:/opsDevice/wallpaperPolicy,GET:/opsDevice/wallpaperPresets,POST:/opsDevice/wallpaperPresets/save,POST:/opsDevice/wallpaperPresets/*/delete,GET:/opsDevice/wallpaperStatus,POST:/opsDevice/wallpaperCheck,GET:/serverFiles/list", Sort: 18},
			{Title: "协助与消息", Name: "opsChat", Path: "chat", Permissions: "GET:/opsChat/conversations,GET:/opsChat/messages,GET:/opsChat/attachment/*,POST:/opsChat/send,POST:/opsChat/upload,POST:/opsChat/read,POST:/opsChat/clear,POST:/opsChat/support/handle", Sort: 19},
			{Title: "其他设置", Name: "opsControlSettings", Path: "control-settings", Permissions: "GET:/opsDevice/list", Sort: 20},
			{Title: "性能监控", Name: "opsDeviceTelemetry", Path: "telemetry", Permissions: "GET:/opsDevice/view", Sort: 21, Hidden: 1},
		}); err != nil {
			return err
		}

		var wallpaper AdminMenu
		if err := tx.Where("name = ?", "opsWallpaper").First(&wallpaper).Error; err != nil {
			return err
		}
		const receiptPermission = "GET:/opsDevice/batchWallpaper/*"
		if !strings.Contains(wallpaper.Permissions, receiptPermission) {
			separator := ","
			if strings.TrimSpace(wallpaper.Permissions) == "" {
				separator = ""
			}
			if err := tx.Model(&wallpaper).Update("permissions", wallpaper.Permissions+separator+receiptPermission).Error; err != nil {
				return err
			}
		}

		var controlSettings AdminMenu
		if err := tx.Where("name = ?", "opsControlSettings").First(&controlSettings).Error; err != nil {
			return err
		}
		permissions := []string{
			"GET:/opsDevice/network/info",
			"POST:/opsDevice/network/apply",
			"POST:/opsDevice/network/confirm",
			"POST:/opsDevice/network/rollback",
			"POST:/opsDevice/network/udp-apply",
			"POST:/opsDevice/network/wifi/scan",
			"POST:/opsDevice/network/wifi/connect",
		}
		updatedPermissions := controlSettings.Permissions
		for _, permission := range permissions {
			if strings.Contains(updatedPermissions, permission) {
				continue
			}
			if strings.TrimSpace(updatedPermissions) != "" {
				updatedPermissions += ","
			}
			updatedPermissions += permission
		}
		if updatedPermissions != controlSettings.Permissions {
			if err := tx.Model(&controlSettings).Update("permissions", updatedPermissions).Error; err != nil {
				return err
			}
		}

		// Hide legacy opsDeviceBatch menu on existing installations (replaced by opsSchedule + opsWallpaper).
		_ = tx.Model(&AdminMenu{}).Where("name = ? AND type = ?", "opsDeviceBatch", 2).Update("hidden", 1).Error

		// Reveal opsDeviceFiles on existing installations where it was previously hidden.
		var filesMenu AdminMenu
		if err := tx.Where("name = ? AND type = ?", "opsDeviceFiles", 2).First(&filesMenu).Error; err == nil {
			if filesMenu.Hidden == 1 {
				_ = tx.Model(&filesMenu).Update("hidden", 0).Error
			}
		}

		// Ensure existing installations get LAN scan route permissions on opsDeviceScan.
		var scanMenu AdminMenu
		if err := tx.Where("name = ?", "opsDeviceScan").First(&scanMenu).Error; err == nil {
			if !strings.Contains(scanMenu.Permissions, "POST:/opsDevice/scan") {
				_ = tx.Model(&scanMenu).Update("permissions", "GET:/opsDevice/list,GET:/opsDevice/scan,POST:/opsDevice/scan,POST:/opsDevice/scan/adopt").Error
			}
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
		if err := ensureMenuButtonPermissions(tx, "settings_enrollment", []AdminMenu{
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
		}); err != nil {
			return err
		}

		// Seed granular device control / batch / file / telemetry permissions so
		// administrators can assign them selectively to non-super roles.
		if err := ensureMenuButtonPermissions(tx, "opsDevice", []AdminMenu{
			{Title: "批量电源控制", Name: "opsDevice_batchPower", Permissions: "POST:/opsDevice/batchPower", Sort: 40},
			{Title: "批量命令执行", Name: "opsDevice_batchExec", Permissions: "POST:/opsDevice/batchExec", Sort: 41},
			{Title: "远程唤醒 (WOL)", Name: "opsDevice_wake", Permissions: "POST:/opsDevice/wake", Sort: 42},
		}); err != nil {
			return err
		}
		if err := ensureMenuButtonPermissions(tx, "opsDeviceDesktop", []AdminMenu{
			{Title: "发起远程桌面会话", Name: "opsDeviceDesktop_create", Permissions: "POST:/opsDevice/desktop/create", Sort: 10},
		}); err != nil {
			return err
		}
		if err := ensureMenuButtonPermissions(tx, "opsDeviceTerminal", []AdminMenu{
			{Title: "发起远程终端会话", Name: "opsDeviceTerminal_create", Permissions: "POST:/opsDevice/terminal/create", Sort: 10},
		}); err != nil {
			return err
		}
		if err := ensureMenuButtonPermissions(tx, "opsDeviceFiles", []AdminMenu{
			{Title: "浏览与下载文件", Name: "opsDeviceFiles_read", Permissions: "GET:/opsDevice/files/home,GET:/opsDevice/files/list,GET:/opsDevice/files/read", Sort: 10},
			{Title: "编辑与管理文件", Name: "opsDeviceFiles_write", Permissions: "POST:/opsDevice/files/write,POST:/opsDevice/files/mkdir,POST:/opsDevice/files/rename,POST:/opsDevice/files/delete", Sort: 11},
		}); err != nil {
			return err
		}
		if err := ensureMenuButtonPermissions(tx, "opsDeviceTelemetry", []AdminMenu{
			{Title: "查询主机性能遥测", Name: "opsDeviceTelemetry_read", Permissions: "GET:/opsDevice/telemetry,GET:/opsDevice/telemetry/summary,GET:/opsDevice/telemetry/processes,GET:/opsDevice/telemetry/processDetail,POST:/opsDevice/telemetry/refresh", Sort: 10},
		}); err != nil {
			return err
		}
		return ensureMenuButtonPermissions(tx, "opsHardware", []AdminMenu{
			{Title: "查询硬件资产与部件", Name: "opsHardware_read", Permissions: "GET:/opsHardware/overview,GET:/opsHardware/summary,GET:/opsAsset/deviceInventory,GET:/opsAsset/items,GET:/opsAsset/changes,GET:/opsAsset/snapshots,GET:/opsAsset/snapshotDiff,GET:/opsAsset/list,GET:/opsAsset/view", Sort: 10},
			{Title: "触发硬件采集与核查", Name: "opsHardware_operate", Permissions: "POST:/opsAsset/collect,POST:/opsAsset/changes/ack", Sort: 11},
			{Title: "维护手工资产台账", Name: "opsHardware_manual", Permissions: "POST:/opsAsset/edit,POST:/opsAsset/delete,POST:/opsAsset/status", Sort: 12},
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
