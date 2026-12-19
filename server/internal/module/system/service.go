package system

import (
	"context"
	"errors"
	"sort"
	"strings"

	"auroraops/internal/pkg/password"
	"auroraops/internal/pkg/rbac"
	"gorm.io/gorm"
)

type Service struct {
	db       *gorm.DB
	enforcer *rbac.Enforcer
}

func NewService(db *gorm.DB, enforcer *rbac.Enforcer) *Service {
	return &Service{db: db, enforcer: enforcer}
}

// MenuNode represents a hierarchical menu tree node returned to web/.
type MenuNode struct {
	AdminMenu
	Children []*MenuNode `json:"children,omitempty"`
}

// RouteMeta matches web/src/router dynamic route meta format.
type RouteMeta struct {
	Type        int      `json:"type"`
	Title       string   `json:"title"`
	Icon        string   `json:"icon,omitempty"`
	KeepAlive   bool     `json:"keepAlive,omitempty"`
	Hidden      bool     `json:"hidden,omitempty"`
	Affix       bool     `json:"affix,omitempty"`
	AlwaysShow  bool     `json:"alwaysShow,omitempty"`
	ActiveMenu  string   `json:"activeMenu,omitempty"`
	IsRoot      bool     `json:"isRoot,omitempty"`
	IsFrame     bool     `json:"isFrame,omitempty"`
	FrameSrc    string   `json:"frameSrc,omitempty"`
	Permissions []string `json:"permissions,omitempty"`
	Sort        int      `json:"sort"`
}

// DynamicRoute matches the structure consumed by web/src/store/modules/asyncRoute.ts.
type DynamicRoute struct {
	ID        int64           `json:"id"`
	Pid       int64           `json:"pid"`
	Path      string          `json:"path"`
	Name      string          `json:"name"`
	Component string          `json:"component,omitempty"`
	Redirect  string          `json:"redirect,omitempty"`
	Meta      RouteMeta       `json:"meta"`
	Children  []*DynamicRoute `json:"children,omitempty"`
}

func (s *Service) FindMemberByUsername(ctx context.Context, username string) (*AdminMember, error) {
	var m AdminMember
	if err := s.db.WithContext(ctx).Where("username = ?", username).First(&m).Error; err != nil {
		return nil, err
	}
	return &m, nil
}

func (s *Service) FindMemberByID(ctx context.Context, id int64) (*AdminMember, error) {
	var m AdminMember
	if err := s.db.WithContext(ctx).First(&m, id).Error; err != nil {
		return nil, err
	}
	return &m, nil
}

func (s *Service) FindRoleByID(ctx context.Context, id int64) (*AdminRole, error) {
	var r AdminRole
	if err := s.db.WithContext(ctx).First(&r, id).Error; err != nil {
		return nil, err
	}
	return &r, nil
}

// RolePermissions returns the flat permission strings for a role.
func (s *Service) IsSuperRole(roleKey string) bool {
	return roleKey == s.enforcer.SuperRoleKey()
}

func (s *Service) RolePermissions(ctx context.Context, roleID int64, roleKey string) ([]string, error) {
	if roleKey == s.enforcer.SuperRoleKey() {
		return []string{"*"}, nil
	}
	menus, err := s.roleMenus(ctx, roleID, false)
	if err != nil {
		return nil, err
	}
	seen := make(map[string]struct{})
	perms := make([]string, 0)
	for _, m := range menus {
		for _, p := range splitPermissions(m.Permissions) {
			if _, ok := seen[p]; !ok {
				seen[p] = struct{}{}
				perms = append(perms, p)
			}
		}
	}
	return perms, nil
}

