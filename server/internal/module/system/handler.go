package system

import (
	"auroraops/internal/middleware"
	"encoding/json"
	"errors"
	"fmt"
	"gorm.io/gorm"
	"net/http"
	"strconv"
	"strings"

	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

type Handler struct {
	svc *Service
}

func NewHandler(svc *Service) *Handler {
	return &Handler{svc: svc}
}

func parsePage(c *gin.Context) (int, int) {
	page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
	pageSize, _ := strconv.Atoi(c.DefaultQuery("pageSize", "10"))
	if page <= 0 {
		page = 1
	}
	if pageSize <= 0 || pageSize > 200 {
		pageSize = 10
	}
	return page, pageSize
}

// ---------- Member ----------

func (h *Handler) MemberList(c *gin.Context) {
	page, pageSize := parsePage(c)
	q := h.svc.db.WithContext(c.Request.Context()).Model(&AdminMember{})
	if kw := c.Query("username"); kw != "" {
		q = q.Where("username LIKE ? OR real_name LIKE ?", "%"+kw+"%", "%"+kw+"%")
	}
	if roleID := c.Query("roleId"); roleID != "" {
		q = q.Where("role_id = ?", roleID)
	}
	if deptID := c.Query("deptId"); deptID != "" {
		q = q.Where("dept_id = ?", deptID)
	}

	if status := c.Query("status"); status != "" {
		value, err := strconv.Atoi(status)
		if err != nil || (value != StatusEnabled && value != StatusDisabled) {
			response.Fail(c, response.CodeBadRequest, "无效的账号状态")
			return
		}
		q = q.Where("status = ?", value)
	}
	if email := c.Query("email"); email != "" {
		q = q.Where("email LIKE ?", "%"+email+"%")
	}
	if mobile := c.Query("mobile"); mobile != "" {
		q = q.Where("mobile LIKE ?", "%"+mobile+"%")
	}

	var total int64
	if err := q.Count(&total).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	var list []AdminMember
	if err := q.Order("id DESC").Offset((page - 1) * pageSize).Limit(pageSize).Find(&list).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, response.NewPageData(list, page, pageSize, total))
}

type memberEditReq struct {
	ID       int64  `json:"id"`
	DeptID   int64  `json:"deptId"`
	RoleID   int64  `json:"roleId" binding:"required"`
	Username string `json:"username" binding:"required"`
	RealName string `json:"realName"`
	Password string `json:"password"`
	Avatar   string `json:"avatar"`
	Sex      int    `json:"sex"`
	Email    string `json:"email"`
	Mobile   string `json:"mobile"`
	Remark   string `json:"remark"`
	Status   int    `json:"status"`
}

func rejectAdminChange(c *gin.Context, err error) {
	var rule adminRuleError
	switch {
	case errors.Is(err, gorm.ErrRecordNotFound):
		response.Fail(c, response.CodeNotFound, "目标不存在")
	case errors.As(err, &rule):
		response.Fail(c, response.CodeBadRequest, rule.Error())
	default:
		response.Fail(c, response.CodeInternal, "未能完成操作")
	}
}

func (h *Handler) MemberEdit(c *gin.Context) {
	var req memberEditReq
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	m := &AdminMember{
		ID:       req.ID,
		DeptID:   req.DeptID,
		RoleID:   req.RoleID,
		Username: req.Username,
		RealName: req.RealName,
		Avatar:   req.Avatar,
		Sex:      req.Sex,
		Email:    req.Email,
		Mobile:   req.Mobile,
		Remark:   req.Remark,
		Status:   req.Status,
	}
	if m.Status == 0 {
		m.Status = StatusEnabled
	}
	claims, _ := middleware.CurrentClaims(c)
	if err := h.svc.saveMember(c.Request.Context(), claims.UserID, m, req.Password); err != nil {
		rejectAdminChange(c, err)
		return
	}
	response.OK(c, gin.H{"id": m.ID})
}

