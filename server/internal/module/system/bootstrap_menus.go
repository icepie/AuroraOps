package system

import (
	"fmt"

	"gorm.io/gorm"
)

// seedBootstrapMenus adds a minimal usable catalog on first startup only.
// Names, routes, and components follow AuroraOps' legacy menu seed. The super
// role can see these by definition; no role-menu grants are inserted.
func seedBootstrapMenus(tx *gorm.DB) error {
	var count int64
	if err := tx.Model(&AdminMenu{}).Count(&count).Error; err != nil {
		return fmt.Errorf("query existing menu catalog: %w", err)
	}
	if count > 0 {
		return nil
	}

	groups := []struct {
		parent   AdminMenu
		children []AdminMenu
	}{
		{
			parent: AdminMenu{Title: "运维总览", Name: "Dashboard", Path: "/dashboard", Icon: "DashboardOutlined", Redirect: "/dashboard/console", Sort: 10},
			children: []AdminMenu{
				{Title: "运维总览", Name: "dashboard_console", Path: "console", Component: "/dashboard/console/console", Sort: 20},
			},
		},
		{
			parent: AdminMenu{Title: "组织管理", Name: "Org", Path: "/org", Icon: "AppstoreOutlined", Redirect: "/org/user", AlwaysShow: 1, Sort: 20},
			children: []AdminMenu{
				{Title: "后台用户", Name: "user", Path: "user", Component: "/org/user/user", Permissions: "GET:/member/list", Sort: 10},
				{Title: "部门管理", Name: "org_dept", Path: "dept", Component: "/org/dept/dept", Permissions: "GET:/dept/list,GET:/dept/option", Sort: 20},
				{Title: "岗位管理", Name: "org_post", Path: "post", Component: "/org/post/post", Permissions: "GET:/post/list", Sort: 30},
			},
		},
		{
			parent: AdminMenu{Title: "运维管理", Name: "opsManage", Path: "/ops", Icon: "ClusterOutlined", Redirect: "/ops/device", AlwaysShow: 1, Sort: 30},
			children: []AdminMenu{
				{Title: "设备管理", Name: "opsDevice", Path: "device", Component: "/ops/device/index", Permissions: "GET:/opsDevice/list,GET:/opsDevice/view,GET:/opsDeviceGroup/option", Sort: 10},
				{Title: "硬件管理", Name: "opsHardware", Path: "hardware", Component: "/ops/hardware/index", Permissions: "GET:/opsHardware/overview", Sort: 20, Hidden: 1},
			},
		},
		{
			parent: AdminMenu{Title: "权限管理", Name: "Permission", Path: "/permission", Icon: "SafetyCertificateOutlined", Redirect: "/permission/menu", AlwaysShow: 1, Sort: 40},
			children: []AdminMenu{
				{Title: "菜单权限", Name: "permission_menu", Path: "menu", Component: "/permission/menu/menu", Permissions: "GET:/menu/list", Sort: 10},
				{Title: "角色权限", Name: "permission_role", Path: "role", Component: "/permission/role/role", Permissions: "GET:/role/list,GET:/role/getPermissions", Sort: 20},
			},
		},
	}

	for _, group := range groups {
		root := group.parent
		root.Type, root.Level, root.Status = 1, 1, StatusEnabled
		root.Component = "LAYOUT"
		if err := tx.Create(&root).Error; err != nil {
			return fmt.Errorf("create default menu %s: %w", root.Name, err)
		}
		for i := range group.children {
			child := &group.children[i]
			child.Pid, child.Type, child.Level, child.Status = root.ID, 2, 2, StatusEnabled
			child.Tree = fmt.Sprintf("tr_%d ", root.ID)
		}
		if err := tx.Create(&group.children).Error; err != nil {
			return fmt.Errorf("create default submenus for %s: %w", root.Name, err)
		}
	}
	return nil
}
