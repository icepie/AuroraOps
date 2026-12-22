package system

import (
	"time"

	"gorm.io/gorm"
)

const (
	StatusEnabled  = 1
	StatusDisabled = 2
)

// AdminMember maps to <prefix>admin_member.
type AdminMember struct {
	ID           int64      `json:"id" gorm:"primaryKey;autoIncrement;column:id"`
	DeptID       int64      `json:"deptId" gorm:"column:dept_id;index;default:0"`
	RoleID       int64      `json:"roleId" gorm:"column:role_id;index;default:0"`
	RealName     string     `json:"realName" gorm:"column:real_name;size:64;default:''"`
	Username     string     `json:"username" gorm:"column:username;size:64;uniqueIndex;not null"`
	PasswordHash string     `json:"-" gorm:"column:password_hash;size:255;not null"`
	Salt         string     `json:"-" gorm:"column:salt;size:32;default:''"`
	Avatar       string     `json:"avatar" gorm:"column:avatar;size:255;default:''"`
	Sex          int        `json:"sex" gorm:"column:sex;default:3"`
	Email        string     `json:"email" gorm:"column:email;size:128;default:''"`
	Mobile       string     `json:"mobile" gorm:"column:mobile;size:32;default:''"`
	Pid          int64      `json:"pid" gorm:"column:pid;default:0"`
	Level        int        `json:"level" gorm:"column:level;default:1"`
	Tree         string     `json:"tree" gorm:"column:tree;size:255;default:''"`
	LastActiveAt *time.Time `json:"lastActiveAt" gorm:"column:last_active_at"`
	Remark       string     `json:"remark" gorm:"column:remark;size:255;default:''"`
	Status       int        `json:"status" gorm:"column:status;default:1"`
	CreatedAt    time.Time  `json:"createdAt" gorm:"column:created_at"`
	UpdatedAt    time.Time  `json:"updatedAt" gorm:"column:updated_at"`
}

// AdminRole maps to <prefix>admin_role.
type AdminRole struct {
	ID         int64     `json:"id" gorm:"primaryKey;autoIncrement;column:id"`
	Name       string    `json:"name" gorm:"column:name;size:64;not null"`
	Key        string    `json:"key" gorm:"column:key;size:64;uniqueIndex;not null"`
	DataScope  int       `json:"dataScope" gorm:"column:data_scope;default:1"`
	CustomDept string    `json:"customDept" gorm:"column:custom_dept;type:text"`
	Pid        int64     `json:"pid" gorm:"column:pid;default:0"`
	Level      int       `json:"level" gorm:"column:level;default:1"`
	Tree       string    `json:"tree" gorm:"column:tree;size:255;default:''"`
	Remark     string    `json:"remark" gorm:"column:remark;size:255;default:''"`
	Sort       int       `json:"sort" gorm:"column:sort;default:10"`
	Status     int       `json:"status" gorm:"column:status;default:1"`
	CreatedAt  time.Time `json:"createdAt" gorm:"column:created_at"`
	UpdatedAt  time.Time `json:"updatedAt" gorm:"column:updated_at"`
}

