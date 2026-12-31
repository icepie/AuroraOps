package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"runtime"
	"strings"
	"syscall"
	"time"

	"auroraops/internal/config"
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
	"auroraops/internal/pkg/db"
	jwtpkg "auroraops/internal/pkg/jwt"
	"auroraops/internal/pkg/objectstorage"
	"auroraops/internal/pkg/offlineupdate"
	"auroraops/internal/pkg/rbac"
	"auroraops/internal/router"
	"gorm.io/gorm"
)

func main() {
	runtime.GOMAXPROCS(runtime.NumCPU())
	cfgPath := flag.String("config", "configs/config.yaml", "path to YAML config file")
	autoMigrate := flag.Bool("migrate", false, "run GORM AutoMigrate for application tables on startup")
	flag.Parse()

	cfg, err := config.Load(*cfgPath)
	if err != nil {
		slog.Error("failed to load config", "error", err)
		os.Exit(1)
	}
	initLogger(cfg.Log)
	store, err := objectstorage.New(cfg.Storage)
	if err != nil {
		slog.Error("invalid object storage configuration", "error", err)
		os.Exit(1)
	}

	gdb, err := db.Open(cfg.Database)
	if err != nil {
		slog.Error("failed to connect database", "error", err)
		os.Exit(1)
	}
	if *autoMigrate {
		if err := system.AutoMigrate(gdb); err != nil {
			slog.Error("system auto migrate failed", "error", err)
			os.Exit(1)
		}
		if err := branding.AutoMigrate(gdb); err != nil {
			slog.Error("branding auto migrate failed", "error", err)
			os.Exit(1)
		}
		for _, migrate := range []func(*gorm.DB) error{entry.AutoMigrate, releases.AutoMigrate, auth.AutoMigrateSessions, appearance.AutoMigrate, enrollment.AutoMigrate, inventory.AutoMigrate, software.AutoMigrate} {
			if err := migrate(gdb); err != nil {
				slog.Error("delivery module auto migrate failed", "error", err)
				os.Exit(1)
			}
		}
		if err := ops.AutoMigrate(gdb); err != nil {
			slog.Error("ops auto migrate failed", "error", err)
			os.Exit(1)
		}
	}

	created, err := system.BootstrapAdmin(context.Background(), gdb, cfg.RBAC.SuperRoleKey, cfg.Bootstrap.CredentialFile)
	if err != nil {
		slog.Error("administrator bootstrap failed", "error", err)
		os.Exit(1)
	}
	if err := system.EnsureMonitorMenus(context.Background(), gdb); err != nil {
		slog.Error("monitor menu initialization failed", "error", err)
		os.Exit(1)
	}
	if err := system.EnsureLocationMenus(context.Background(), gdb); err != nil {
		slog.Error("location menu initialization failed", "error", err)
		os.Exit(1)
	}
	if err := system.EnsureDeviceAndEnrollmentMenus(context.Background(), gdb); err != nil {
		slog.Error("device and enrollment menu initialization failed", "error", err)
		os.Exit(1)
	}
	if err := system.EnsureInventoryMenus(context.Background(), gdb); err != nil {
		slog.Error("inventory menu permission initialization failed", "error", err)
		os.Exit(1)
	}
	if created {
		slog.Info("initial administrator created", "credentialFile", cfg.Bootstrap.CredentialFile)
	}

	enforcer, err := rbac.New(gdb, cfg.RBAC.ModelPath, cfg.Database.TablePrefix, cfg.RBAC.SuperRoleKey)
	if err != nil {
		slog.Error("failed to initialize Casbin RBAC", "error", err)
		os.Exit(1)
	}

	sysSvc := system.NewService(gdb, enforcer)
	if err := sysSvc.SyncAllRolesCasbin(context.Background()); err != nil {
		slog.Warn("sync role casbin policies on startup failed", "error", err)
	}

	tunnelMgr := tunnel.NewManager()
	jwtMgr := jwtpkg.NewManager(cfg.JWT.Secret, cfg.JWT.Issuer, cfg.JWT.ExpireHours)

	brandingHandler := branding.NewHandler(gdb)
	if store != nil {
		brandingHandler.WithImageStore(store)
	}
	entryHandler, err := entry.NewHandler(gdb, cfg.Server.AdminPrefix)
	if err != nil {
		slog.Error("invalid admin entry", "error", err)
		os.Exit(1)
	}
	releaseHandler, err := releases.NewHandler(gdb, cfg.Server.ReleaseDir, cfg.Server.AdminPrefix)
	if err != nil {
		slog.Error("invalid release directory", "error", err)
		os.Exit(1)
	}
	if store != nil {
		releaseHandler.WithArtifactStore(store)
	}
	releaseHandler.WithUpdatePusher(func(ctx context.Context, rel releases.ReleasePushInfo, deviceIDs []uint64) (releases.PushResult, error) {
		res := releases.PushResult{
			ReleaseID: rel.ID,
			Version:   rel.Version,
		}
		var devs []ops.OpsDevice
		q := gdb.WithContext(ctx)
		if len(deviceIDs) > 0 {
			q = q.Where("id IN ?", deviceIDs)
		}
		if err := q.Find(&devs).Error; err != nil {
			return res, err
		}
		normArch := func(a string) string {
			switch strings.ToLower(strings.TrimSpace(a)) {
			case "x86_64", "amd64":
				return "amd64"
			case "aarch64", "arm64":
				return "arm64"
			default:
				return strings.ToLower(strings.TrimSpace(a))
			}
		}
		normOS := func(osName string) string {
			s := strings.ToLower(strings.TrimSpace(osName))
			if strings.Contains(s, "win") {
				return "windows"
			}
			if strings.Contains(s, "mac") || strings.Contains(s, "darwin") {
				return "darwin"
			}
			return "linux"
		}
		payload, _ := json.Marshal(map[string]any{
			"releaseId":    rel.ID,
			"version":      rel.Version,
			"platform":     rel.Platform,
			"arch":         rel.Arch,
			"filename":     rel.Filename,
			"sha256":       rel.SHA256,
			"downloadPath": rel.DownloadURL,
		})
		relFlavor := ""
		if strings.Contains(strings.ToLower(rel.Version), "-rs") || strings.Contains(strings.ToLower(rel.Filename), "-rs") {
			relFlavor = "rs"
		} else if strings.Contains(strings.ToLower(rel.Version), "-go") || strings.Contains(strings.ToLower(rel.Filename), "-go") || strings.EqualFold(rel.Filename, "auroraops-client.exe") {
			relFlavor = "go"
		}
		for _, d := range devs {
			if len(deviceIDs) == 0 && (normOS(d.OsName) != strings.ToLower(rel.Platform) || normArch(d.Architecture) != normArch(rel.Arch)) {
				continue
			}
			// Guard against cross-flavor overwrite (e.g. pushing Go client to Rust client).
			if relFlavor != "" {
				devVer := strings.ToLower(strings.TrimSpace(d.ClientVersion))
				if relFlavor == "go" && (strings.Contains(devVer, "-rs") || strings.Contains(devVer, "rust")) {
					if len(deviceIDs) == 0 {
						continue
					}
					res.Total++
					res.Skipped++
					res.Results = append(res.Results, releases.PushItem{
						DeviceID:   d.ID,
						DeviceName: d.Name,
						OK:         false,
						Message:    "客户端类型不匹配：目标为 Rust 客户端，不能推送 Go 安装包",
					})
					continue
				}
				if relFlavor == "rs" && (strings.Contains(devVer, "-go") || strings.Contains(devVer, "dev")) {
					if len(deviceIDs) == 0 {
						continue
					}
					res.Total++
					res.Skipped++
					res.Results = append(res.Results, releases.PushItem{
						DeviceID:   d.ID,
						DeviceName: d.Name,
						OK:         false,
						Message:    "客户端类型不匹配：目标为 Go 客户端，不能推送 Rust 安装包",
					})
					continue
				}
			}
			res.Total++
			if !tunnelMgr.HasAgentChannel(d.ID) {
				res.Skipped++
				res.Results = append(res.Results, releases.PushItem{
					DeviceID:   d.ID,
					DeviceName: d.Name,
					OK:         false,
					Message:    "设备当前未在线",
				})
				continue
			}
			if err := tunnelMgr.SendFrame(d.ID, agentproto.Frame{
				Type:    agentproto.FrameClientUpdate,
				Payload: payload,
			}); err != nil {
				res.Skipped++
				res.Results = append(res.Results, releases.PushItem{
					DeviceID:   d.ID,
					DeviceName: d.Name,
					OK:         false,
					Message:    err.Error(),
				})
				continue
			}
			res.Pushed++
			res.Results = append(res.Results, releases.PushItem{
				DeviceID:   d.ID,
				DeviceName: d.Name,
				OK:         true,
				Message:    "已推送更新指令",
			})
		}
		return res, nil
	})
	runCtx, cancelRun := context.WithCancel(context.Background())
	defer cancelRun()
	monitorHandler := monitor.NewHandler(cfg.Server.ReleaseDir)
	monitorHandler.Start(runCtx)
	enrollImgDir, err := enrollment.ValidateStorageDir(cfg.Server.EnrollmentImageDir, cfg.Server.StaticAdminDir)
	if err != nil {
		slog.Error("invalid enrollment image directory", "error", err)
		os.Exit(1)
	}
	enrollSvc := enrollment.NewService(gdb, tunnelMgr, enrollImgDir, "AuroraOps")
	enrollHandler := enrollment.NewHandler(enrollSvc).WithChannelConfig(
		cfg.Server.TCPAddress,
		cfg.Server.KCPAddress,
		cfg.Server.ChannelEndpoints,
	)
	invSvc := inventory.NewService(gdb, enrollSvc).WithPolicyPusher(tunnelMgr)
	invHandler := inventory.NewHandler(invSvc)
	if (cfg.OfflineUpdate.Enabled || strings.EqualFold(cfg.Server.Mode, "release")) &&
		(len(cfg.JWT.Secret) < 32 || cfg.JWT.Secret == config.Default().JWT.Secret) {
		slog.Error("production/offline-update mode requires a configured nondefault JWT secret (>= 32 chars)")
		os.Exit(1)
	}
	offlineUpdateHandler, err := offlineupdate.NewHTTPHandler(cfg.OfflineUpdate, cfg.Server.StaticAdminDir, cfg.Server.ReleaseDir, enrollImgDir)
	if err != nil {
		slog.Error("invalid offline update configuration", "error", err)
		os.Exit(1)
	}
	opsHandler := ops.NewHandler(gdb, tunnelMgr)
	softwareHandler, err := software.NewHandler(gdb, tunnelMgr, "storage/software-packages", cfg.JWT.Secret)
	if err != nil {
		slog.Error("init software handler failed", "error", err)
		os.Exit(1)
	}
	var sfBackend serverfiles.Backend
	if store != nil {
		sfBackend = serverfiles.NewS3Backend(store, cfg.Storage.Endpoint)
	} else {
		lb, lbErr := serverfiles.NewLocalBackend(cfg.Storage.LocalDir)
		if lbErr != nil {
			slog.Error("init serverfiles local backend failed", "error", lbErr)
			os.Exit(1)
		}
		sfBackend = lb
	}
	serverFilesHandler := serverfiles.NewHandler(sfBackend)
	softwareHandler.WithFileSource(sfBackend.Open)
	opsHandler.WithWallpaperConfig("storage/wallpapers", []byte(cfg.JWT.Secret), sfBackend.Open)
	opsHandler.StartScheduler(runCtx)
	opsHandler.StartWallpaperEnforcer(runCtx)
	enrollSvc.SetOnDeviceEnrolled(func(ctx context.Context, deviceID uint64) {
		softwareHandler.OnDeviceEnrolled(ctx, deviceID)
		opsHandler.OnDeviceEnrolled(ctx, deviceID)
	})
	chatStore, err := chat.NewLocalStorage("storage/chat-attachments")
	if err != nil {
		slog.Error("invalid chat attachment storage", "error", err)
		os.Exit(1)
	}
	chatSvc, err := chat.NewService(gdb, chatStore, tunnelMgr)
	if err != nil {
		slog.Error("init chat service failed", "error", err)
		os.Exit(1)
	}
	auditLogger, err := auditlog.NewLogger(gdb)
	if err != nil {
		slog.Error("init audit logger failed", "error", err)
		os.Exit(1)
	}
	auditLogger.Start(runCtx)
	defer auditLogger.Wait()
	auditLogger.LogSystem(auditlog.Entry{
		Action: "system.startup",
		Title:  "AuroraOps 服务端启动",
		Detail: map[string]any{
			"httpAddr": cfg.Server.Address,
			"tcpAddr":  cfg.Server.TCPAddress,
			"mode":     cfg.Server.Mode,
		},
	})
	auditLogHandler := auditlog.NewHandler(gdb)
	softwareHandler.WithAuditLog(func(deviceID uint64, deviceName, action, title, status string, durationMs int64, detail any) {
		lvl := auditlog.LevelInfo
		if status != "ok" {
			lvl = auditlog.LevelWarn
		}
		auditLogger.LogDevice(auditlog.Entry{
			Level:      lvl,
			Action:     action,
			Title:      title,
			DeviceID:   deviceID,
			DeviceName: deviceName,
			Status:     status,
			DurationMs: durationMs,
			Detail:     detail,
		})
	})
	chatHandler := chat.NewHandler(chatSvc, opsHandler, enforcer.SuperRoleKey())
	tunnelMgr.SetAgentChatHooks(
		func(ctx context.Context, deviceID uint64) {
			auditLogger.LogDevice(auditlog.Entry{
				Action:   "device.online",
				Title:    "受管设备建立在线控制通道",
				DeviceID: deviceID,
			})
			chatSvc.FlushQueuedForDevice(ctx, deviceID)
			go softwareHandler.OnDeviceOnline(runCtx, deviceID)
			go opsHandler.OnDeviceOnline(runCtx, deviceID)
			go opsHandler.OnDeviceOnlineTamper(runCtx, deviceID)
			go invSvc.OnDeviceOnlinePeripheralPolicy(runCtx, deviceID)
		},
		func(ctx context.Context, deviceID uint64, frame agentproto.Frame) {
			if frame.Type == agentproto.FramePeripheralPolicyAck {
				invSvc.RecordPolicyAck(ctx, deviceID, frame.Payload)
				return
			}
			if frame.Type == agentproto.FramePeripheralEvent {
				_ = invSvc.RecordPeripheralEvent(ctx, deviceID, frame.Payload)
				return
			}
			if frame.Type == agentproto.FrameTamperAlert {
				var alert map[string]any
				_ = json.Unmarshal(frame.Payload, &alert)
				title := "检测到终端未授权卸载或防篡改告警"
				if m, ok := alert["message"].(string); ok && strings.TrimSpace(m) != "" {
					title = m
				}
				auditLogger.LogDevice(auditlog.Entry{
					Level:    auditlog.LevelWarn,
					Action:   "device.tamper_alert",
					Title:    title,
					DeviceID: deviceID,
					Status:   "failed",
					Detail:   alert,
				})
				return
			}
			chatSvc.HandleAgentFrame(ctx, deviceID, frame)
		},
	)
	discoverySvc := discovery.NewService(discovery.Config{
		ServerName: "AuroraOps",
		HTTPAddr:   cfg.Server.Address,
		TCPAddr:    cfg.Server.TCPAddress,
		KCPAddr:    cfg.Server.KCPAddress,
	}, gdb, enrollSvc, tunnelMgr)
	discoveryHandler := discovery.NewHandler(discoverySvc)
	agentHandler := agentmod.NewHandler(gdb, tunnelMgr).WithDeviceAccess(
		opsHandler.CanAccessDevice,
		opsHandler.FilterAccessibleDeviceIDs,
	)
	engine := router.New(router.Dependencies{
		Config:         cfg,
		OfflineUpdateH: offlineUpdateHandler,
		JWT:            jwtMgr,
		Enforcer:       enforcer,
		AuthH:          auth.NewHandler(sysSvc, jwtMgr, auth.NewSessionStore(gdb)),
		BrandingH:      brandingHandler,
		AppearanceH:    appearance.NewHandler(gdb),
		EntryH:         entryHandler,
		ReleasesH:      releaseHandler,
		MonitorH:       monitorHandler,
		AuditLogH:      auditLogHandler,
		AuditLogger:    auditLogger,
		SysH:           system.NewHandler(sysSvc),
		OpsH:           opsHandler,
		SoftwareH:      softwareHandler,
		ServerFilesH:   serverFilesHandler,
		DiscoveryH:     discoveryHandler,
		EnrollH:        enrollHandler,
		InventoryH:     invHandler,
		ChatH:          chatHandler,
		AgentH:         agentHandler,
		Tunnel:         tunnelMgr,
	})

	go func() {
		_ = discoverySvc.ServeResponder(runCtx)
	}()

	authDevice := func(ctx context.Context, deviceUUID, credential string) (uint64, error) {
		dev, err := enrollSvc.AuthenticateDevice(ctx, deviceUUID, credential)
		if err != nil {
			return 0, err
		}
		return dev.DeviceID, nil
	}
	if cfg.Server.TCPAddress != "" {
		go func() {
			if err := tunnelMgr.ServeTCPAuth(runCtx, cfg.Server.TCPAddress, authDevice, opsHandler.RecordAgentHeartbeat); err != nil {
				slog.Error("TCP channel server error", "error", err)
			}
		}()
	}
	if cfg.Server.KCPAddress != "" {
		go func() {
			if err := tunnelMgr.ServeKCPAuth(runCtx, cfg.Server.KCPAddress, authDevice, opsHandler.RecordAgentHeartbeat); err != nil {
				slog.Error("KCP channel server error", "error", err)
			}
		}()
	}
	if cfg.Server.QUICAddress != "" {
		go func() {
			if err := tunnelMgr.ServeAirhandQUIC(runCtx, cfg.Server.QUICAddress, cfg.Server.QUICCertDir, authDevice); err != nil {
				slog.Error("Airhand QUIC server error", "error", err)
			}
		}()
	}
	if cfg.Server.SSHAddress != "" {
		sshResolver := newDBSSHResolver(gdb, sysSvc, cfg.RBAC.SuperRoleKey)
		sshSrv, err := tunnel.NewSSHServer(tunnelMgr, sshResolver, tunnel.SSHServerConfig{
			Addr:               cfg.Server.SSHAddress,
			HostKeyPath:        cfg.Server.SSHHostKeyPath,
			AuthorizedKeysPath: cfg.Server.SSHAuthorizedKeys,
		})
		if err != nil {
			slog.Error("SSH gateway init error", "error", err)
		} else {
			go func() {
				if err := sshSrv.Serve(runCtx); err != nil {
					slog.Error("SSH gateway server error", "error", err)
				}
			}()
		}
	}

	srv := &http.Server{
		Addr:         cfg.Server.Address,
		Handler:      engine,
		ReadTimeout:  time.Duration(cfg.Server.ReadTimeoutSec) * time.Second,
		WriteTimeout: time.Duration(cfg.Server.WriteTimeoutSec) * time.Second,
	}

	go func() {
		slog.Info("AuroraOps HTTP server starting", "addr", cfg.Server.Address, "adminPrefix", cfg.Server.AdminPrefix)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			slog.Error("HTTP server error", "error", err)
			os.Exit(1)
		}
	}()

	quit := make(chan os.Signal, 1)
	signal.Notify(quit, syscall.SIGINT, syscall.SIGTERM)
	<-quit
	slog.Info("shutting down AuroraOps server...")
	tunnelMgr.CloseAllAirhandQUIC()
	cancelRun()

	shutdownCtx, cancelShutdown := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancelShutdown()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		slog.Error("server forced to shutdown", "error", err)
	}
}

func initLogger(cfg config.LogConfig) {
	var level slog.Level
	switch cfg.Level {
	case "debug":
		level = slog.LevelDebug
	case "warn":
		level = slog.LevelWarn
	case "error":
		level = slog.LevelError
	default:
		level = slog.LevelInfo
	}
	opts := &slog.HandlerOptions{Level: level}
	var handler slog.Handler
	if cfg.Format == "json" {
		handler = slog.NewJSONHandler(os.Stdout, opts)
	} else {
		handler = slog.NewTextHandler(os.Stdout, opts)
	}
	slog.SetDefault(slog.New(handler))
}
