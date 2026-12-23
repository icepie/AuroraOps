package auditlog

import (
	"context"
	"encoding/json"
	"log/slog"
	"strconv"
	"strings"
	"sync"
	"time"

	"auroraops/internal/middleware"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

const (
	CategoryDevice = "device"
	CategoryUser   = "user"
	CategorySystem = "system"

	LevelInfo  = "info"
	LevelWarn  = "warn"
	LevelError = "error"
)

// AuditLog is the unified persistent log record across device, user, and system domains.
type AuditLog struct {
	ID         uint64    `gorm:"column:id;primaryKey;autoIncrement" json:"id"`
	Category   string    `gorm:"column:category;size:16;index;not null" json:"category"` // device | user | system
	Level      string    `gorm:"column:level;size:16;index;not null;default:info" json:"level"`
	Action     string    `gorm:"column:action;size:64;index;not null" json:"action"`
	Title      string    `gorm:"column:title;size:255;not null" json:"title"`
	ActorID    int64     `gorm:"column:actor_id;index" json:"actorId"`
	ActorName  string    `gorm:"column:actor_name;size:64" json:"actorName"`
	ActorIP    string    `gorm:"column:actor_ip;size:64" json:"actorIp"`
	DeviceID   uint64    `gorm:"column:device_id;index" json:"deviceId"`
	DeviceName string    `gorm:"column:device_name;size:128" json:"deviceName"`
	TargetType string    `gorm:"column:target_type;size:64" json:"targetType"`
	TargetID   string    `gorm:"column:target_id;size:64" json:"targetId"`
	Status     string    `gorm:"column:status;size:16;index;not null;default:ok" json:"status"` // ok | failed
	DurationMs int64     `gorm:"column:duration_ms" json:"durationMs"`
	DetailJSON string    `gorm:"column:detail_json;type:text" json:"detailJson"`
	CreatedAt  time.Time `gorm:"column:created_at;index;autoCreateTime" json:"createdAt"`
}

func (AuditLog) TableName() string { return "hg_sys_audit_log" }

// Entry is the caller-friendly input structure for recording a log event.
type Entry struct {
	Category   string
	Level      string
	Action     string
	Title      string
	ActorID    int64
	ActorName  string
	ActorIP    string
	DeviceID   uint64
	DeviceName string
	TargetType string
	TargetID   string
	Status     string
	DurationMs int64
	Detail     any
}

// Logger writes audit logs asynchronously via a bounded channel without blocking business handlers.
type Logger struct {
	db      *gorm.DB
	ch      chan AuditLog
	wg      sync.WaitGroup
	stopped sync.Once
}

func NewLogger(db *gorm.DB) (*Logger, error) {
	if db == nil {
		return nil, nil
	}
	if err := db.AutoMigrate(&AuditLog{}); err != nil {
		return nil, err
	}
	return &Logger{
		db: db,
		ch: make(chan AuditLog, 1024),
	}, nil
}

// Start launches the background writer goroutine and stops gracefully when ctx is canceled.
func (l *Logger) Start(ctx context.Context) {
	if l == nil {
		return
	}
	l.wg.Add(1)
	go func() {
		defer l.wg.Done()
		for {
			select {
			case <-ctx.Done():
				for {
					select {
					case row := <-l.ch:
						_ = l.db.Create(&row).Error
					default:
						return
					}
				}
			case row := <-l.ch:
				if err := l.db.Create(&row).Error; err != nil {
					slog.Warn("auditlog write failed", "action", row.Action, "error", err)
				}
			}
		}
	}()
}

// Wait drains pending logs after Start's context is canceled.
func (l *Logger) Wait() {
	if l == nil {
		return
	}
	l.wg.Wait()
}

func (l *Logger) enqueue(e Entry) {
	if l == nil || l.db == nil {
		return
	}
	if e.Level == "" {
		e.Level = LevelInfo
	}
	if e.Status == "" {
		e.Status = "ok"
	}
	if e.Category == "" {
		e.Category = CategorySystem
	}
	detailStr := ""
	if e.Detail != nil {
		if s, ok := e.Detail.(string); ok {
			detailStr = s
		} else if raw, err := json.Marshal(e.Detail); err == nil {
			detailStr = string(raw)
		}
	}
	row := AuditLog{
		Category:   e.Category,
		Level:      e.Level,
		Action:     e.Action,
		Title:      e.Title,
		ActorID:    e.ActorID,
		ActorName:  e.ActorName,
		ActorIP:    e.ActorIP,
		DeviceID:   e.DeviceID,
		DeviceName: e.DeviceName,
		TargetType: e.TargetType,
		TargetID:   e.TargetID,
		Status:     e.Status,
		DurationMs: e.DurationMs,
		DetailJSON: detailStr,
		CreatedAt:  time.Now(),
	}
	select {
	case l.ch <- row:
	default:
		// Channel full: write directly in fallback goroutine to avoid dropping critical audit logs.
		go func(r AuditLog) { _ = l.db.Create(&r).Error }(row)
	}
}

func (l *Logger) LogDevice(e Entry) {
	e.Category = CategoryDevice
	l.enqueue(e)
}

func (l *Logger) LogUser(e Entry) {
	e.Category = CategoryUser
	l.enqueue(e)
}

func (l *Logger) LogSystem(e Entry) {
	e.Category = CategorySystem
	l.enqueue(e)
}

// UserAuditMiddleware automatically logs authenticated admin mutating API calls (POST/PUT/DELETE).
func (l *Logger) UserAuditMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		if l == nil || c.Request.Method == "GET" || c.Request.Method == "HEAD" || c.Request.Method == "OPTIONS" {
			c.Next()
			return
		}
		path := c.Request.URL.Path
		// Skip high-frequency read/refresh or self-log endpoints (but still audit destructive log cleanup).
		if (strings.Contains(path, "/monitor/logs") && !strings.Contains(path, "/monitor/logs/cleanup")) || strings.Contains(path, "/opsChat/read") {
			c.Next()
			return
		}
		start := time.Now()
		c.Next()

		claims, _ := middleware.CurrentClaims(c)
		actorName := "anonymous"
		var actorID int64
		if claims != nil {
			actorID = claims.UserID
			actorName = claims.Username
		}
		statusCode := c.Writer.Status()
		status := "ok"
		level := LevelInfo
		if statusCode >= 400 {
			status = "failed"
			level = LevelWarn
		}
		if statusCode >= 500 {
			level = LevelError
		}
		action, title, cat := classifyAdminRoute(c.Request.Method, path)
		entry := Entry{
			Category:   cat,
			Level:      level,
			Action:     action,
			Title:      title,
			ActorID:    actorID,
			ActorName:  actorName,
			ActorIP:    c.ClientIP(),
			Status:     status,
			DurationMs: time.Since(start).Milliseconds(),
			Detail: map[string]any{
				"method":     c.Request.Method,
				"path":       path,
				"httpStatus": statusCode,
			},
		}
		l.enqueue(entry)
	}
}

