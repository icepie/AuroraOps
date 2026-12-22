package auth

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"auroraops/internal/middleware"
	"auroraops/internal/module/system"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

func bindSelfService(c *gin.Context, dst any) bool {
	lim := http.MaxBytesReader(c.Writer, c.Request.Body, 8<<10)
	dec := json.NewDecoder(lim)
	dec.DisallowUnknownFields()
	return dec.Decode(dst) == nil && dec.Decode(new(any)) == io.EOF
}

func selfServiceError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, system.ErrProfileInactive):
		response.Fail(c, response.CodeUnauthorized, err.Error())
	case errors.Is(err, system.ErrProfileFields), errors.Is(err, system.ErrProfileName),
		errors.Is(err, system.ErrProfileEmail), errors.Is(err, system.ErrProfileMobile),
		errors.Is(err, system.ErrOldPassword), errors.Is(err, system.ErrSamePassword), errors.Is(err, system.ErrWeakPassword):
		response.Fail(c, response.CodeBadRequest, err.Error())
	default:
		response.Fail(c, response.CodeInternal, "未能更新账号，请稍后重试")
	}
}

func (h *Handler) UpdateOwnProfile(c *gin.Context) {
	claims, ok := middleware.CurrentClaims(c)
	if !ok {
		response.Fail(c, response.CodeUnauthorized, "请先登录")
		return
	}
	var fields system.ProfileFields
	if !bindSelfService(c, &fields) {
		response.Fail(c, response.CodeBadRequest, "个人资料格式错误")
		return
	}
	values, err := h.sysSvc.UpdateMyProfile(c.Request.Context(), claims.UserID, fields)
	if err != nil {
		selfServiceError(c, err)
		return
	}
	response.OK(c, values)
}

func (h *Handler) ChangeOwnPassword(c *gin.Context) {
	claims, ok := middleware.CurrentClaims(c)
	if !ok {
		response.Fail(c, response.CodeUnauthorized, "请先登录")
		return
	}
	if h.sessions == nil {
		response.Fail(c, response.CodeInternal, "当前未启用会话管理，不能在此处修改密码")
		return
	}
	var req struct {
		OldPassword string `json:"oldPassword"`
		NewPassword string `json:"newPassword"`
	}
	if !bindSelfService(c, &req) {
		response.Fail(c, response.CodeBadRequest, "密码资料格式错误")
		return
	}
	if err := h.sysSvc.ChangeMyPassword(c.Request.Context(), claims.UserID, req.OldPassword, req.NewPassword, h.sessions.RevokeAllForPasswordChange); err != nil {
		selfServiceError(c, err)
		return
	}
	response.OK(c, gin.H{"reauthenticate": true})
}

func (h *Handler) VerifyOwnPassword(c *gin.Context) {
	claims, ok := middleware.CurrentClaims(c)
	if !ok {
		response.Fail(c, response.CodeUnauthorized, "请先登录")
		return
	}
	var req struct {
		Password string `json:"password"`
	}
	if !bindSelfService(c, &req) {
		response.Fail(c, response.CodeBadRequest, "密码格式错误")
		return
	}
	if err := h.sysSvc.VerifyMyPassword(c.Request.Context(), claims.UserID, req.Password); err != nil {
		selfServiceError(c, err)
		return
	}
	response.OK(c, gin.H{"verified": true})
}
