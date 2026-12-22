package system

import (
	"errors"

	"auroraops/internal/middleware"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

type deptOption struct {
	ID       int64         `json:"id"`
	Pid      int64         `json:"pid"`
	Name     string        `json:"name"`
	Icon     string        `json:"icon,omitempty"`
	Label    string        `json:"label"`
	Value    int64         `json:"value"`
	Children []*deptOption `json:"children,omitempty"`
}

// DeptOption returns enabled department choices for member-management pickers.
func (h *Handler) DeptOption(c *gin.Context) {
	claims, ok := middleware.CurrentClaims(c)
	if !ok {
		response.Fail(c, response.CodeUnauthorized, "请先登录")
		return
	}

	ctx := c.Request.Context()
	var root int64
	if claims.RoleKey != h.svc.enforcer.SuperRoleKey() {
		member, err := h.svc.FindMemberByID(ctx, claims.UserID)
		switch {
		case errors.Is(err, gorm.ErrRecordNotFound) || (err == nil && member.Status != StatusEnabled):
			response.Fail(c, response.CodeForbidden, "账号不可用")
			return
		case err != nil:
			response.Fail(c, response.CodeInternal, "加载部门选项失败")
			return
		}
		root = member.DeptID
		if root <= 0 {
			response.OK(c, gin.H{"list": []*deptOption{}})
			return
		}
	}

	var departments []AdminDept
	err := h.svc.db.WithContext(ctx).
		Select("id", "pid", "name", "icon").
		Where("status = ?", StatusEnabled).
		Order("sort ASC, id ASC").
		Find(&departments).Error
	if err != nil {
		response.Fail(c, response.CodeInternal, "加载部门选项失败")
		return
	}

	byParent := make(map[int64][]AdminDept, len(departments))
	rootEnabled := root == 0
	for _, department := range departments {
		byParent[department.Pid] = append(byParent[department.Pid], department)
		if department.ID == root {
			rootEnabled = true
		}
	}
	list := make([]*deptOption, 0)
	if rootEnabled {
		list = buildDeptOptions(root, byParent, map[int64]bool{root: true})
	}
	response.OK(c, gin.H{"list": list})
}

func buildDeptOptions(parent int64, byParent map[int64][]AdminDept, seen map[int64]bool) []*deptOption {
	list := make([]*deptOption, 0, len(byParent[parent]))
	for _, item := range byParent[parent] {
		if seen[item.ID] {
			continue
		}
		seen[item.ID] = true
		list = append(list, &deptOption{
			ID: item.ID, Pid: item.Pid, Name: item.Name, Icon: item.Icon,
			Label: item.Name, Value: item.ID,
			Children: buildDeptOptions(item.ID, byParent, seen),
		})
	}
	return list
}

// CanSetDeviceDepartment applies the same scope as the authorized department picker.
// Clearing a binding still requires access to the picker and the device edit route.
func (h *Handler) CanSetDeviceDepartment(c *gin.Context, target int64) (bool, error) {
	claims, ok := middleware.CurrentClaims(c)
	if !ok || h.svc.enforcer == nil {
		return false, nil
	}
	allowed, err := h.svc.enforcer.Enforce(claims.RoleKey, "/dept/option", "GET")
	if err != nil || !allowed {
		return false, err
	}
	if claims.RoleKey == h.svc.enforcer.SuperRoleKey() || target == 0 {
		return true, nil
	}
	ctx := c.Request.Context()
	member, err := h.svc.FindMemberByID(ctx, claims.UserID)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if member.Status != StatusEnabled || member.DeptID <= 0 || member.DeptID == target {
		return false, nil
	}
	ids, err := DeviceDepartmentIDs(ctx, h.svc.db, member.DeptID)
	if err != nil {
		return false, err
	}
	for _, id := range ids {
		if id == target {
			return true, nil
		}
	}
	return false, nil
}