// AdminMenu maps to <prefix>admin_menu.
type AdminMenu struct {
	ID             int64     `json:"id" gorm:"primaryKey;autoIncrement;column:id"`
	Pid            int64     `json:"pid" gorm:"column:pid;index;default:0"`
	Level          int       `json:"level" gorm:"column:level;default:1"`
	Tree           string    `json:"tree" gorm:"column:tree;size:255;default:''"`
	Title          string    `json:"title" gorm:"column:title;size:64;not null"`
	Name           string    `json:"name" gorm:"column:name;size:64;default:''"`
	Path           string    `json:"path" gorm:"column:path;size:200;default:''"`
	Icon           string    `json:"icon" gorm:"column:icon;size:128;default:''"`
	IconData       string    `json:"iconData,omitempty" gorm:"column:icon_data;type:mediumtext"`
	Builtin        bool      `json:"builtin" gorm:"-"`
	Protected      bool      `json:"protected" gorm:"-"`
	Type           int       `json:"type" gorm:"column:type;default:2"` // 1:目录 2:菜单 3:按钮
	Redirect       string    `json:"redirect" gorm:"column:redirect;size:200;default:''"`
	Permissions    string    `json:"permissions" gorm:"column:permissions;type:text"`
	PermissionName string    `json:"permissionName" gorm:"column:permission_name;size:128;default:''"`
	Component      string    `json:"component" gorm:"column:component;size:200;default:''"`
	AlwaysShow     int       `json:"alwaysShow" gorm:"column:always_show;default:0"`
	ActiveMenu     string    `json:"activeMenu" gorm:"column:active_menu;size:128;default:''"`
	IsRoot         int       `json:"isRoot" gorm:"column:is_root;default:0"`
	IsFrame        int       `json:"isFrame" gorm:"column:is_frame;default:0"`
	FrameSrc       string    `json:"frameSrc" gorm:"column:frame_src;size:255;default:''"`
	KeepAlive      int       `json:"keepAlive" gorm:"column:keep_alive;default:0"`
	Hidden         int       `json:"hidden" gorm:"column:hidden;default:0"`
	Affix          int       `json:"affix" gorm:"column:affix;default:0"`
	Sort           int       `json:"sort" gorm:"column:sort;default:10"`
	Remark         string    `json:"remark" gorm:"column:remark;size:255;default:''"`
	Status         int       `json:"status" gorm:"column:status;default:1"`
	CreatedAt      time.Time `json:"createdAt" gorm:"column:created_at"`
	UpdatedAt      time.Time `json:"updatedAt" gorm:"column:updated_at"`
}

// AdminRoleMenu maps to <prefix>admin_role_menu.
type AdminRoleMenu struct {
	RoleID int64 `json:"roleId" gorm:"primaryKey;column:role_id"`
	MenuID int64 `json:"menuId" gorm:"primaryKey;column:menu_id"`
}

// AdminDept maps to <prefix>admin_dept.
type AdminDept struct {
	ID        int64     `json:"id" gorm:"primaryKey;autoIncrement;column:id"`
	Pid       int64     `json:"pid" gorm:"column:pid;index;default:0"`
	Name      string    `json:"name" gorm:"column:name;size:64;not null"`
	Code      string    `json:"code" gorm:"column:code;size:64;default:''"`
	Type      string    `json:"type" gorm:"column:type;size:32;default:''"`
	Icon      string    `json:"icon" gorm:"column:icon;size:64;default:''"`
	Leader    string    `json:"leader" gorm:"column:leader;size:64;default:''"`
	Phone     string    `json:"phone" gorm:"column:phone;size:32;default:''"`
	Email     string    `json:"email" gorm:"column:email;size:128;default:''"`
	Level     int       `json:"level" gorm:"column:level;default:1"`
	Tree      string    `json:"tree" gorm:"column:tree;size:255;default:''"`
	Sort      int       `json:"sort" gorm:"column:sort;default:10"`
	Status    int       `json:"status" gorm:"column:status;default:1"`
	CreatedAt time.Time `json:"createdAt" gorm:"column:created_at"`
	UpdatedAt time.Time `json:"updatedAt" gorm:"column:updated_at"`
}

// AdminPost maps to <prefix>admin_post.
type AdminPost struct {
	ID        int64     `json:"id" gorm:"primaryKey;autoIncrement;column:id"`
	Code      string    `json:"code" gorm:"column:code;size:64;uniqueIndex;not null"`
	Name      string    `json:"name" gorm:"column:name;size:64;not null"`
	Remark    string    `json:"remark" gorm:"column:remark;size:255;default:''"`
	Sort      int       `json:"sort" gorm:"column:sort;default:10"`
	Status    int       `json:"status" gorm:"column:status;default:1"`
	CreatedAt time.Time `json:"createdAt" gorm:"column:created_at"`
	UpdatedAt time.Time `json:"updatedAt" gorm:"column:updated_at"`
}

// AutoMigrate creates or updates the core RBAC tables.
func AutoMigrate(db *gorm.DB) error {
	return db.AutoMigrate(
		&AdminDept{},
		&AdminPost{},
		&AdminRole{},
		&AdminMenu{},
		&AdminRoleMenu{},
		&AdminMember{},
	)
}
