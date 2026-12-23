package system

import (
	"context"
	"errors"
	"fmt"

	"gorm.io/gorm"
)

// EnsureMonitorMenus is additive. Do not overwrite custom roles, layout or
// operator changes (including deliberately disabled monitor entries).
func EnsureMonitorMenus(ctx context.Context, db *gorm.DB) error {
	return db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var parent AdminMenu
		err := tx.Where("pid = ? AND path = ? AND type = ?", 0, "/monitor", 1).First(&parent).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			parent = AdminMenu{Name: "monitor_system", Title: "系统监控", Path: "/monitor", Component: "LAYOUT", Type: 1, Level: 1, Status: StatusEnabled, Sort: 50}
			if e := tx.Create(&parent).Error; e != nil {
				return e
			}
		} else if err != nil {
			return err
		}
		for _, child := range []AdminMenu{
			{Title: "在线用户", Name: "monitor_online", Path: "online", Permissions: "GET:/monitor/online", Sort: 10},
			{Title: "服务监控", Name: "monitor_serve_monitor", Path: "serve_monitor", Permissions: "GET:/monitor/service", Sort: 20},
			{Title: "日志中心", Name: "monitor_logs", Path: "logs", Permissions: "GET:/monitor/logs", Sort: 30},
		} {
			var existing AdminMenu
			err := tx.Where("name = ?", child.Name).First(&existing).Error
			if err == nil {
				want := child.Permissions
				if existing.Permissions == "" && existing.Pid == parent.ID {
					if err := tx.Model(&existing).Update("permissions", want).Error; err != nil {
						return err
					}
				}
				continue
			}
			if !errors.Is(err, gorm.ErrRecordNotFound) {
				return err
			}
			child.Pid, child.Type, child.Level, child.Status = parent.ID, 2, 2, StatusEnabled
			child.Tree = fmt.Sprintf("tr_%d ", parent.ID)
			if err := tx.Create(&child).Error; err != nil {
				return err
			}
		}
		return nil
	})
}