// DynamicRoutes builds the nested route tree for web/ sidebar rendering.
func (s *Service) DynamicRoutes(ctx context.Context, roleID int64, roleKey string) ([]*DynamicRoute, error) {
	isSuper := roleKey == s.enforcer.SuperRoleKey()
	menus, err := s.roleMenus(ctx, roleID, isSuper)
	if err != nil {
		return nil, err
	}
	if !isSuper && len(menus) > 0 {
		menus, err = s.withNavigationAncestors(ctx, menus)
		if err != nil {
			return nil, err
		}
	}
	return buildRouteTree(menus, 0), nil
}

// Include unassigned enabled directory ancestors only as navigation wrappers.
// This never changes RolePermissions, Casbin policies, or assigned menu IDs.
func (s *Service) withNavigationAncestors(ctx context.Context, menus []AdminMenu) ([]AdminMenu, error) {
	seen := make(map[int64]bool, len(menus))
	for _, menu := range menus {
		seen[menu.ID] = true
	}
	for i := 0; i < len(menus); i++ {
		pid := menus[i].Pid
		if menus[i].Type == 3 || pid <= 0 || seen[pid] {
			continue
		}
		seen[pid] = true
		var ancestor AdminMenu
		err := s.db.WithContext(ctx).Where("id = ? AND status = ? AND type = ?", pid, StatusEnabled, 1).Take(&ancestor).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			continue
		}
		if err != nil {
			return nil, err
		}
		ancestor.Permissions = ""
		ancestor.Redirect = ""
		menus = append(menus, ancestor)
	}
	sort.Slice(menus, func(i, j int) bool {
		if menus[i].Sort != menus[j].Sort {
			return menus[i].Sort < menus[j].Sort
		}
		return menus[i].ID < menus[j].ID
	})
	return menus, nil
}

func (s *Service) roleMenus(ctx context.Context, roleID int64, isSuper bool) ([]AdminMenu, error) {
	var menus []AdminMenu
	q := s.db.WithContext(ctx).Model(&AdminMenu{}).Where("status = ?", StatusEnabled)
	if !isSuper {
		var menuIDs []int64
		if err := s.db.WithContext(ctx).
			Model(&AdminRoleMenu{}).
			Where("role_id = ?", roleID).
			Pluck("menu_id", &menuIDs).Error; err != nil {
			return nil, err
		}
		if len(menuIDs) == 0 {
			return []AdminMenu{}, nil
		}
		q = q.Where("id IN ?", menuIDs)
	}
	if err := q.Order("sort ASC, id ASC").Find(&menus).Error; err != nil {
		return nil, err
	}
	return menus, nil
}