func classifyAdminRoute(method, path string) (action, title, category string) {
	p := strings.ToLower(path)
	switch {
	case strings.Contains(p, "/site/accountlogin"):
		return "auth.login", "管理员登录", CategoryUser
	case strings.Contains(p, "/site/logout"):
		return "auth.logout", "管理员退出登录", CategoryUser
	case strings.Contains(p, "/opsdevice/batchpower"):
		return "device.batch_power", "批量电源操作（WOL/重启/关机）", CategoryDevice
	case strings.Contains(p, "/opsdevice/batchexec"):
		return "device.batch_exec", "批量执行远程命令", CategoryDevice
	case strings.Contains(p, "/opsdevice/batchwallpaper"):
		return "device.batch_wallpaper", "批量更换桌面壁纸", CategoryDevice
	case strings.Contains(p, "/opsdevice/wake"):
		return "device.wol", "发送网络唤醒 (WOL)", CategoryDevice
	case strings.Contains(p, "/opsdevice/terminal"):
		return "device.terminal", "开启远程终端会话", CategoryDevice
	case strings.Contains(p, "/opsdevice/desktop"):
		return "device.desktop", "开启远程桌面会话", CategoryDevice
	case strings.Contains(p, "/tamper/uninstall-confirm"):
		return "device.remote_uninstall", "执行远端卸载客户端", CategoryDevice
	case strings.Contains(p, "/tamper/unlock"):
		return "device.tamper_unlock", "下发客户端临时解除保护租约", CategoryDevice
	case strings.Contains(p, "/tamper/"):
		return "system.tamper_policy", "修改防卸载与 2FA 保护策略", CategorySystem
	case strings.Contains(p, "/opsschedule/"):
		return "device.schedule", "管理定时调度任务", CategoryDevice
	case strings.Contains(p, "/opssoftware/deploy"):
		return "device.software_deploy", "批量下发安装软件", CategoryDevice
	case strings.Contains(p, "/opssoftware/"):
		return "user.software_manage", "管理软件商店与应用包", CategoryUser
	case strings.Contains(p, "/serverfiles/") || strings.Contains(p, "/opsserverfiles/"):
		return "user.server_files", "操作服务端文件库", CategoryUser
	case strings.Contains(p, "/monitor/logs/cleanup"):
		return "system.log_cleanup", "清理历史审计日志", CategorySystem
	case strings.Contains(p, "/opsasset/"):
		return "user.asset_manage", "维护资产台账", CategoryUser
	case strings.Contains(p, "/opschat/"):
		return "user.chat_message", "发送协助消息或公告", CategoryUser
	case strings.Contains(p, "/settings/releases"):
		return "system.release", "管理客户端版本发布", CategorySystem
	case strings.Contains(p, "/settings/offline-update"):
		return "system.offline_update", "执行服务端离线更新", CategorySystem
	case strings.Contains(p, "/settings/"):
		return "system.settings", "修改系统配置", CategorySystem
	case strings.Contains(p, "/member/") || strings.Contains(p, "/role/") || strings.Contains(p, "/menu/") || strings.Contains(p, "/dept/"):
		return "user.rbac", "修改用户、部门或权限配置", CategoryUser
	default:
		return "user.api_write", method + " " + path, CategoryUser
	}
}