func (h *Handler) MemberStatus(c *gin.Context) {
	claims, ok := middleware.CurrentClaims(c)
	if !ok || !h.svc.IsSuperRole(claims.RoleKey) {
		response.Fail(c, response.CodeForbidden, "仅超级管理员可操作")
		return
	}
	var req struct {
		ID     int64 `json:"id" binding:"required"`
		Status int   `json:"status" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || req.ID <= 0 {
		response.Fail(c, response.CodeBadRequest, "请选择账号和状态")
		return
	}
	if err := h.svc.setMemberStatus(c.Request.Context(), claims.UserID, req.ID, req.Status); err != nil {
		rejectAdminChange(c, err)
		return
	}
	response.OK(c, nil)
}

type idReq struct {
	ID int64 `json:"id" binding:"required"`
}

func (h *Handler) MemberDelete(c *gin.Context) {
	var req idReq
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	claims, _ := middleware.CurrentClaims(c)
	if err := h.svc.deleteMember(c.Request.Context(), claims.UserID, req.ID); err != nil {
		rejectAdminChange(c, err)
		return
	}
	response.OK(c, nil)
}

// ---------- Role ----------

func (h *Handler) RoleList(c *gin.Context) {
	page, pageSize := parsePage(c)
	q := h.svc.db.WithContext(c.Request.Context()).Model(&AdminRole{})
	var total int64
	if err := q.Count(&total).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	var list []AdminRole
	if err := q.Order("sort ASC, id ASC").Offset((page - 1) * pageSize).Limit(pageSize).Find(&list).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, response.NewPageData(list, page, pageSize, total))
}

func (h *Handler) RoleEdit(c *gin.Context) {
	var req AdminRole
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if req.Name == "" || req.Key == "" {
		response.Fail(c, response.CodeBadRequest, "角色名称和权限标识不能为空")
		return
	}
	if req.Status == 0 {
		req.Status = StatusEnabled
	}
	if err := h.svc.saveRole(c.Request.Context(), &req); err != nil {
		rejectAdminChange(c, err)
		return
	}
	response.OK(c, gin.H{"id": req.ID})
}

func (h *Handler) RoleDelete(c *gin.Context) {
	var req idReq
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if err := h.svc.deleteRole(c.Request.Context(), req.ID); err != nil {
		rejectAdminChange(c, err)
		return
	}
	response.OK(c, nil)
}

func (h *Handler) RoleGetPermissions(c *gin.Context) {
	roleID, err := strconv.ParseInt(c.Query("id"), 10, 64)
	if err != nil || roleID <= 0 {
		response.Fail(c, response.CodeBadRequest, "无效的角色ID")
		return
	}
	var menuIDs []int64
	if err := h.svc.db.WithContext(c.Request.Context()).
		Model(&AdminRoleMenu{}).
		Where("role_id = ?", roleID).
		Pluck("menu_id", &menuIDs).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, gin.H{"menuIds": menuIDs})
}

type rolePermissionsReq struct {
	ID              int64    `json:"id" binding:"required"`
	MenuIDs         []int64  `json:"menuIds"`
	ExpectedMenuIDs *[]int64 `json:"expectedMenuIds"`
}

func (h *Handler) RoleUpdatePermissions(c *gin.Context) {
	var req rolePermissionsReq
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if err := h.svc.updateRolePermissions(c.Request.Context(), req.ID, req.MenuIDs, req.ExpectedMenuIDs); err != nil {
		if errors.Is(err, errRoleGrantsConflict) {
			response.Fail(c, http.StatusConflict, err.Error())
			return
		}
		rejectAdminChange(c, err)
		return
	}
	response.OK(c, nil)
}

// ---------- Menu ----------

func (h *Handler) MenuList(c *gin.Context) {
	var menus []AdminMenu
	if err := h.svc.db.WithContext(c.Request.Context()).Order("sort ASC, id ASC").Find(&menus).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	markManagedMenus(menus)
	response.OK(c, gin.H{"list": buildMenuTree(menus, 0)})
}

func (h *Handler) MenuEdit(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxMenuIconBytes*2)
	var fields map[string]json.RawMessage
	if err := c.ShouldBindJSON(&fields); err != nil {
		response.Fail(c, response.CodeBadRequest, "菜单资料格式错误或文件过大")
		return
	}
	menu, err := h.svc.saveMenu(c.Request.Context(), fields)
	if err != nil {
		rejectAdminChange(c, err)
		return
	}
	response.OK(c, gin.H{"id": menu.ID})
}

func (h *Handler) MenuDelete(c *gin.Context) {
	var req idReq
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "请选择菜单")
		return
	}
	if err := h.svc.deleteMenu(c.Request.Context(), req.ID); err != nil {
		rejectAdminChange(c, err)
		return
	}
	response.OK(c, nil)
}

// ---------- Dept ----------

func (h *Handler) DeptList(c *gin.Context) {
	var list []AdminDept
	if err := h.svc.db.WithContext(c.Request.Context()).Order("sort ASC, id ASC").Find(&list).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, gin.H{"list": list})
}

func (h *Handler) DeptEdit(c *gin.Context) {
	DeviceDepartmentMu.Lock()
	defer DeviceDepartmentMu.Unlock()
	var req AdminDept
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if req.Name == "" {
		response.Fail(c, response.CodeBadRequest, "部门名称不能为空")
		return
	}
	req.Icon = strings.TrimSpace(req.Icon)
	if !isValidBuiltinIcon(req.Icon) {
		response.Fail(c, response.CodeBadRequest, "无效的部门图标标识")
		return
	}
	if req.Status == 0 {
		req.Status = StatusEnabled
	}
	db := h.svc.db.WithContext(c.Request.Context())
	var allDepts []AdminDept
	if err := db.Find(&allDepts).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	byID := make(map[int64]AdminDept, len(allDepts))
	for _, d := range allDepts {
		byID[d.ID] = d
	}
	// Validate parent department & prevent cycles.
	if req.Pid < 0 {
		req.Pid = 0
	}
	if req.ID != 0 && req.Pid == req.ID {
		response.Fail(c, response.CodeBadRequest, "不能将部门设置为自己的下级")
		return
	}
	if req.Pid > 0 {
		parent, ok := byID[req.Pid]
		if !ok {
			response.Fail(c, response.CodeBadRequest, "所选上级部门不存在")
			return
		}
		// Walk ancestors to guard against cycles when moving an existing department.
		if req.ID != 0 {
			cur := parent.Pid
			for cur > 0 {
				if cur == req.ID {
					response.Fail(c, response.CodeBadRequest, "不能将部门移动到其下级部门中")
					return
				}
				p, exists := byID[cur]
				if !exists {
					break
				}
				cur = p.Pid
			}
		}
		req.Level = parent.Level + 1
		req.Tree = strings.TrimSpace(fmt.Sprintf("%s tr_%d", strings.TrimSpace(parent.Tree), parent.ID)) + " "
	} else {
		req.Level = 1
		req.Tree = ""
	}

	if req.ID == 0 {
		if err := db.Create(&req).Error; err != nil {
			response.Fail(c, response.CodeBadRequest, err.Error())
			return
		}
	} else {
		if err := db.Save(&req).Error; err != nil {
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
		// Cascade recompute level and tree for descendants.
		childrenByPID := make(map[int64][]AdminDept)
		for _, d := range allDepts {
			if d.ID == req.ID {
				continue
			}
			childrenByPID[d.Pid] = append(childrenByPID[d.Pid], d)
		}
		var updateChildren func(parent AdminDept) error
		updateChildren = func(parent AdminDept) error {
			for _, ch := range childrenByPID[parent.ID] {
				ch.Level = parent.Level + 1
				ch.Tree = strings.TrimSpace(fmt.Sprintf("%s tr_%d", strings.TrimSpace(parent.Tree), parent.ID)) + " "
				if err := db.Model(&AdminDept{}).Where("id = ?", ch.ID).Updates(map[string]any{
					"level": ch.Level,
					"tree":  ch.Tree,
				}).Error; err != nil {
					return err
				}
				if err := updateChildren(ch); err != nil {
					return err
				}
			}
			return nil
		}
		if err := updateChildren(req); err != nil {
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
	}
	response.OK(c, gin.H{"id": req.ID})
}

func (h *Handler) DeptDelete(c *gin.Context) {
	var req idReq
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	DeviceDepartmentMu.Lock()
	defer DeviceDepartmentMu.Unlock()
	db := h.svc.db.WithContext(c.Request.Context())
	var count int64
	if err := db.Model(&AdminDept{}).Where("pid = ?", req.ID).Count(&count).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	if count > 0 {
		response.Fail(c, response.CodeBadRequest, "请先移除下级部门")
		return
	}
	table := db.NamingStrategy.TableName("OpsDevice")
	if db.Migrator().HasTable(table) {
		if err := db.Table(table).Where("department_id = ?", req.ID).Count(&count).Error; err != nil {
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
		if count > 0 {
			response.Fail(c, response.CodeBadRequest, "部门仍有设备，请先解除关联")
			return
		}
	}
	if err := db.Delete(&AdminDept{}, req.ID).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, nil)
}

// ---------- Post ----------

func (h *Handler) PostList(c *gin.Context) {
	page, pageSize := parsePage(c)
	q := h.svc.db.WithContext(c.Request.Context()).Model(&AdminPost{})
	var total int64
	if err := q.Count(&total).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	var list []AdminPost
	if err := q.Order("sort ASC, id ASC").Offset((page - 1) * pageSize).Limit(pageSize).Find(&list).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, response.NewPageData(list, page, pageSize, total))
}

func (h *Handler) PostEdit(c *gin.Context) {
	var req AdminPost
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if req.Name == "" || req.Code == "" {
		response.Fail(c, response.CodeBadRequest, "岗位名称和编码不能为空")
		return
	}
	if req.Status == 0 {
		req.Status = StatusEnabled
	}
	if req.ID == 0 {
		if err := h.svc.db.WithContext(c.Request.Context()).Create(&req).Error; err != nil {
			response.Fail(c, response.CodeBadRequest, err.Error())
			return
		}
	} else {
		if err := h.svc.db.WithContext(c.Request.Context()).Save(&req).Error; err != nil {
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
	}
	response.OK(c, gin.H{"id": req.ID})
}

func (h *Handler) PostDelete(c *gin.Context) {
	var req idReq
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if err := h.svc.db.WithContext(c.Request.Context()).Delete(&AdminPost{}, req.ID).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, nil)
}
