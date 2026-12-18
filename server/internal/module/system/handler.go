package system

import (
	"strconv"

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
	if err := h.svc.SaveMember(c.Request.Context(), m, req.Password); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	response.OK(c, gin.H{"id": m.ID})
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
	if err := h.svc.db.WithContext(c.Request.Context()).Delete(&AdminMember{}, req.ID).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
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
	if req.ID == 0 {
		if err := h.svc.db.WithContext(c.Request.Context()).Create(&req).Error; err != nil {
			response.Fail(c, response.CodeBadRequest, err.Error())
			return
		}
	} else {
		if err := h.svc.db.WithContext(c.Request.Context()).Model(&AdminRole{}).Where("id = ?", req.ID).Updates(map[string]interface{}{
			"name":        req.Name,
			"key":         req.Key,
			"data_scope":  req.DataScope,
			"custom_dept": req.CustomDept,
			"pid":         req.Pid,
			"remark":      req.Remark,
			"sort":        req.Sort,
			"status":      req.Status,
		}).Error; err != nil {
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
	}
	response.OK(c, gin.H{"id": req.ID})
}

func (h *Handler) RoleDelete(c *gin.Context) {
	var req idReq
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	role, err := h.svc.FindRoleByID(c.Request.Context(), req.ID)
	if err != nil {
		response.Fail(c, response.CodeNotFound, "角色不存在")
		return
	}
	if role.Key == h.svc.enforcer.SuperRoleKey() {
		response.Fail(c, response.CodeBadRequest, "超级管理员角色不允许删除")
		return
	}
	if err := h.svc.db.WithContext(c.Request.Context()).Delete(&AdminRole{}, req.ID).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	_ = h.svc.db.WithContext(c.Request.Context()).Where("role_id = ?", req.ID).Delete(&AdminRoleMenu{}).Error
	_ = h.svc.enforcer.ReplaceRolePolicies(role.Key, nil)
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
	ID      int64   `json:"id" binding:"required"`
	MenuIDs []int64 `json:"menuIds"`
}

func (h *Handler) RoleUpdatePermissions(c *gin.Context) {
	var req rolePermissionsReq
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if err := h.svc.UpdateRolePermissions(c.Request.Context(), req.ID, req.MenuIDs); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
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
	response.OK(c, gin.H{"list": buildMenuTree(menus, 0)})
}

func (h *Handler) MenuEdit(c *gin.Context) {
	var req AdminMenu
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if req.Title == "" {
		response.Fail(c, response.CodeBadRequest, "菜单标题不能为空")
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
		_ = h.svc.SyncAllRolesCasbin(c.Request.Context())
	}
	response.OK(c, gin.H{"id": req.ID})
}

func (h *Handler) MenuDelete(c *gin.Context) {
	var req idReq
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if err := h.svc.db.WithContext(c.Request.Context()).Delete(&AdminMenu{}, req.ID).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	_ = h.svc.db.WithContext(c.Request.Context()).Where("menu_id = ?", req.ID).Delete(&AdminRoleMenu{}).Error
	_ = h.svc.SyncAllRolesCasbin(c.Request.Context())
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
	var req AdminDept
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if req.Name == "" {
		response.Fail(c, response.CodeBadRequest, "部门名称不能为空")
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

func (h *Handler) DeptDelete(c *gin.Context) {
	var req idReq
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if err := h.svc.db.WithContext(c.Request.Context()).Delete(&AdminDept{}, req.ID).Error; err != nil {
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
