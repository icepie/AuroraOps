package router

import (
	"net/http"
	"os"
	pathpkg "path"
	"path/filepath"

	"auroraops/internal/config"
	"auroraops/internal/middleware"
	"auroraops/internal/module/auth"
	"auroraops/internal/module/branding"
	"auroraops/internal/module/ops"
	"auroraops/internal/module/system"
	"auroraops/internal/module/tunnel"
	jwtpkg "auroraops/internal/pkg/jwt"
	"auroraops/internal/pkg/rbac"
	"github.com/gin-gonic/gin"
)

type Dependencies struct {
	Config    *config.Config
	JWT       *jwtpkg.Manager
	Enforcer  *rbac.Enforcer
	AuthH     *auth.Handler
	BrandingH *branding.Handler
	SysH      *system.Handler
	OpsH      *ops.Handler
	Tunnel    *tunnel.Manager
}

func New(deps Dependencies) *gin.Engine {
	if deps.Config.Server.Mode != "" {
		gin.SetMode(deps.Config.Server.Mode)
	}
	r := gin.New()
	r.Use(gin.Recovery(), middleware.CORS())

	r.GET("/healthz", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"status": "ok", "service": "auroraops"})
	})

	// Serve the built admin SPA when staticAdminDir exists (e.g. Docker image)
	if dir := deps.Config.Server.StaticAdminDir; dir != "" {
		if info, err := os.Stat(dir); err == nil && info.IsDir() {
			r.Static("/assets", filepath.Join(dir, "assets"))
			r.StaticFile("/favicon.ico", filepath.Join(dir, "favicon.ico"))
			r.StaticFile("/app.config.js", filepath.Join(dir, "app.config.js"))
			// The packaged web build uses the admin prefix for its static assets.
			// Keep legacy root aliases and reserve only the exact static paths.
			if assets := pathpkg.Join(deps.Config.Server.AdminPrefix, "assets"); assets != "/assets" {
				r.Static(assets, filepath.Join(dir, "assets"))
				r.StaticFile(pathpkg.Join(deps.Config.Server.AdminPrefix, "favicon.ico"), filepath.Join(dir, "favicon.ico"))
				r.StaticFile(pathpkg.Join(deps.Config.Server.AdminPrefix, "app.config.js"), filepath.Join(dir, "app.config.js"))
			}
			r.GET("/", func(c *gin.Context) {
				c.File(filepath.Join(dir, "index.html"))
			})
		}
	}

	admin := r.Group(deps.Config.Server.AdminPrefix)
	{
		// Public site/auth endpoints
		admin.GET("/site/config", deps.AuthH.SiteConfig)
		admin.GET("/site/loginConfig", deps.AuthH.LoginConfig)
		admin.POST("/site/accountLogin", deps.AuthH.AccountLogin)
		admin.POST("/site/logout", deps.AuthH.Logout)
		if deps.BrandingH != nil {
			admin.GET("/site/branding", deps.BrandingH.Site)
			admin.GET("/site/branding/logo", deps.BrandingH.Logo)
			admin.GET("/site/branding/icon", deps.BrandingH.Icon)
		}

		// WebSocket terminal & desktop endpoints (authenticated via JWT header or ?authorization=/?token=)
		if deps.Tunnel != nil {
			wsGroup := admin.Group("")
			wsGroup.Use(middleware.Auth(deps.JWT), middleware.CurrentPrincipal(deps.AuthH.ResolvePrincipal))
			wsGroup.GET("/opsDevice/terminal/ws", deps.Tunnel.HandleWS(tunnel.SessionTerminal))
			wsGroup.GET("/opsDevice/desktop/ws", deps.Tunnel.HandleWS(tunnel.SessionDesktop))
		}

		// Protected admin endpoints (JWT + Casbin RBAC)
		protected := admin.Group("")
		protected.Use(
			middleware.Auth(deps.JWT),
			middleware.CurrentPrincipal(deps.AuthH.ResolvePrincipal),
			middleware.RBAC(deps.Enforcer, deps.Config.Server.AdminPrefix, "/member/info", "/role/dynamic"),
		)
		{
			superOnly := protected.Group("")
			superRoleKey := ""
			if deps.Enforcer != nil {
				superRoleKey = deps.Enforcer.SuperRoleKey()
			}
			superOnly.Use(middleware.RequireSuperRole(superRoleKey))
			if deps.BrandingH != nil {
				superOnly.POST("/settings/branding", deps.BrandingH.Update)
			}
			protected.GET("/member/info", deps.AuthH.MemberInfo)
			protected.GET("/role/dynamic", deps.AuthH.DynamicRoutes)

			// Member management
			protected.GET("/member/list", deps.SysH.MemberList)
			superOnly.POST("/member/edit", deps.SysH.MemberEdit)
			superOnly.POST("/member/delete", deps.SysH.MemberDelete)

			// Role & permission management
			protected.GET("/role/list", deps.SysH.RoleList)
			superOnly.POST("/role/edit", deps.SysH.RoleEdit)
			superOnly.POST("/role/delete", deps.SysH.RoleDelete)
			protected.GET("/role/getPermissions", deps.SysH.RoleGetPermissions)
			superOnly.POST("/role/updatePermissions", deps.SysH.RoleUpdatePermissions)

			// Menu management
			protected.GET("/menu/list", deps.SysH.MenuList)
			superOnly.POST("/menu/edit", deps.SysH.MenuEdit)
			superOnly.POST("/menu/delete", deps.SysH.MenuDelete)

			// Dept management
			protected.GET("/dept/list", deps.SysH.DeptList)
			protected.GET("/dept/option", deps.SysH.DeptOption)
			protected.POST("/dept/edit", deps.SysH.DeptEdit)
			protected.POST("/dept/delete", deps.SysH.DeptDelete)

			// Post management
			protected.GET("/post/list", deps.SysH.PostList)
			protected.POST("/post/edit", deps.SysH.PostEdit)
			protected.POST("/post/delete", deps.SysH.PostDelete)

			// Core AuroraOps Device, Group, Asset & Hardware modules
			if deps.OpsH != nil {
				protected.GET("/opsDevice/list", deps.OpsH.DeviceList)
				protected.GET("/opsDevice/view", deps.OpsH.DeviceView)
				protected.POST("/opsDevice/edit", deps.OpsH.DeviceEdit)
				protected.POST("/opsDevice/delete", deps.OpsH.DeviceDelete)
				protected.GET("/opsDevice/maxSort", deps.OpsH.DeviceMaxSort)
				protected.POST("/opsDevice/status", deps.OpsH.DeviceStatus)
				protected.GET("/opsDevice/option", deps.OpsH.DeviceOption)
				protected.POST("/opsDevice/wake", deps.OpsH.DeviceWake)
				protected.POST("/opsDevice/terminal/create", deps.OpsH.TerminalCreate)
				protected.POST("/opsDevice/desktop/create", deps.OpsH.DesktopCreate)

				protected.GET("/opsDeviceGroup/list", deps.OpsH.GroupList)
				protected.GET("/opsDeviceGroup/view", deps.OpsH.GroupView)
				protected.POST("/opsDeviceGroup/edit", deps.OpsH.GroupEdit)
				protected.POST("/opsDeviceGroup/delete", deps.OpsH.GroupDelete)
				protected.GET("/opsDeviceGroup/maxSort", deps.OpsH.GroupMaxSort)
				protected.POST("/opsDeviceGroup/status", deps.OpsH.GroupStatus)
				protected.GET("/opsDeviceGroup/option", deps.OpsH.GroupOption)

				protected.GET("/opsAsset/list", deps.OpsH.AssetList)
				protected.GET("/opsAsset/view", deps.OpsH.AssetView)
				protected.POST("/opsAsset/edit", deps.OpsH.AssetEdit)
				protected.POST("/opsAsset/delete", deps.OpsH.AssetDelete)
				protected.GET("/opsAsset/maxSort", deps.OpsH.AssetMaxSort)
				protected.POST("/opsAsset/status", deps.OpsH.AssetStatus)

				protected.GET("/opsHardware/overview", deps.OpsH.HardwareOverview)
			}
		}
	}

	return r
}