// UpdateRolePermissions updates admin_role_menu and immediately refreshes Casbin policies.
func (s *Service) UpdateRolePermissions(ctx context.Context, roleID int64, menuIDs []int64) error {
	role, err := s.FindRoleByID(ctx, roleID)
	if err != nil {
		return err
	}
	if role.Key == s.enforcer.SuperRoleKey() {
		return errors.New("超级管理员拥有全部权限，无需修改")
	}

	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("role_id = ?", roleID).Delete(&AdminRoleMenu{}).Error; err != nil {
			return err
		}
		if len(menuIDs) > 0 {
			rows := make([]AdminRoleMenu, 0, len(menuIDs))
			seen := make(map[int64]struct{}, len(menuIDs))
			for _, mid := range menuIDs {
				if mid <= 0 {
					continue
				}
				if _, ok := seen[mid]; ok {
					continue
				}
				seen[mid] = struct{}{}
				rows = append(rows, AdminRoleMenu{RoleID: roleID, MenuID: mid})
			}
			if len(rows) > 0 {
				if err := tx.Create(&rows).Error; err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		return err
	}

	return s.SyncRoleCasbin(ctx, role.ID, role.Key)
}

// SyncRoleCasbin reloads a role's menu permissions into Casbin policies.
func (s *Service) SyncRoleCasbin(ctx context.Context, roleID int64, roleKey string) error {
	if roleKey == s.enforcer.SuperRoleKey() {
		return nil
	}
	menus, err := s.roleMenus(ctx, roleID, false)
	if err != nil {
		return err
	}
	perms := make([]string, 0)
	for _, m := range menus {
		perms = append(perms, splitPermissions(m.Permissions)...)
	}
	return s.enforcer.ReplaceRolePolicies(roleKey, perms)
}

// SyncAllRolesCasbin synchronizes all enabled non-super roles into Casbin on startup.
func (s *Service) SyncAllRolesCasbin(ctx context.Context) error {
	var roles []AdminRole
	if err := s.db.WithContext(ctx).Where("status = ?", StatusEnabled).Find(&roles).Error; err != nil {
		return err
	}
	for _, role := range roles {
		if err := s.SyncRoleCasbin(ctx, role.ID, role.Key); err != nil {
			return err
		}
	}
	return nil
}

// SaveMember creates or updates an AdminMember (hashing password with bcrypt when supplied).
func (s *Service) SaveMember(ctx context.Context, m *AdminMember, rawPassword string) error {
	if m.ID == 0 {
		if strings.TrimSpace(rawPassword) == "" {
			return errors.New("新建用户必须设置密码")
		}
		hash, err := password.Hash(rawPassword)
		if err != nil {
			return err
		}
		m.PasswordHash = hash
		m.Salt = ""
		if m.Status == 0 {
			m.Status = StatusEnabled
		}
		return s.db.WithContext(ctx).Create(m).Error
	}

	updates := map[string]interface{}{
		"dept_id":   m.DeptID,
		"role_id":   m.RoleID,
		"real_name": m.RealName,
		"email":     m.Email,
		"mobile":    m.Mobile,
		"avatar":    m.Avatar,
		"sex":       m.Sex,
		"remark":    m.Remark,
		"status":    m.Status,
	}
	if strings.TrimSpace(rawPassword) != "" {
		hash, err := password.Hash(rawPassword)
		if err != nil {
			return err
		}
		updates["password_hash"] = hash
		updates["salt"] = ""
	}
	return s.db.WithContext(ctx).Model(&AdminMember{}).Where("id = ?", m.ID).Updates(updates).Error
}

func splitPermissions(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	parts := strings.FieldsFunc(raw, func(r rune) bool {
		return r == ',' || r == ';' || r == '\n'
	})
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if p = strings.TrimSpace(p); p != "" && !rbac.IsGlobalPermission(p) {
			out = append(out, p)
		}
	}
	return out
}

func buildMenuTree(menus []AdminMenu, pid int64) []*MenuNode {
	var nodes []*MenuNode
	for _, m := range menus {
		if m.Pid != pid {
			continue
		}
		node := &MenuNode{AdminMenu: m}
		node.Children = buildMenuTree(menus, m.ID)
		nodes = append(nodes, node)
	}
	return nodes
}

func buildRouteTree(menus []AdminMenu, pid int64) []*DynamicRoute {
	routes := make([]*DynamicRoute, 0)
	for _, m := range menus {
		if m.Pid != pid || m.Type == 3 { // type 3 = button permission, not a route
			continue
		}
		route := &DynamicRoute{
			ID:        m.ID,
			Pid:       m.Pid,
			Path:      m.Path,
			Name:      m.Name,
			Component: m.Component,
			Redirect:  m.Redirect,
			Meta: RouteMeta{
				Type:        m.Type,
				Title:       m.Title,
				Icon:        m.Icon,
				KeepAlive:   m.KeepAlive == 1,
				Hidden:      m.Hidden == 1,
				Affix:       m.Affix == 1,
				AlwaysShow:  m.AlwaysShow == 1,
				ActiveMenu:  m.ActiveMenu,
				IsRoot:      m.IsRoot == 1,
				IsFrame:     m.IsFrame == 1,
				FrameSrc:    m.FrameSrc,
				Permissions: splitPermissions(m.Permissions),
				Sort:        m.Sort,
			},
			Children: buildRouteTree(menus, m.ID),
		}
		routes = append(routes, route)
	}
	return routes
}
