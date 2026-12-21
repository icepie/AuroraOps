package system

import (
	"context"

	"gorm.io/gorm"
)

// EnsureInventoryMenus is additive and idempotent. It seeds two least-privilege,
// read-only button permissions under opsHardware for observed inventory snapshots
// and hardware change history without granting them to non-super roles by default.
func EnsureInventoryMenus(ctx context.Context, db *gorm.DB) error {
	return db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := ensureMenuGroupChildren(tx, AdminMenu{
			Name: "opsManage", Title: "运维管理", Path: "/ops", Icon: "ClusterOutlined",
			Component: "LAYOUT", Type: 1, Level: 1, Status: StatusEnabled, Sort: 30, AlwaysShow: 1,
		}, []AdminMenu{
			{
				Title:       "硬件资产",
				Name:        "opsHardware",
				Path:        "hardware",
				Component:   "/ops/hardware/index",
				Permissions: "GET:/opsHardware/overview",
				Sort:        20,
			},
		}); err != nil {
			return err
		}

		// Upgrade legacy installations where opsHardware was previously hidden under the old title "硬件管理".
		var hwMenu AdminMenu
		if err := tx.Where("name = ? AND type = ?", "opsHardware", 2).First(&hwMenu).Error; err == nil {
			if hwMenu.Title == "硬件管理" {
				updates := map[string]any{"title": "硬件资产"}
				if hwMenu.Hidden == 1 {
					updates["hidden"] = 0
				}
				if err := tx.Model(&hwMenu).Updates(updates).Error; err != nil {
					return err
				}
			}
		}

		return ensureMenuButtonPermissions(tx, "opsHardware", []AdminMenu{
			{
				Title:       "查看设备硬件观测",
				Name:        "opsInventorySnapshot",
				Permissions: "GET:/opsAsset/deviceInventory",
				Sort:        10,
			},
			{
				Title:       "查看硬件观测变更",
				Name:        "opsInventoryChanges",
				Permissions: "GET:/opsAsset/changes",
				Sort:        20,
			},
		})
	})
}
