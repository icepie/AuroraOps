package auth

import (
	"context"
	"errors"
	"time"

	"auroraops/internal/middleware"
	"auroraops/internal/module/system"
	jwtpkg "auroraops/internal/pkg/jwt"
	"auroraops/internal/pkg/password"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

type Handler struct {
	sysSvc   *system.Service
	jwtMgr   *jwtpkg.Manager
	sessions *SessionStore
}

func NewHandler(sysSvc *system.Service, jwtMgr *jwtpkg.Manager, sessions ...*SessionStore) *Handler {
	handler := &Handler{sysSvc: sysSvc, jwtMgr: jwtMgr}
	if len(sessions) > 0 {
		handler.sessions = sessions[0]
	}
	return handler
}

func (h *Handler) SiteConfig(c *gin.Context) {
	response.OK(c, gin.H{
		"version": "2.0.0-alpha",
		"wsAddr":  "",
		"domain":  "",
		"mode":    "v2",
	})
}

func (h *Handler) LoginConfig(c *gin.Context) {
	response.OK(c, gin.H{
		"loginRegisterSwitch": 2,
		"loginCaptchaSwitch":  2,
		"loginProtocol":       "",
		"loginPolicy":         "",
	})
}

type accountLoginReq struct {
	Username string `json:"username" binding:"required"`
	Password string `json:"password" binding:"required"`
	Remember *bool  `json:"remember,omitempty"`
}

func (h *Handler) AccountLogin(c *gin.Context) {
	var req accountLoginReq
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "请输入账号和密码")
		return
	}

	member, err := h.sysSvc.FindMemberByUsername(c.Request.Context(), req.Username)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			response.Fail(c, response.CodeBadRequest, password.ErrInvalidPassword.Error())
			return
		}
		response.Fail(c, response.CodeInternal, "查询用户失败")
		return
	}
	if member.Status != system.StatusEnabled {
		response.Fail(c, response.CodeForbidden, "账号已被禁用")
		return
	}
	if err := password.Verify(req.Password, member.Salt, member.PasswordHash); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}

	role, err := h.sysSvc.FindRoleByID(c.Request.Context(), member.RoleID)
	if err != nil {
		response.Fail(c, response.CodeForbidden, "账号未分配有效角色")
		return
	}
	if role.Status != system.StatusEnabled {
		response.Fail(c, response.CodeForbidden, "所属角色已被禁用")
		return
	}

	claims := jwtpkg.Claims{
		UserID:   member.ID,
		Username: member.Username,
		RealName: member.RealName,
		RoleID:   role.ID,
		RoleKey:  role.Key,
		DeptID:   member.DeptID,
		App:      "admin",
	}
	if h.sessions != nil {
		claims.ID, err = newSessionID()
		if err != nil {
			response.Fail(c, response.CodeInternal, "签发登录令牌失败")
			return
		}
	}
	var (
		token     string
		expiresAt time.Time
	)
	if req.Remember != nil && !*req.Remember {
		token, expiresAt, err = h.jwtMgr.SignWithTTL(claims, 12*time.Hour)
	} else {
		token, expiresAt, err = h.jwtMgr.Sign(claims)
	}
	if err != nil {
		response.Fail(c, response.CodeInternal, "签发登录令牌失败")
		return
	}

	if h.sessions != nil {
		if err := h.sessions.create(c.Request.Context(), claims, expiresAt, member.PasswordHash, member.Salt); err != nil {
			if errors.Is(err, errPasswordProofStale) {
				response.Fail(c, response.CodeBadRequest, password.ErrInvalidPassword.Error())
				return
			}
			response.Fail(c, response.CodeInternal, "保存登录会话失败")
			return
		}
	}

	response.OK(c, gin.H{
		"id":         member.ID,
		"username":   member.Username,
		"token":      token,
		"expires":    expiresAt.Unix(),
		"serverTime": time.Now().Unix(),
	})
}

func (h *Handler) Logout(c *gin.Context) {
	if h.sessions != nil {
		claims, ok := middleware.CurrentClaims(c)
		if !ok {
			response.Fail(c, response.CodeUnauthorized, "请先登录")
			return
		}
		if validSessionID(claims.ID) {
			if err := h.sessions.revoke(c.Request.Context(), claims.ID, claims.UserID, true); err != nil && !errors.Is(err, errSessionMissing) {
				response.Fail(c, response.CodeInternal, "结束登录会话失败")
				return
			}
		}
	}
	response.OK(c, nil)
}

// ResolvePrincipal validates the token's role assignment against current data.
// Changed role assignments require a fresh sign-in, never implicit elevation.
func (h *Handler) ResolvePrincipal(ctx context.Context, claims *jwtpkg.Claims) (bool, error) {
	return h.resolvePrincipal(ctx, claims, true)
}

// CheckPrincipal verifies an already-open authenticated connection without treating
// periodic server-side rechecks as actual user activity.
func (h *Handler) CheckPrincipal(ctx context.Context, claims *jwtpkg.Claims) (bool, error) {
	return h.resolvePrincipal(ctx, claims, false)
}

func (h *Handler) resolvePrincipal(ctx context.Context, claims *jwtpkg.Claims, touch bool) (bool, error) {
	if h.sessions != nil {
		valid, err := h.sessions.validate(ctx, claims, touch)
		if !valid || err != nil {
			return valid, err
		}
	}
	member, err := h.sysSvc.FindMemberByID(ctx, claims.UserID)
	if err != nil {
		return false, withoutNotFound(err)
	}
	if member.Status != system.StatusEnabled || member.RoleID != claims.RoleID {
		return false, nil
	}
	role, err := h.sysSvc.FindRoleByID(ctx, member.RoleID)
	if err != nil {
		return false, withoutNotFound(err)
	}
	if role.Status != system.StatusEnabled || role.Key != claims.RoleKey {
		return false, nil
	}
	claims.DeptID = member.DeptID
	return true, nil
}

func withoutNotFound(err error) error {
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil
	}
	return err
}

func (h *Handler) MemberInfo(c *gin.Context) {
	claims, ok := middleware.CurrentClaims(c)
	if !ok {
		response.Fail(c, response.CodeUnauthorized, "请先登录")
		return
	}
	member, err := h.sysSvc.FindMemberByID(c.Request.Context(), claims.UserID)
	if err != nil {
		response.Fail(c, response.CodeUnauthorized, "用户不存在")
		return
	}
	perms, err := h.sysSvc.RolePermissions(c.Request.Context(), claims.RoleID, claims.RoleKey)
	if err != nil {
		response.Fail(c, response.CodeInternal, "加载权限失败")
		return
	}

	response.OK(c, gin.H{
		"id":          member.ID,
		"deptId":      member.DeptID,
		"roleId":      member.RoleID,
		"roleKey":     claims.RoleKey,
		"isSuper":     h.sysSvc.IsSuperRole(claims.RoleKey),
		"username":    member.Username,
		"realName":    member.RealName,
		"avatar":      member.Avatar,
		"email":       member.Email,
		"mobile":      member.Mobile,
		"permissions": perms,
	})
}

func (h *Handler) DynamicRoutes(c *gin.Context) {
	claims, ok := middleware.CurrentClaims(c)
	if !ok {
		response.Fail(c, response.CodeUnauthorized, "请先登录")
		return
	}
	routes, err := h.sysSvc.DynamicRoutes(c.Request.Context(), claims.RoleID, claims.RoleKey)
	if err != nil {
		response.Fail(c, response.CodeInternal, "加载动态路由失败")
		return
	}
	response.OK(c, gin.H{"list": routes})
}
