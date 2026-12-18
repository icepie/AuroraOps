package middleware

import (
	"strings"

	"auroraops/internal/pkg/rbac"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

// RBAC enforces Casbin API permissions against the authenticated user's RoleKey.
// Paths in whitelist (relative to adminPrefix, e.g. "/member/info", "/role/dynamic")
// are always allowed for any authenticated user.
func RBAC(enforcer *rbac.Enforcer, adminPrefix string, whitelist ...string) gin.HandlerFunc {
	allowed := make(map[string]struct{}, len(whitelist))
	for _, p := range whitelist {
		allowed[normalizePath(p)] = struct{}{}
	}
	prefix := strings.TrimSuffix(adminPrefix, "/")

	return func(c *gin.Context) {
		claims, ok := CurrentClaims(c)
		if !ok {
			response.Abort(c, response.CodeUnauthorized, "请先登录")
			return
		}

		reqPath := normalizePath(strings.TrimPrefix(c.Request.URL.Path, prefix))
		if _, isWhitelisted := allowed[reqPath]; isWhitelisted {
			c.Next()
			return
		}

		pass, err := enforcer.Enforce(claims.RoleKey, reqPath, c.Request.Method)
		if err != nil {
			response.Abort(c, response.CodeInternal, "权限校验失败")
			return
		}
		if !pass {
			response.Abort(c, response.CodeForbidden, "没有访问权限")
			return
		}
		c.Next()
	}
}

func normalizePath(p string) string {
	p = strings.TrimSpace(p)
	if p == "" {
		return "/"
	}
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	if len(p) > 1 {
		p = strings.TrimSuffix(p, "/")
	}
	return p
}
