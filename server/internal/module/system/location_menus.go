package system

import (
	"context"
	"errors"
	"fmt"

	"gorm.io/gorm"
)

// EnsureLocationMenus is additive. It inserts the standalone location management
// entry under /ops when absent without overwriting custom roles, layout, or
// operator edits (including deliberately disabled entries).
func EnsureLocationMenus(ctx context.Context, db *gorm.DB) error {
	return db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var parent AdminMenu
		err := tx.Where("pid = ? AND path = ? AND type = ?", 0, "/ops", 1).First(&parent).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			parent = AdminMenu{
				Title:      "运维管理",
				Name:       "opsManage",
				Path:       "/ops",
				Icon:       "ClusterOutlined",
				Redirect:   "/ops/device",
				AlwaysShow: 1,
				Component:  "LAYOUT",
				Type:       1,
				Level:      1,
				Status:     StatusEnabled,
				Sort:       30,
			}
			if e := tx.Create(&parent).Error; e != nil {
				return e
			}
		} else if err != nil {
			return err
		}

		wantPerms := "GET:/opsLocation/list,GET:/opsLocation/view,GET:/opsLocation/option"
		var existing AdminMenu
		err = tx.Where("name = ?", "opsLocation").First(&existing).Error
		if err == nil {
			if existing.Permissions == "" && existing.Pid == parent.ID {
				return tx.Model(&existing).Update("permissions", wantPerms).Error
			}
			return nil
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		child := AdminMenu{
			Pid:         parent.ID,
			Level:       2,
			Tree:        fmt.Sprintf("tr_%d ", parent.ID),
			Title:       "位置管理",
			Name:        "opsLocation",
			Path:        "location",
			Component:   "/ops/location/index",
			Permissions: wantPerms,
			Type:        2,
			Status:      StatusEnabled,
			Sort:        30,
		}
		if err := tx.Create(&child).Error; err != nil {
			return err
		}
		btn := AdminMenu{
			Pid:         child.ID,
			Title:       "位置管理操作",
			Name:        "opsLocation_operate",
			Permissions: "POST:/opsLocation/edit,POST:/opsLocation/delete,POST:/opsLocation/status",
			Type:        3,
			Status:      StatusEnabled,
			Sort:        10,
		}
		return tx.Where("name = ?", btn.Name).FirstOrCreate(&btn).Error
	})
}
