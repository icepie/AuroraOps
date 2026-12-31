package system

import (
	"context"

	"gorm.io/gorm"
)

// EnsureInventoryMenus is additive and idempotent. It seeds the dedicated
// top-level "资产管理" (assetManage) menu group with 4 focused sub-pages and
// least-privilege button permissions, while hiding legacy opsHardware under
// opsManage to prevent duplicate sidebar entries without breaking legacy roles.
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
				Hidden:      1,
				Sort:        20,
			},
		}); err != nil {
			return err
		}

		// Hide legacy opsHardware entry under opsManage so operators use the dedicated 资产管理 group.
		var hwMenu AdminMenu
		if err := tx.Where("name = ? AND type = ?", "opsHardware", 2).First(&hwMenu).Error; err == nil {
			if hwMenu.Hidden == 0 {
				if err := tx.Model(&hwMenu).Update("hidden", 1).Error; err != nil {
					return err
				}
			}
		}

		if err := ensureMenuButtonPermissions(tx, "opsHardware", []AdminMenu{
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
		}); err != nil {
			return err
		}

		// Seed dedicated top-level "资产管理" navigation group.
		if err := ensureMenuGroupChildren(tx, AdminMenu{
			Name: "assetManage", Title: "资产管理", Path: "/assets", Icon: "AppstoreOutlined",
			Component: "LAYOUT", Redirect: "/assets/ledger", Type: 1, Level: 1, Status: StatusEnabled, Sort: 35, AlwaysShow: 1,
		}, []AdminMenu{
			{
				Title:       "资产总览",
				Name:        "assetOverview",
				Path:        "overview",
				Component:   "/assets/overview/index",
				Permissions: "GET:/opsAsset/summary,GET:/opsHardware/summary,GET:/opsHardware/overview",
				Sort:        10,
			},
			{
				Title:       "资产台账",
				Name:        "assetLedger",
				Path:        "ledger",
				Component:   "/assets/ledger/index",
				Permissions: "GET:/opsAsset/unified,GET:/opsAsset/list,GET:/opsAsset/view,GET:/opsAsset/summary,GET:/opsHardware/summary,GET:/opsHardware/overview,GET:/opsAsset/deviceInventory",
				Sort:        20,
			},
			{
				Title:       "外设与部件",
				Name:        "assetPeripherals",
				Path:        "peripherals",
				Component:   "/assets/peripherals/index",
				Permissions: "GET:/opsAsset/items,GET:/opsAsset/deviceInventory,GET:/opsAsset/peripheralControl/summary,GET:/opsAsset/peripheralControl/policy,GET:/opsAsset/peripheralControl/effective,GET:/opsAsset/peripheralControl/whitelist,GET:/opsAsset/peripheralControl/tempAllow,GET:/opsAsset/peripheralControl/events",
				Sort:        30,
			},
			{
				Title:       "变更审计",
				Name:        "assetChanges",
				Path:        "changes",
				Component:   "/assets/changes/index",
				Permissions: "GET:/opsAsset/changes,GET:/opsAsset/snapshots,GET:/opsAsset/snapshotDiff",
				Sort:        40,
			},
		}); err != nil {
			return err
		}

		if err := ensureMenuButtonPermissions(tx, "assetLedger", []AdminMenu{
			{
				Title:       "资产建档与编辑",
				Name:        "assetEnroll",
				Permissions: "POST:/opsAsset/enrollDevices,POST:/opsAsset/enrollItem,POST:/opsAsset/edit,POST:/opsAsset/batchUpdate,POST:/opsAsset/delete,POST:/opsAsset/status",
				Sort:        10,
			},
			{
				Title:       "触发硬件与外设采集",
				Name:        "assetCollect",
				Permissions: "POST:/opsAsset/collect",
				Sort:        20,
			},
		}); err != nil {
			return err
		}

		if err := ensureMenuButtonPermissions(tx, "assetPeripherals", []AdminMenu{
			{
				Title:       "外设管控策略与白名单",
				Name:        "assetPeripheralControl",
				Permissions: "POST:/opsAsset/peripheralControl/policy,POST:/opsAsset/peripheralControl/whitelist,POST:/opsAsset/peripheralControl/whitelist/delete,POST:/opsAsset/peripheralControl/tempAllow,POST:/opsAsset/peripheralControl/tempAllow/revoke",
				Sort:        10,
			},
		}); err != nil {
			return err
		}

		return ensureMenuButtonPermissions(tx, "assetChanges", []AdminMenu{
			{
				Title:       "变更核查确认",
				Name:        "assetChangesAck",
				Permissions: "POST:/opsAsset/changes/ack",
				Sort:        10,
			},
		})
	})
}
