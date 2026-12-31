package router

import (
	"context"
	"net/http"
	"os"
	pathpkg "path"
	"path/filepath"
	"regexp"
	"strings"

	"auroraops/internal/config"
	"auroraops/internal/middleware"
	agentmod "auroraops/internal/module/agent"
	"auroraops/internal/module/appearance"
	"auroraops/internal/module/auditlog"
	"auroraops/internal/module/auth"
	"auroraops/internal/module/branding"
	"auroraops/internal/module/chat"
	"auroraops/internal/module/discovery"
	"auroraops/internal/module/enrollment"
	"auroraops/internal/module/entry"
	"auroraops/internal/module/inventory"
	"auroraops/internal/module/monitor"
	"auroraops/internal/module/ops"
	"auroraops/internal/module/releases"
	"auroraops/internal/module/serverfiles"
	"auroraops/internal/module/software"
	"auroraops/internal/module/system"
	"auroraops/internal/module/tunnel"
	"auroraops/internal/pkg/agentproto"
	jwtpkg "auroraops/internal/pkg/jwt"
	"auroraops/internal/pkg/offlineupdate"
	"auroraops/internal/pkg/rbac"
	"auroraops/internal/pkg/statuswire"
	"github.com/gin-gonic/gin"
)

type Dependencies struct {
	OfflineUpdateH *offlineupdate.HTTPHandler
	Config         *config.Config
	JWT            *jwtpkg.Manager
	Enforcer       *rbac.Enforcer
	AuthH          *auth.Handler
	BrandingH      *branding.Handler
	AppearanceH    *appearance.Handler
	EntryH         *entry.Handler
	ReleasesH      *releases.Handler
	MonitorH       *monitor.Handler
	AuditLogH      *auditlog.Handler
	AuditLogger    *auditlog.Logger
	SysH           *system.Handler
	OpsH           *ops.Handler
	SoftwareH      *software.Handler
	ServerFilesH   *serverfiles.Handler
	DiscoveryH     *discovery.Handler
	EnrollH        *enrollment.Handler
	InventoryH     *inventory.Handler
	ChatH          *chat.Handler
	AgentH         *agentmod.Handler
	Tunnel         *tunnel.Manager
}