// Handler exposes HTTP endpoints for querying and cleaning up unified audit logs.
type Handler struct {
	db *gorm.DB
}

func NewHandler(db *gorm.DB) *Handler {
	return &Handler{db: db}
}

// List returns paginated audit logs filtered by category (all|device|user|system), level, status, deviceId, keyword.
func (h *Handler) List(c *gin.Context) {
	if h == nil || h.db == nil {
		response.OK(c, gin.H{"list": []AuditLog{}, "total": 0})
		return
	}
	page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
	pageSize, _ := strconv.Atoi(c.DefaultQuery("pageSize", "30"))
	if page <= 0 {
		page = 1
	}
	if pageSize <= 0 || pageSize > 200 {
		pageSize = 30
	}

	category := strings.TrimSpace(c.Query("category"))
	level := strings.TrimSpace(c.Query("level"))
	status := strings.TrimSpace(c.Query("status"))
	keyword := strings.TrimSpace(c.Query("keyword"))
	deviceID, _ := strconv.ParseUint(strings.TrimSpace(c.Query("deviceId")), 10, 64)

	q := h.db.WithContext(c.Request.Context()).Model(&AuditLog{})
	if category != "" && category != "all" {
		q = q.Where("category = ?", category)
	}
	if level != "" && level != "all" {
		q = q.Where("level = ?", level)
	}
	if status != "" && status != "all" {
		q = q.Where("status = ?", status)
	}
	if deviceID > 0 {
		q = q.Where("device_id = ?", deviceID)
	}
	if keyword != "" {
		like := "%" + keyword + "%"
		q = q.Where("title LIKE ? OR action LIKE ? OR actor_name LIKE ? OR device_name LIKE ? OR detail_json LIKE ?", like, like, like, like, like)
	}

	var total int64
	_ = q.Count(&total).Error

	var list []AuditLog
	if err := q.Order("id DESC").Offset((page - 1) * pageSize).Limit(pageSize).Find(&list).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}

	// Category summary counts
	type catCount struct {
		Category string
		Cnt      int64
	}
	var rawCounts []catCount
	_ = h.db.WithContext(c.Request.Context()).Model(&AuditLog{}).Select("category, COUNT(*) as cnt").Group("category").Scan(&rawCounts).Error
	counts := map[string]int64{"all": 0, CategoryDevice: 0, CategoryUser: 0, CategorySystem: 0}
	for _, rc := range rawCounts {
		counts[rc.Category] = rc.Cnt
		counts["all"] += rc.Cnt
	}

	response.OK(c, gin.H{
		"list":     list,
		"total":    total,
		"page":     page,
		"pageSize": pageSize,
		"counts":   counts,
	})
}

// Cleanup deletes audit logs older than retentionDays (minimum 1 day, default 90).
func (h *Handler) Cleanup(c *gin.Context) {
	var req struct {
		RetentionDays int `json:"retentionDays"`
	}
	_ = c.ShouldBindJSON(&req)
	if req.RetentionDays <= 0 {
		req.RetentionDays = 90
	}
	cutoff := time.Now().AddDate(0, 0, -req.RetentionDays)
	res := h.db.WithContext(c.Request.Context()).Where("created_at < ?", cutoff).Delete(&AuditLog{})
	if res.Error != nil {
		response.Fail(c, response.CodeInternal, res.Error.Error())
		return
	}
	response.OK(c, gin.H{"deleted": res.RowsAffected, "retentionDays": req.RetentionDays})
}
