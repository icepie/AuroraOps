package middleware

import (
	"context"
	"strings"

	jwtpkg "auroraops/internal/pkg/jwt"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

const contextClaimsKey = "auroraops.claims"

// Auth validates Bearer JWT tokens (header Authorization or query ?authorization= for WS)
// and injects *jwtpkg.Claims into Gin context.
func Auth(jwtMgr *jwtpkg.Manager) gin.HandlerFunc {
	return func(c *gin.Context) {
		raw := extractToken(c)
		if raw == "" {
			response.Abort(c, response.CodeUnauthorized, "请先登录")
			return
		}
		claims, err := jwtMgr.Parse(raw)
		if err != nil {
			response.Abort(c, response.CodeUnauthorized, err.Error())
			return
		}
		c.Set(contextClaimsKey, claims)
		c.Next()
	}
}

func extractToken(c *gin.Context) string {
	header := strings.TrimSpace(c.GetHeader("Authorization"))
	if header != "" {
		if strings.HasPrefix(strings.ToLower(header), "bearer ") {
			return strings.TrimSpace(header[7:])
		}
		return header
	}
	if q := strings.TrimSpace(c.Query("authorization")); q != "" {
		return q
	}
	if q := strings.TrimSpace(c.Query("token")); q != "" {
		return q
	}
	return ""
}

// SetClaims stores authenticated user claims in Gin context (used by WS handlers after first-frame auth).
func SetClaims(c *gin.Context, claims *jwtpkg.Claims) {
	if c != nil && claims != nil {
		c.Set(contextClaimsKey, claims)
	}
}

// CurrentClaims retrieves authenticated user claims from Gin context.
func CurrentClaims(c *gin.Context) (*jwtpkg.Claims, bool) {
	v, ok := c.Get(contextClaimsKey)
	if !ok {
		return nil, false
	}
	claims, ok := v.(*jwtpkg.Claims)
	return claims, ok
}

// CurrentPrincipal revalidates identity against the current stored account and active
// role before authorizing administrative requests, including authenticated aliases.
func CurrentPrincipal(resolve func(context.Context, *jwtpkg.Claims) (bool, error)) gin.HandlerFunc {
	return func(c *gin.Context) {
		claims, ok := CurrentClaims(c)
		if !ok {
			response.Abort(c, response.CodeUnauthorized, "请先登录")
			return
		}
		valid, err := resolve(c.Request.Context(), claims)
		if err != nil {
			response.Abort(c, response.CodeInternal, "加载当前账号失败")
			return
		}
		if !valid {
			response.Abort(c, response.CodeUnauthorized, "登录状态已失效，请重新登录")
			return
		}
		c.Next()
	}
}

func RequireSuperRole(roleKey string) gin.HandlerFunc {
	return func(c *gin.Context) {
		claims, ok := CurrentClaims(c)
		if !ok || roleKey == "" || claims.RoleKey != roleKey {
			response.Abort(c, response.CodeForbidden, "仅超级管理员可操作")
			return
		}
		c.Next()
	}
}
