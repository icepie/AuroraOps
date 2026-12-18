package middleware

import (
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

// CurrentClaims retrieves authenticated user claims from Gin context.
func CurrentClaims(c *gin.Context) (*jwtpkg.Claims, bool) {
	v, ok := c.Get(contextClaimsKey)
	if !ok {
		return nil, false
	}
	claims, ok := v.(*jwtpkg.Claims)
	return claims, ok
}