func New(deps Dependencies) *gin.Engine {
	if deps.Config.Server.Mode != "" {
		gin.SetMode(deps.Config.Server.Mode)
	}
	if deps.OpsH != nil && deps.Enforcer != nil {
		deps.OpsH.WithSuperRoleKey(deps.Enforcer.SuperRoleKey())
	}

	r := gin.New()
	r.Use(gin.Recovery(), middleware.CORS())

	r.GET("/healthz", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"status": "ok", "service": "auroraops"})
	})

	// Client-facing enrollment, profile sync & diagnostics endpoints.
	// Strictly gated by one-time enrollment tokens or bound device credentials.
	if deps.EnrollH != nil {
		clientAPI := r.Group("/api/v1/client")
		clientAPI.GET("/server-info", deps.EnrollH.ClientServerInfo)
		clientAPI.POST("/enrollment/schema", deps.EnrollH.ClientEnrollmentSchema)
		clientAPI.POST("/enrollment/images", deps.EnrollH.ClientStageImage)
		clientAPI.POST("/enrollment/register", deps.EnrollH.ClientRegister)
		clientAPI.GET("/profile", deps.EnrollH.ClientGetProfile)
		clientAPI.PUT("/profile", deps.EnrollH.ClientUpdateProfile)
		clientAPI.POST("/unregister", deps.EnrollH.ClientUnregister)
		clientAPI.POST("/diagnostics/logs", deps.EnrollH.ClientIngestDiagnostics)
		if deps.InventoryH != nil {
			clientAPI.POST("/inventory/snapshots", deps.InventoryH.ClientIngestSnapshot)
			clientAPI.GET("/peripheral-policy", deps.InventoryH.ClientGetPeripheralPolicy)
			clientAPI.POST("/peripheral-events", deps.InventoryH.ClientReportPeripheralEvent)
		}
		if deps.Tunnel != nil && deps.EnrollH.Service() != nil {
			enrollSvc := deps.EnrollH.Service()
			var heartbeatHook tunnel.DeviceHeartbeatHook
			if deps.OpsH != nil {
				heartbeatHook = func(ctx context.Context, deviceID uint64, prof *agentproto.HostProfile) {
					deps.OpsH.RecordAgentHeartbeat(ctx, deviceID, prof)
				}
			}
			authDevice := func(ctx context.Context, deviceUUID, credential string) (uint64, error) {
				binding, err := enrollSvc.AuthenticateDevice(ctx, deviceUUID, credential)
				if err != nil || binding == nil {
					return 0, err
				}
				return binding.DeviceID, nil
			}
			clientAPI.GET("/channel/ws", deps.Tunnel.HandleDeviceChannelWS(authDevice, heartbeatHook))
			clientAPI.GET("/gpu-desktop-tunnel", deps.Tunnel.HandleGPUDesktopTunnelWS(authDevice))
			clientAPI.GET("/airhand-tunnel", deps.Tunnel.HandleAirhandAgentWS(authDevice))
			clientAPI.GET("/airhand-quic-info", func(c *gin.Context) {
				st := deps.Tunnel.AirhandQUICStatus()
				c.JSON(http.StatusOK, gin.H{
					"code":    0,
					"message": "ok",
					"data":    st,
				})
			})
			if deps.ChatH != nil {
				clientAPI.POST("/chat/upload", deps.ChatH.ClientUpload(authDevice))
				clientAPI.GET("/chat/attachment/:id", deps.ChatH.ClientDownloadAttachment(authDevice))
			}
		}
	}

	// Serve the built admin SPA when staticAdminDir exists (e.g. Docker image)
	if dir := deps.Config.Server.StaticAdminDir; dir != "" {
		if info, err := os.Stat(dir); err == nil && info.IsDir() {
			serveAdminAssets(r, "/assets", filepath.Join(dir, "assets"))
			r.StaticFile("/third-party/get-bb-LICENSE.txt", filepath.Join(dir, "third-party", "get-bb-LICENSE.txt"))
			r.StaticFile("/third-party/airhand-LICENSE.txt", filepath.Join(dir, "third-party", "airhand-LICENSE.txt"))
			r.StaticFile("/favicon.ico", filepath.Join(dir, "favicon.ico"))
			r.StaticFile("/app.config.js", filepath.Join(dir, "app.config.js"))
			// The packaged web build uses the admin prefix for its static assets.
			// Keep legacy root aliases and reserve only the exact static paths.
			if assets := pathpkg.Join(deps.Config.Server.AdminPrefix, "assets"); assets != "/assets" {
				serveAdminAssets(r, assets, filepath.Join(dir, "assets"))
				r.StaticFile(pathpkg.Join(deps.Config.Server.AdminPrefix, "favicon.ico"), filepath.Join(dir, "favicon.ico"))
				r.StaticFile(pathpkg.Join(deps.Config.Server.AdminPrefix, "app.config.js"), filepath.Join(dir, "app.config.js"))
			}
			serveSPA := func(c *gin.Context) {
				c.Header("Cache-Control", "no-store")
				c.File(filepath.Join(dir, "index.html"))
			}
			r.GET("/", serveSPA)
			r.HEAD("/", serveSPA)
			r.NoRoute(func(c *gin.Context) {
				if c.Request.Method != http.MethodGet && c.Request.Method != http.MethodHead {
					c.Status(http.StatusNotFound)
					return
				}
				requested := c.Request.URL.Path
				canonical := strings.TrimSuffix(requested, "/")
				allowed := (deps.EntryH != nil && deps.EntryH.Allow(c, canonical)) ||
					(deps.EntryH == nil && canonical == entry.DefaultPath)
				if !allowed {
					c.Status(http.StatusNotFound)
					return
				}
				if requested != canonical {
					c.Header("Cache-Control", "no-store")
					c.Redirect(http.StatusTemporaryRedirect, canonical)
					return
				}
				serveSPA(c)
			})
		}
	}

	admin := r.Group(deps.Config.Server.AdminPrefix)
	{
		// Public site/auth endpoints
		admin.GET("/site/config", deps.AuthH.SiteConfig)
		admin.GET("/site/loginConfig", deps.AuthH.LoginConfig)
		if deps.AppearanceH != nil {
			admin.GET("/site/appearance", deps.AppearanceH.Public)
		}
		admin.POST("/site/accountLogin", deps.AuthH.AccountLogin)
		admin.POST("/site/logout", middleware.Auth(deps.JWT), deps.AuthH.Logout)
		if deps.EntryH != nil {
			admin.GET("/site/access", deps.EntryH.Public)
		}
		if deps.ReleasesH != nil {
			admin.GET("/site/releases", deps.ReleasesH.PublicList)
			admin.GET("/site/releases/:id/download", deps.ReleasesH.Download)
			admin.HEAD("/site/releases/:id/download", deps.ReleasesH.Download)
		}
		if deps.SoftwareH != nil {
			admin.GET("/opsSoftware/packages/:id/agent-download", deps.SoftwareH.AgentDownload)
			admin.GET("/opsSoftware/artifacts/:artifactId/agent-download", deps.SoftwareH.AgentDownloadArtifact)
		}
		if deps.OpsH != nil {
			admin.GET("/opsDevice/wallpaper/:name", deps.OpsH.AgentWallpaperDownload)
		}
		if deps.BrandingH != nil {
			admin.GET("/site/branding", deps.BrandingH.Site)
			admin.GET("/site/branding/logo", deps.BrandingH.Logo)
			admin.GET("/site/branding/icon", deps.BrandingH.Icon)
		}

		// The monitor socket authenticates in its first frame, not in a URL.
		if deps.MonitorH != nil && deps.JWT != nil && deps.AuthH != nil && deps.Enforcer != nil {
			admin.GET("/monitor/service/ws", deps.MonitorH.WebSocket(deps.JWT.Parse,
				deps.AuthH.CheckPrincipal, func(roleKey string) (bool, error) {
					return deps.Enforcer.Enforce(roleKey, "/monitor/service", http.MethodGet)
				}))
		}

		if deps.OpsH != nil && deps.JWT != nil && deps.AuthH != nil && deps.Enforcer != nil {
			admin.GET("/opsDevice/status/ws", monitor.DeviceStatusSocket(deps.JWT.Parse,
				deps.AuthH.CheckPrincipal, func(roleKey string) (bool, error) {
					return deps.Enforcer.Enforce(roleKey, "/opsDevice/list", http.MethodGet)
				}, func(ctx context.Context, claims *jwtpkg.Claims, ids []uint64) ([]statuswire.Row, error) {
					return deps.OpsH.DeviceStatusSnapshot(ctx, claims, ids, deps.Enforcer.SuperRoleKey())
				}))
		}
		if deps.Tunnel != nil && deps.JWT != nil && deps.AuthH != nil && deps.Enforcer != nil {
			admin.GET("/opsDevice/telemetry/ws", deps.Tunnel.TelemetryWSHandler(
				deps.JWT.Parse,
				deps.AuthH.CheckPrincipal,
				func(roleKey string) (bool, error) {
					return deps.Enforcer.Enforce(roleKey, "/opsDevice/view", http.MethodGet)
				},
			))
		}

		// WebSocket terminal & desktop endpoints (first-frame auth for browsers, with header/query fallback for tests)
		if deps.Tunnel != nil && deps.JWT != nil && deps.AuthH != nil {
			admin.GET("/opsDevice/terminal/ws", deps.Tunnel.HandleWSFirstFrameOrHeader(tunnel.SessionTerminal, deps.JWT.Parse, deps.AuthH.CheckPrincipal))
			admin.GET("/opsDevice/desktop/ws", deps.Tunnel.HandleWSFirstFrameOrHeader(tunnel.SessionDesktop, deps.JWT.Parse, deps.AuthH.CheckPrincipal))
			admin.GET("/opsDevice/desktop/gpu-ws", deps.Tunnel.HandleGPUDesktopWS(deps.JWT.Parse, deps.AuthH.CheckPrincipal))
			admin.GET("/opsDevice/desktop/airhand-ws", deps.Tunnel.HandleAirhandDesktopWS(deps.JWT.Parse, deps.AuthH.CheckPrincipal, func(ctx context.Context) bool {
				return deps.OpsH != nil && deps.OpsH.LoadDesktopConfig(ctx).AudioEnabled
			}))
		}
		if deps.ChatH != nil && deps.JWT != nil && deps.AuthH != nil {
			admin.GET("/opsChat/ws", deps.ChatH.WSHandler(
				deps.JWT.Parse,
				deps.AuthH.CheckPrincipal,
				func(roleKey string) (bool, error) {
					if deps.Enforcer == nil {
						return true, nil
					}
					return deps.Enforcer.Enforce(roleKey, "/opsChat/conversations", http.MethodGet)
				},
			))
		}

		// Self settings require a fresh, active session but are not role-granted admin operations.
		self := admin.Group("/member")
		self.Use(middleware.Auth(deps.JWT), middleware.CurrentPrincipal(deps.AuthH.ResolvePrincipal))
		if deps.AuditLogger != nil {
			self.Use(deps.AuditLogger.UserAuditMiddleware())
		}
		self.POST("/profile", deps.AuthH.UpdateOwnProfile)
		self.POST("/password", deps.AuthH.ChangeOwnPassword)
		self.POST("/verifyPassword", deps.AuthH.VerifyOwnPassword)

		// Protected admin endpoints (JWT + Casbin RBAC)
		protected := admin.Group("")
		if deps.OfflineUpdateH != nil {
			protected.Use(func(c *gin.Context) {
				if (c.Request.Method == http.MethodPost && c.FullPath() == pathpkg.Join(deps.Config.Server.AdminPrefix, "/settings/offline-update/quarantine")) ||
					(c.Request.Method == http.MethodGet && c.FullPath() == pathpkg.Join(deps.Config.Server.AdminPrefix, "/settings/offline-update/status")) {
					deps.OfflineUpdateH.Guard(c)
					return
				}
				c.Next()
			})
		}
		protected.Use(
			middleware.Auth(deps.JWT),
			middleware.CurrentPrincipal(deps.AuthH.ResolvePrincipal),
			middleware.RBAC(deps.Enforcer, deps.Config.Server.AdminPrefix, "/member/info", "/role/dynamic"),
		)
		if deps.AuditLogger != nil {
			protected.Use(deps.AuditLogger.UserAuditMiddleware())
		}
		{
			superOnly := protected.Group("")
			superRoleKey := ""
			if deps.Enforcer != nil {
				superRoleKey = deps.Enforcer.SuperRoleKey()
			}
			superOnly.Use(middleware.RequireSuperRole(superRoleKey))
			if deps.AppearanceH != nil {
				superOnly.POST("/settings/appearance", deps.AppearanceH.Update)
			}
			if deps.BrandingH != nil {
				superOnly.POST("/settings/branding", deps.BrandingH.Update)
			}
			if deps.EntryH != nil {
				superOnly.GET("/settings/access", deps.EntryH.Admin)
				superOnly.POST("/settings/access", deps.EntryH.Update)
			}
			if deps.OfflineUpdateH != nil && deps.JWT != nil && deps.Enforcer != nil {
				superOnly.POST("/settings/offline-update/quarantine", deps.OfflineUpdateH.Upload)
				superOnly.GET("/settings/offline-update/status", deps.OfflineUpdateH.Status)
			}
			if deps.ReleasesH != nil {
				superOnly.GET("/settings/releases", deps.ReleasesH.AdminList)
				superOnly.POST("/settings/releases", deps.ReleasesH.Create)
				superOnly.POST("/settings/releases/:id/edit", deps.ReleasesH.UpdateDraft)
				superOnly.POST("/settings/releases/:id/publish", deps.ReleasesH.Publish)
				superOnly.POST("/settings/releases/:id/unpublish", deps.ReleasesH.Unpublish)
				superOnly.POST("/settings/releases/:id/delete", deps.ReleasesH.Delete)
				superOnly.POST("/settings/releases/:id/push", deps.ReleasesH.Push)
			}
			if deps.MonitorH != nil {
				protected.GET("/monitor/service", deps.MonitorH.Service)
				protected.GET("/monitor/online", deps.AuthH.OnlineSessions)
				if deps.AuditLogH != nil {
					protected.GET("/monitor/logs", deps.AuditLogH.List)
					superOnly.POST("/monitor/logs/cleanup", deps.AuditLogH.Cleanup)
				}
				superOnly.POST("/monitor/online/revoke", deps.AuthH.RevokeSession)
			}
			protected.GET("/member/info", deps.AuthH.MemberInfo)
			protected.GET("/role/dynamic", deps.AuthH.DynamicRoutes)

			// Member management
			protected.GET("/member/list", deps.SysH.MemberList)
			superOnly.POST("/member/edit", deps.SysH.MemberEdit)
			superOnly.POST("/member/delete", deps.SysH.MemberDelete)
			superOnly.POST("/member/status", deps.SysH.MemberStatus)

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
				protected.POST("/opsDevice/edit", func(c *gin.Context) { deps.OpsH.DeviceEdit(c, deps.SysH.CanSetDeviceDepartment) })
				protected.POST("/opsDevice/delete", deps.OpsH.DeviceDelete)
				protected.GET("/opsDevice/maxSort", deps.OpsH.DeviceMaxSort)
				protected.POST("/opsDevice/status", deps.OpsH.DeviceStatus)
				protected.GET("/opsDevice/option", deps.OpsH.DeviceOption)
				protected.POST("/opsDevice/wake", deps.OpsH.DeviceWake)
				protected.POST("/opsDevice/batchPower", deps.OpsH.BatchPower)
				protected.POST("/opsDevice/batchExec", deps.OpsH.BatchExec)
				protected.POST("/opsDevice/batchWallpaper", deps.OpsH.BatchWallpaper)
				protected.GET("/opsDevice/batchWallpaper/:jobId", deps.OpsH.GetWallpaperJob)
				protected.GET("/opsDevice/wallpaperPolicy", deps.OpsH.GetWallpaperPolicy)
				protected.POST("/opsDevice/wallpaperPolicy", deps.OpsH.SaveWallpaperPolicy)
				protected.GET("/opsDevice/wallpaperPresets", deps.OpsH.ListWallpaperPresets)
				protected.POST("/opsDevice/wallpaperPresets/save", deps.OpsH.SaveWallpaperPreset)
				protected.POST("/opsDevice/wallpaperPresets/:id/delete", deps.OpsH.DeleteWallpaperPreset)
				protected.GET("/opsDevice/wallpaperStatus", deps.OpsH.WallpaperStatusList)
				protected.POST("/opsDevice/wallpaperCheck", deps.OpsH.WallpaperCheckNow)
				protected.GET("/ops/tamper/policy", deps.OpsH.GetTamperPolicy)
				protected.PUT("/ops/tamper/policy", deps.OpsH.SaveTamperPolicy)
				protected.POST("/ops/tamper/policy", deps.OpsH.SaveTamperPolicy)
				protected.GET("/ops/devices/:id/tamper/totp", deps.OpsH.GetDeviceTamperTOTP)
				protected.POST("/ops/devices/:id/tamper/unlock", deps.OpsH.UnlockDeviceTamper)
				protected.POST("/ops/devices/:id/tamper/uninstall-prepare", deps.OpsH.UninstallPrepare)
				protected.POST("/ops/devices/:id/tamper/uninstall-confirm", deps.OpsH.UninstallConfirm)
				protected.POST("/opsDevice/:id/cua", deps.OpsH.DeviceCuaExecute)
				protected.GET("/opsSchedule/list", deps.OpsH.ScheduleList)
				protected.POST("/opsSchedule/save", deps.OpsH.ScheduleSave)
				protected.POST("/opsSchedule/:id/toggle", deps.OpsH.ScheduleToggle)
				protected.POST("/opsSchedule/:id/run", deps.OpsH.ScheduleRunNow)
				protected.POST("/opsSchedule/:id/delete", deps.OpsH.ScheduleDelete)
				protected.GET("/opsSchedule/:id/runs", deps.OpsH.ScheduleRuns)
				if deps.DiscoveryH != nil {
					protected.GET("/opsDevice/scan", deps.DiscoveryH.GetScan)
					protected.POST("/opsDevice/scan", deps.DiscoveryH.RunScan)
					protected.POST("/opsDevice/scan/adopt", deps.DiscoveryH.Adopt)
					protected.POST("/opsDevice/network/udp-apply", deps.DiscoveryH.UDPApplyNetwork)
				}
				if deps.Tunnel != nil {
					deps.Tunnel.SetDeviceAccessCheck(deps.OpsH.CanAccessDevice)
					deps.Tunnel.SetDeviceSummaryFilter(deps.OpsH.FilterAccessibleDeviceIDs)
					protected.GET("/opsDevice/telemetry", deps.Tunnel.TelemetrySnapshotHandler)
					protected.GET("/opsDevice/telemetry/summary", deps.Tunnel.TelemetrySummaryHandler)
					protected.GET("/opsDevice/telemetry/processes", deps.Tunnel.TelemetryInspectHandler("processes"))
					protected.GET("/opsDevice/telemetry/processDetail", deps.Tunnel.TelemetryInspectHandler("process_detail"))
					protected.POST("/opsDevice/telemetry/refresh", deps.Tunnel.TelemetryInspectHandler("profile"))

					protected.GET("/opsDevice/files/home", deps.Tunnel.FileHomeHandler)
					protected.GET("/opsDevice/files/list", deps.Tunnel.FileListHandler)
					protected.GET("/opsDevice/files/read", deps.Tunnel.FileReadHandler)
					protected.POST("/opsDevice/files/write", deps.Tunnel.FileWriteHandler)
					protected.POST("/opsDevice/files/mkdir", deps.Tunnel.FileMkdirHandler)
					protected.POST("/opsDevice/files/rename", deps.Tunnel.FileRenameHandler)
					protected.POST("/opsDevice/files/delete", deps.Tunnel.FileDeleteHandler)

					protected.GET("/opsDevice/network/info", deps.Tunnel.NetworkInfoHandler)
					protected.POST("/opsDevice/network/wifi/scan", deps.Tunnel.NetworkWifiScanHandler)
					protected.POST("/opsDevice/network/wifi/connect", deps.Tunnel.NetworkWifiConnectHandler)
					protected.POST("/opsDevice/network/apply", deps.Tunnel.NetworkApplyHandler)
					protected.POST("/opsDevice/network/confirm", deps.Tunnel.NetworkConfirmHandler)
					protected.POST("/opsDevice/network/rollback", deps.Tunnel.NetworkRollbackHandler)

					protected.GET("/opsDevice/platform/info", deps.Tunnel.PlatformInfoHandler)
					protected.POST("/opsDevice/platform/action", deps.Tunnel.PlatformActionHandler)
				}
				protected.POST("/opsDevice/terminal/create", deps.OpsH.TerminalCreate)
				protected.POST("/opsDevice/desktop/create", deps.OpsH.DesktopCreate)
				protected.GET("/opsDesktop/config", deps.OpsH.DesktopConfigGet)
				protected.POST("/opsDesktop/config", deps.OpsH.DesktopConfigSave)
				if deps.SoftwareH != nil {
					deps.SoftwareH.SetDeviceScope(deps.OpsH.FilterAccessibleDeviceIDs)
					protected.GET("/opsSoftware/packages", deps.SoftwareH.ListPackages)
					protected.POST("/opsSoftware/inspect", deps.SoftwareH.InspectUpload)
					protected.POST("/opsSoftware/packages", deps.SoftwareH.CreatePackage)
					protected.POST("/opsSoftware/packages/from-server-file", deps.SoftwareH.CreatePackageFromServerFile)
					protected.POST("/opsSoftware/packages/:id/edit", deps.SoftwareH.EditPackage)
					protected.POST("/opsSoftware/packages/:id/reinspect", deps.SoftwareH.ReinspectPackage)
					protected.POST("/opsSoftware/packages/:id/artifacts", deps.SoftwareH.AddArtifact)
					protected.POST("/opsSoftware/packages/:id/artifacts/from-server-file", deps.SoftwareH.AddArtifactFromServerFile)
					protected.POST("/opsSoftware/packages/:id/artifacts/:artifactId/delete", deps.SoftwareH.DeleteArtifact)
					protected.POST("/opsSoftware/packages/merge", deps.SoftwareH.MergePackages)
					protected.POST("/opsSoftware/packages/:id/delete", deps.SoftwareH.DeletePackage)
					protected.POST("/opsSoftware/export", deps.SoftwareH.ExportPackages)
					protected.POST("/opsSoftware/import", deps.SoftwareH.ImportPackages)
					protected.POST("/opsSoftware/deploy", deps.SoftwareH.Deploy)
					protected.GET("/opsSoftware/tasks", deps.SoftwareH.ListTasks)
					protected.GET("/opsSoftware/tasks/:id", deps.SoftwareH.GetTask)
				}
				if deps.ServerFilesH != nil {
					protected.GET("/serverFiles/info", deps.ServerFilesH.Info)
					protected.GET("/serverFiles/list", deps.ServerFilesH.List)
					protected.POST("/serverFiles/mkdir", deps.ServerFilesH.Mkdir)
					protected.POST("/serverFiles/upload", deps.ServerFilesH.Upload)
					protected.POST("/serverFiles/rename", deps.ServerFilesH.Rename)
					protected.POST("/serverFiles/delete", deps.ServerFilesH.Delete)
					protected.GET("/serverFiles/download", deps.ServerFilesH.Download)
				}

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
				protected.GET("/opsAsset/summary", deps.OpsH.HardwareSummary)
				protected.GET("/opsAsset/unified", deps.OpsH.AssetUnifiedList)
				protected.POST("/opsAsset/enrollDevices", deps.OpsH.AssetEnrollDevices)
				protected.POST("/opsAsset/enrollItem", deps.OpsH.AssetEnrollObservedItem)
				protected.POST("/opsAsset/batchUpdate", deps.OpsH.AssetBatchUpdate)

				if deps.InventoryH != nil {
					if superRoleKey != "" {
						deps.InventoryH.WithSuperRoleKey(superRoleKey)
					}
					protected.GET("/opsAsset/deviceInventory", deps.InventoryH.AdminDeviceInventory)
					protected.GET("/opsAsset/changes", deps.InventoryH.AdminDeviceChanges)
					protected.POST("/opsAsset/changes/ack", deps.InventoryH.AdminAckChanges)
					protected.GET("/opsAsset/items", deps.InventoryH.AdminObservedItems)
					protected.GET("/opsAsset/snapshots", deps.InventoryH.AdminDeviceSnapshots)
					protected.GET("/opsAsset/snapshotDiff", deps.InventoryH.AdminSnapshotDiff)
					protected.GET("/opsAsset/peripheralControl/summary", deps.InventoryH.AdminPeripheralControlSummary)
					protected.GET("/opsAsset/peripheralControl/policy", deps.InventoryH.AdminGetPeripheralPolicy)
					protected.POST("/opsAsset/peripheralControl/policy", deps.InventoryH.AdminSavePeripheralPolicy)
					protected.GET("/opsAsset/peripheralControl/effective", deps.InventoryH.AdminEffectivePeripheralPolicy)
					protected.GET("/opsAsset/peripheralControl/whitelist", deps.InventoryH.AdminListPeripheralWhitelist)
					protected.POST("/opsAsset/peripheralControl/whitelist", deps.InventoryH.AdminSavePeripheralWhitelist)
					protected.POST("/opsAsset/peripheralControl/whitelist/delete", deps.InventoryH.AdminDeletePeripheralWhitelist)
					protected.GET("/opsAsset/peripheralControl/tempAllow", deps.InventoryH.AdminListTempAllows)
					protected.POST("/opsAsset/peripheralControl/tempAllow", deps.InventoryH.AdminGrantTempAllow)
					protected.POST("/opsAsset/peripheralControl/tempAllow/revoke", deps.InventoryH.AdminRevokeTempAllow)
					protected.GET("/opsAsset/peripheralControl/events", deps.InventoryH.AdminListPeripheralEvents)
				}
				protected.POST("/opsAsset/collect", deps.OpsH.BatchCollectInventory)

				protected.GET("/opsHardware/overview", deps.OpsH.HardwareOverview)
				protected.GET("/opsHardware/summary", deps.OpsH.HardwareSummary)

				protected.GET("/opsLocation/list", deps.OpsH.LocationList)
				protected.GET("/opsLocation/view", deps.OpsH.LocationView)
				protected.GET("/opsLocation/option", deps.OpsH.LocationOption)
				protected.POST("/opsLocation/edit", deps.OpsH.LocationEdit)
				protected.POST("/opsLocation/delete", deps.OpsH.LocationDelete)
				protected.POST("/opsLocation/status", deps.OpsH.LocationStatus)
			}
			if deps.ChatH != nil {
				protected.GET("/opsChat/conversations", deps.ChatH.Conversations)
				protected.GET("/opsChat/messages", deps.ChatH.Messages)
				protected.GET("/opsChat/attachment/:id", deps.ChatH.DownloadAttachment)
				protected.POST("/opsChat/send", deps.ChatH.Send)
				protected.POST("/opsChat/upload", deps.ChatH.Upload)
				protected.POST("/opsChat/read", deps.ChatH.MarkRead)
				protected.POST("/opsChat/clear", deps.ChatH.Clear)
				protected.POST("/opsChat/support/handle", deps.ChatH.HandleSupport)
			}
			if deps.AgentH != nil {
				superOnly.GET("/opsAgent/config", deps.AgentH.GetConfig)
				superOnly.POST("/opsAgent/config", deps.AgentH.SaveConfig)
				superOnly.POST("/opsAgent/config/test", deps.AgentH.TestConfig)

				protected.GET("/opsAgent/status", deps.AgentH.Status)
				protected.GET("/opsAgent/models", deps.AgentH.ListModels)
				protected.GET("/opsAgent/history/search", deps.AgentH.SearchHistory)
				protected.GET("/opsAgent/threads", deps.AgentH.ListThreads)
				protected.POST("/opsAgent/threads", deps.AgentH.CreateThread)
				protected.GET("/opsAgent/threads/:id", deps.AgentH.GetThread)
				protected.POST("/opsAgent/threads/:id/update", deps.AgentH.UpdateThread)
				protected.POST("/opsAgent/threads/:id/delete", deps.AgentH.DeleteThread)
				protected.POST("/opsAgent/threads/:id/fork", deps.AgentH.ForkThread)
				protected.POST("/opsAgent/threads/:id/reset", deps.AgentH.ResetThread)
				protected.POST("/opsAgent/threads/:id/chat", deps.AgentH.Chat)
				protected.GET("/opsAgent/threads/:id/live", deps.AgentH.Live)
				protected.POST("/opsAgent/threads/:id/approve", deps.AgentH.Approve)
				protected.POST("/opsAgent/threads/:id/answer", deps.AgentH.Answer)
				protected.POST("/opsAgent/threads/:id/steer", deps.AgentH.Steer)
				protected.GET("/opsAgent/threads/:id/queue", deps.AgentH.QueueList)
				protected.POST("/opsAgent/threads/:id/queue/update", deps.AgentH.QueueUpdate)
				protected.POST("/opsAgent/threads/:id/queue/remove", deps.AgentH.QueueRemove)
				protected.POST("/opsAgent/threads/:id/queue/promote", deps.AgentH.QueuePromote)
				protected.POST("/opsAgent/threads/:id/queue/reorder", deps.AgentH.QueueReorder)
				protected.POST("/opsAgent/threads/:id/stop", deps.AgentH.Stop)
				protected.POST("/opsAgent/threads/:id/pause", deps.AgentH.Pause)
				protected.POST("/opsAgent/threads/:id/resume", deps.AgentH.Resume)
				protected.POST("/opsAgent/threads/:id/compact", deps.AgentH.Compact)
				protected.POST("/opsAgent/threads/:id/subagent/cancel", deps.AgentH.CancelSubagent)
				protected.POST("/opsAgent/threads/:id/subagent/steer", deps.AgentH.SteerSubagent)
				protected.GET("/opsAgent/threads/:id/subagents", deps.AgentH.ListSubagents)
				protected.POST("/opsAgent/threads/:id/history/recover", deps.AgentH.RecoverHistory)
			}

			// Device enrollment, registration schema, conflict/revocation & diagnostics (RBAC)
			if deps.EnrollH != nil {
				canScopeEnrollmentLocations := func(roleKey string) (bool, error) {
					if deps.Enforcer == nil || deps.OpsH == nil {
						return false, nil
					}
					ok, err := deps.Enforcer.Enforce(roleKey, "/opsLocation/option", http.MethodGet)
					if err != nil || !ok {
						return ok, err
					}
					return deps.Enforcer.Enforce(roleKey, "/opsDevice/edit", http.MethodPost)
				}
				deps.EnrollH.WithDeviceScope(deps.OpsH.CanAccessDevice, deps.OpsH.FilterAccessibleDeviceIDs)
				protected.GET("/enrollment/access-password", deps.EnrollH.AdminGetAccessPassword)
				protected.POST("/enrollment/access-password", deps.EnrollH.AdminSaveAccessPassword(canScopeEnrollmentLocations))
				protected.GET("/enrollment/tokens", deps.EnrollH.AdminListTokens)
				protected.POST("/enrollment/tokens", deps.EnrollH.AdminIssueToken(canScopeEnrollmentLocations))
				protected.POST("/enrollment/tokens/revoke", deps.EnrollH.AdminRevokeToken)
				protected.GET("/enrollment/fields", deps.EnrollH.AdminListFields)
				protected.POST("/enrollment/fields/save", deps.EnrollH.AdminSaveField)
				protected.GET("/enrollment/devices", deps.EnrollH.AdminListDevices)
				protected.POST("/enrollment/devices/profile", deps.EnrollH.AdminUpdateDeviceProfile)
				protected.POST("/enrollment/devices/revoke", deps.EnrollH.AdminRevokeDevice)
				protected.POST("/enrollment/devices/rebind", deps.EnrollH.AdminRebindDevice)
				protected.GET("/enrollment/audits", deps.EnrollH.AdminListAudits)
				protected.GET("/enrollment/diagnostics", deps.EnrollH.AdminListDiagnostics(superRoleKey, func(roleKey string) (bool, error) {
					if deps.Enforcer == nil {
						return false, nil
					}
					return deps.Enforcer.Enforce(roleKey, "/opsDevice/list", http.MethodGet)
				}))
				protected.GET("/enrollment/images/:fileId", deps.EnrollH.AdminReadImage)
			}
		}
	}

	return r
}

// Vite fingerprints production assets. Only existing fingerprinted files receive
// a long cache lifetime, so stale entry pages and missing chunks can recover.
var fingerprintedAsset = regexp.MustCompile(`^.+-[A-Za-z0-9_-]{8}\.(?:js|css|woff2?|png|svg|webp|jpg|jpeg|gif|ico|wasm)$`)

func serveAdminAssets(r *gin.Engine, prefix, dir string) {
	group := r.Group("", func(c *gin.Context) {
		name := strings.TrimPrefix(c.Param("filepath"), "/")
		if name == pathpkg.Base(name) && fingerprintedAsset.MatchString(name) {
			if info, err := os.Stat(filepath.Join(dir, name)); err == nil && info.Mode().IsRegular() {
				c.Header("Cache-Control", "public, max-age=31536000, immutable")
			}
		}
	})
	group.Static(prefix, dir)
}
