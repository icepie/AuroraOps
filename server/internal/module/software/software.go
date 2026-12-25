package software

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"auroraops/internal/middleware"
	"auroraops/internal/module/ops"
	"auroraops/internal/module/tunnel"
	"auroraops/internal/pkg/agentproto"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

const maxPackageUploadBytes = 512 << 20 // 512 MiB

// PlatformScript defines PKGBUILD-style lifecycle hooks per (platform, arch).
type PlatformScript struct {
	Platform    string `json:"platform"`              // windows | linux | macos | all
	Arch        string `json:"arch"`                  // amd64 | arm64 | loong64 | 386 | all
	Shell       string `json:"shell"`                 // powershell | bash | sh
	Prepare     string `json:"prepare,omitempty"`     // prepare(): 依赖检查 / 环境准备
	PreInstall  string `json:"preInstall,omitempty"`  // pre_install(): 停旧服务 / 备份配置
	Script      string `json:"script,omitempty"`      // install(): 主安装脚本（留空则走安装包默认静默安装）
	PostInstall string `json:"postInstall,omitempty"` // post_install(): 写配置 / 启动服务 / 注册自启
	Verify      string `json:"verify,omitempty"`      // check(): 安装后健康校验
	PreRemove   string `json:"preRemove,omitempty"`   // pre_remove(): 卸载前钩子（预留）
	PostRemove  string `json:"postRemove,omitempty"`  // post_remove(): 卸载后钩子（预留）
}

func (s PlatformScript) hasAnyHook() bool {
	return strings.TrimSpace(s.Prepare) != "" ||
		strings.TrimSpace(s.PreInstall) != "" ||
		strings.TrimSpace(s.Script) != "" ||
		strings.TrimSpace(s.PostInstall) != "" ||
		strings.TrimSpace(s.Verify) != ""
}

// Package stores an uploaded software installer or script for remote deployment.
type Package struct {
	ID                  uint64           `gorm:"primaryKey;autoIncrement" json:"id"`
	Name                string           `gorm:"size:120;not null" json:"name"`
	Version             string           `gorm:"size:80" json:"version"`
	Category            string           `gorm:"size:64;default:'系统工具'" json:"category"`
	Description         string           `gorm:"size:500" json:"description"`
	IconData            string           `gorm:"type:text" json:"iconData,omitempty"`
	Platform            string           `gorm:"size:24;not null" json:"platform"` // windows | linux | macos | all
	Arch                string           `gorm:"size:24;not null" json:"arch"`     // amd64 | arm64 | loong64 | 386 | all
	Filename            string           `gorm:"size:255;not null" json:"filename"`
	Size                int64            `gorm:"not null" json:"size"`
	SHA256              string           `gorm:"column:sha256;size:64;not null" json:"sha256"`
	InstallPreset       string           `gorm:"size:32;not null" json:"installPreset"`
	InstallArgs         string           `gorm:"size:500" json:"installArgs"`
	InstallScriptsJSON  string           `gorm:"type:text" json:"-"`
	InstallScripts      []PlatformScript `gorm:"-" json:"installScripts,omitempty"`
	Artifacts           []Artifact       `gorm:"-" json:"artifacts"`
	AutoInstallOnEnroll bool             `gorm:"not null;default:false" json:"autoInstallOnEnroll"`
	AutoInstallOnOnline bool             `gorm:"not null;default:false" json:"autoInstallOnOnline"`
	StorageName         string           `gorm:"size:64;not null" json:"-"`
	CreatedBy           string           `gorm:"size:64" json:"createdBy"`
	CreatedAt           time.Time        `json:"createdAt"`
}

func (p *Package) hydrateScripts() {
	if strings.TrimSpace(p.InstallScriptsJSON) == "" {
		p.InstallScripts = nil
		return
	}
	var list []PlatformScript
	if err := json.Unmarshal([]byte(p.InstallScriptsJSON), &list); err == nil {
		p.InstallScripts = list
	}
}

func (Package) TableName() string { return "hg_ops_software_package" }

// Task records a batch software deployment run.
type Task struct {
	ID          uint64     `gorm:"primaryKey;autoIncrement" json:"id"`
	PackageID   uint64     `gorm:"index;not null" json:"packageId"`
	PackageName string     `gorm:"size:120;not null" json:"packageName"`
	Filename    string     `gorm:"size:255;not null" json:"filename"`
	Command     string     `gorm:"type:text" json:"command"`
	TimeoutSec  int        `gorm:"not null" json:"timeoutSec"`
	Total       int        `gorm:"not null" json:"total"`
	Succeeded   int        `gorm:"not null" json:"succeeded"`
	Failed      int        `gorm:"not null" json:"failed"`
	Running     int        `gorm:"-" json:"running"`
	Queued      int        `gorm:"not null;default:0" json:"queued"`
	Status      string     `gorm:"size:24;not null" json:"status"`
	CreatedBy   string     `gorm:"size:64" json:"createdBy"`
	CreatedAt   time.Time  `json:"createdAt"`
	FinishedAt  *time.Time `json:"finishedAt,omitempty"`
}

func (Task) TableName() string { return "hg_ops_software_task" }

// TaskItem records per-device execution output for a deployment task.
type TaskItem struct {
	ID            uint64 `gorm:"primaryKey;autoIncrement" json:"id"`
	TaskID        uint64 `gorm:"index;not null" json:"taskId"`
	PackageID     uint64 `gorm:"index;not null;default:0" json:"packageId"`
	DeviceID      uint64 `gorm:"index;not null" json:"deviceId"`
	DeviceName    string `gorm:"size:160" json:"deviceName"`
	Status        string `gorm:"size:24;index;default:'succeeded'" json:"status"` // queued | running | succeeded | failed
	OK            bool   `gorm:"not null" json:"ok"`
	Code          string `gorm:"size:32" json:"code"`
	Message       string `gorm:"size:500" json:"message"`
	ExitCode      int    `gorm:"not null" json:"exitCode"`
	Progress      int    `gorm:"not null;default:0" json:"progress"` // 0..100
	Stage         string `gorm:"size:32" json:"stage,omitempty"`     // queued | matching | downloading | installing | succeeded | failed
	Command       string `gorm:"type:text" json:"command,omitempty"` // readable shell/PowerShell script executed
	Stdout        string `gorm:"type:text" json:"stdout,omitempty"`
	Stderr        string `gorm:"type:text" json:"stderr,omitempty"`
	DurationMs    int64  `gorm:"not null" json:"durationMs"`
	InstallArgs   string `gorm:"size:500" json:"-"`
	CustomCommand string `gorm:"type:text" json:"-"`
	ServerBaseURL string `gorm:"size:255" json:"-"`
}

func (TaskItem) TableName() string { return "hg_ops_software_task_item" }

// AutoMigrate initializes software deployment tables.
func AutoMigrate(db *gorm.DB) error {
	return db.AutoMigrate(&Package{}, &Task{}, &TaskItem{})
}

type FileSourceFunc func(ctx context.Context, relPath string) (io.ReadCloser, int64, string, error)

type AuditLogFunc func(deviceID uint64, deviceName, action, title, status string, durationMs int64, detail any)

type Handler struct {
	db             *gorm.DB
	tunnel         *tunnel.Manager
	dir            string
	signSecret     []byte
	fileSource     FileSourceFunc
	auditLog       AuditLogFunc
	scopeDevices   func(*gin.Context, []uint64) []uint64
	baseURLMu      sync.RWMutex
	taskCountsMu   sync.Mutex
	defaultBaseURL string
}

func (h *Handler) WithFileSource(fn FileSourceFunc) *Handler {
	h.fileSource = fn
	return h
}

func (h *Handler) WithAuditLog(fn AuditLogFunc) *Handler {
	h.auditLog = fn
	return h
}

func (h *Handler) SetDeviceScope(filter func(*gin.Context, []uint64) []uint64) {
	h.scopeDevices = filter
}

func (h *Handler) WithDefaultBaseURL(u string) *Handler {
	h.setLastBaseURL(u)
	return h
}

func (h *Handler) setLastBaseURL(u string) {
	u = strings.TrimRight(strings.TrimSpace(u), "/")
	if u == "" {
		return
	}
	h.baseURLMu.Lock()
	h.defaultBaseURL = u
	h.baseURLMu.Unlock()
}

func (h *Handler) getLastBaseURL() string {
	h.baseURLMu.RLock()
	defer h.baseURLMu.RUnlock()
	if h.defaultBaseURL != "" {
		return h.defaultBaseURL
	}
	return "http://127.0.0.1:8000"
}

// NewHandler creates a software repository and deployment handler.
func NewHandler(db *gorm.DB, tun *tunnel.Manager, dir, signSecret string) (*Handler, error) {
	if strings.TrimSpace(dir) == "" {
		dir = "storage/software-packages"
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, fmt.Errorf("init software package dir: %w", err)
	}
	secret := strings.TrimSpace(signSecret)
	if secret == "" {
		buf := make([]byte, 32)
		_, _ = rand.Read(buf)
		secret = hex.EncodeToString(buf)
	}
	handler := &Handler{db: db, tunnel: tun, dir: dir, signSecret: []byte(secret)}
	if db != nil {
		_ = db.AutoMigrate(&Package{}, &Artifact{}, &Task{}, &TaskItem{})
		migrateLegacyArtifacts(db)
		// Recover stale running task items left behind by an unclean server restart.
		_ = db.Model(&TaskItem{}).
			Where("status = ?", "running").
			Updates(map[string]any{
				"status":   "failed",
				"stage":    "failed",
				"progress": 100,
				"code":     "interrupted",
				"message":  "服务端重启导致任务中断，请重新下发",
			}).Error
		var runningTasks []uint64
		if err := db.Model(&Task{}).Where("status IN ?", []string{"running", "queued"}).Pluck("id", &runningTasks).Error; err == nil {
			for _, taskID := range runningTasks {
				handler.recomputeTaskCounts(context.Background(), taskID)
			}
		}
	}
	return handler, nil
}

func (h *Handler) root(create bool) (*os.Root, error) {
	if create {
		if err := os.MkdirAll(h.dir, 0700); err != nil {
			return nil, err
		}
	}
	return os.OpenRoot(h.dir)
}

func randomHex(nBytes int) (string, error) {
	b := make([]byte, nBytes)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

func sanitizeFilename(raw string) string {
	base := filepath.Base(strings.ReplaceAll(strings.TrimSpace(raw), "\\", "/"))
	base = strings.Trim(base, ". ")
	if base == "" || base == "." || base == ".." {
		return "package.bin"
	}
	var b strings.Builder
	for _, r := range base {
		switch {
		case r >= 'a' && r <= 'z',
			r >= 'A' && r <= 'Z',
			r >= '0' && r <= '9',
			r == '.', r == '-', r == '_', r == '+':
			b.WriteRune(r)
		default:
			b.WriteByte('_')
		}
	}
	out := b.String()
	if out == "" {
		return "package.bin"
	}
	return out
}

func inferPreset(filename, requested string) string {
	req := strings.ToLower(strings.TrimSpace(requested))
	if req != "" {
		return req
	}
	lower := strings.ToLower(filename)
	switch {
	case strings.HasSuffix(lower, ".msi"):
		return "msi"
	case strings.HasSuffix(lower, ".exe"):
		return "exe_nsis"
	case strings.HasSuffix(lower, ".deb"):
		return "deb"
	case strings.HasSuffix(lower, ".rpm"):
		return "rpm"
	case strings.HasSuffix(lower, ".sh"):
		return "shell"
	default:
		return "custom"
	}
}

func (h *Handler) signDownload(id uint64, exp int64) string {
	mac := hmac.New(sha256.New, h.signSecret)
	_, _ = fmt.Fprintf(mac, "%d:%d", id, exp)
	return hex.EncodeToString(mac.Sum(nil))
}

func (h *Handler) verifyDownload(id uint64, exp int64, sig string) bool {
	if time.Now().Unix() > exp {
		return false
	}
	expected := h.signDownload(id, exp)
	return hmac.Equal([]byte(expected), []byte(strings.ToLower(strings.TrimSpace(sig))))
}

// ListPackages returns uploaded software packages ordered newest first.
func (h *Handler) ListPackages(c *gin.Context) {
	var list []Package
	if err := h.db.WithContext(c.Request.Context()).Order("id DESC").Find(&list).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	for i := range list {
		list[i].hydrateScripts()
	}
	h.hydrateArtifacts(c.Request.Context(), list)
	response.OK(c, gin.H{"list": list})
}

// InspectUpload inspects an uploaded installer file without persisting it and returns detected metadata & icon.
func (h *Handler) InspectUpload(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxPackageUploadBytes+1024*1024)
	fh, err := c.FormFile("file")
	if err != nil || fh == nil {
		response.Fail(c, response.CodeBadRequest, "请选择要解析的软件包文件")
		return
	}
	tmp, err := os.CreateTemp("", "aurora-inspect-*")
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	tmpPath := tmp.Name()
	defer os.Remove(tmpPath)
	src, err := fh.Open()
	if err != nil {
		_ = tmp.Close()
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	_, _ = io.Copy(tmp, src)
	_ = src.Close()
	_ = tmp.Close()

	res := InspectPackageFile(fh.Filename, tmpPath)
	response.OK(c, res)
}

// EditPackage updates a software package's metadata, category, icon, per-OS/arch scripts, and auto-install switches.
func (h *Handler) EditPackage(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 64)
	if err != nil || id == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的软件包 ID")
		return
	}
	var pkg Package
	if err := h.db.WithContext(c.Request.Context()).First(&pkg, "id = ?", id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			response.Fail(c, response.CodeNotFound, "未找到该软件包")
		} else {
			response.Fail(c, response.CodeInternal, err.Error())
		}
		return
	}
	var req struct {
		Name                string           `json:"name"`
		Version             string           `json:"version"`
		Category            string           `json:"category"`
		Description         string           `json:"description"`
		IconData            *string          `json:"iconData"`
		Platform            string           `json:"platform"`
		Arch                string           `json:"arch"`
		InstallPreset       string           `json:"installPreset"`
		InstallArgs         string           `json:"installArgs"`
		InstallScripts      []PlatformScript `json:"installScripts"`
		AutoInstallOnEnroll *bool            `json:"autoInstallOnEnroll"`
		AutoInstallOnOnline *bool            `json:"autoInstallOnOnline"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "请求参数无效")
		return
	}
	if name := strings.TrimSpace(req.Name); name != "" {
		pkg.Name = name
	}
	pkg.Version = strings.TrimSpace(req.Version)
	if cat := strings.TrimSpace(req.Category); cat != "" {
		pkg.Category = cat
	}
	pkg.Description = strings.TrimSpace(req.Description)
	if req.IconData != nil {
		pkg.IconData = strings.TrimSpace(*req.IconData)
	}
	if strings.TrimSpace(req.Platform) != "" {
		pkg.Platform = normalizePlatform(req.Platform)
	}
	if strings.TrimSpace(req.Arch) != "" {
		pkg.Arch = normalizeArch(req.Arch)
	}
	if strings.TrimSpace(req.InstallPreset) != "" {
		pkg.InstallPreset = strings.TrimSpace(req.InstallPreset)
	}
	pkg.InstallArgs = strings.TrimSpace(req.InstallArgs)
	if req.InstallScripts != nil {
		raw, _ := json.Marshal(req.InstallScripts)
		pkg.InstallScriptsJSON = string(raw)
	}
	if req.AutoInstallOnEnroll != nil {
		pkg.AutoInstallOnEnroll = *req.AutoInstallOnEnroll
	}
	if req.AutoInstallOnOnline != nil {
		pkg.AutoInstallOnOnline = *req.AutoInstallOnOnline
	}
	if err := h.db.WithContext(c.Request.Context()).Save(&pkg).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	h.hydratePackageFull(c.Request.Context(), &pkg)
	response.OK(c, pkg)
}

// CreatePackage uploads a software installer (or registers a script-only package) and saves its metadata.
func (h *Handler) CreatePackage(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxPackageUploadBytes+1024*1024)
	if err := c.Request.ParseMultipartForm(32 << 20); err != nil {
		response.Fail(c, response.CodeBadRequest, "上传内容过大或表单无效")
		return
	}
	scriptsRaw := strings.TrimSpace(c.PostForm("installScripts"))
	var scripts []PlatformScript
	if scriptsRaw != "" {
		_ = json.Unmarshal([]byte(scriptsRaw), &scripts)
	}

	fh, fileErr := c.FormFile("file")
	if (fileErr != nil || fh == nil) && len(scripts) == 0 {
		response.Fail(c, response.CodeBadRequest, "请选择安装包文件，或配置至少一条自定义安装脚本")
		return
	}

	var filename, storageName, shaHex string
	var written int64
	var inspected InspectResult

	if fh != nil {
		if fh.Size <= 0 || fh.Size > maxPackageUploadBytes {
			response.Fail(c, response.CodeBadRequest, "软件包大小须在 1 B 到 512 MiB 之间")
			return
		}
		filename = sanitizeFilename(fh.Filename)
		var err error
		storageName, err = randomHex(16)
		if err != nil {
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
		root, err := h.root(true)
		if err != nil {
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
		defer root.Close()

		src, err := fh.Open()
		if err != nil {
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
		defer src.Close()

		dst, err := root.OpenFile(storageName, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0600)
		if err != nil {
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
		hasher := sha256.New()
		var copyErr error
		written, copyErr = io.Copy(io.MultiWriter(dst, hasher), src)
		closeErr := dst.Close()
		if copyErr != nil || closeErr != nil {
			_ = root.Remove(storageName)
			response.Fail(c, response.CodeInternal, "保存软件包失败")
			return
		}
		shaHex = hex.EncodeToString(hasher.Sum(nil))
		inspected = InspectPackageFile(fh.Filename, filepath.Join(h.dir, storageName))
	} else {
		filename = "script-only"
		inspected = InspectResult{Platform: "all", Arch: "all", InstallPreset: "custom", Category: "运维脚本"}
	}

	name := strings.TrimSpace(c.PostForm("name"))
	if name == "" {
		name = inspected.Name
	}
	if name == "" {
		name = filename
	}
	version := strings.TrimSpace(c.PostForm("version"))
	if version == "" {
		version = inspected.Version
	}
	category := strings.TrimSpace(c.PostForm("category"))
	if category == "" {
		category = inspected.Category
	}
	if category == "" {
		category = "系统工具"
	}
	description := strings.TrimSpace(c.PostForm("description"))
	if description == "" {
		description = inspected.Description
	}
	iconData := strings.TrimSpace(c.PostForm("iconData"))
	if iconData == "" {
		iconData = inspected.IconData
	}
	platform := strings.TrimSpace(c.PostForm("platform"))
	if platform == "" {
		platform = inspected.Platform
	}
	platform = normalizePlatform(platform)
	arch := strings.TrimSpace(c.PostForm("arch"))
	if arch == "" {
		arch = inspected.Arch
	}
	arch = normalizeArch(arch)
	preset := inferPreset(filename, c.PostForm("installPreset"))
	if preset == "custom" && inspected.InstallPreset != "" {
		preset = inspected.InstallPreset
	}
	installArgs := strings.TrimSpace(c.PostForm("installArgs"))
	autoEnroll := strings.EqualFold(strings.TrimSpace(c.PostForm("autoInstallOnEnroll")), "true")
	autoOnline := strings.EqualFold(strings.TrimSpace(c.PostForm("autoInstallOnOnline")), "true")

	createdBy := ""
	if claims, ok := middleware.CurrentClaims(c); ok && claims != nil {
		createdBy = claims.Username
	}
	scriptsJSON := ""
	if len(scripts) > 0 {
		raw, _ := json.Marshal(scripts)
		scriptsJSON = string(raw)
	}
	pkg := Package{
		Name:                name,
		Version:             version,
		Category:            category,
		Description:         description,
		IconData:            iconData,
		Platform:            platform,
		Arch:                arch,
		Filename:            filename,
		Size:                written,
		SHA256:              shaHex,
		InstallPreset:       preset,
		InstallArgs:         installArgs,
		InstallScriptsJSON:  scriptsJSON,
		AutoInstallOnEnroll: autoEnroll,
		AutoInstallOnOnline: autoOnline,
		StorageName:         storageName,
		CreatedBy:           createdBy,
	}
	if err := h.db.WithContext(c.Request.Context()).Create(&pkg).Error; err != nil {
		if storageName != "" {
			if root, rerr := h.root(false); rerr == nil {
				_ = root.Remove(storageName)
				_ = root.Close()
			}
		}
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	if storageName != "" {
		art := Artifact{
			PackageID:     pkg.ID,
			Platform:      pkg.Platform,
			Arch:          pkg.Arch,
			Version:       pkg.Version,
			Filename:      pkg.Filename,
			Size:          pkg.Size,
			SHA256:        pkg.SHA256,
			InstallPreset: pkg.InstallPreset,
			InstallArgs:   pkg.InstallArgs,
			StorageName:   pkg.StorageName,
		}
		_ = h.db.WithContext(c.Request.Context()).Create(&art).Error
	}
	h.hydratePackageFull(c.Request.Context(), &pkg)
	response.OK(c, pkg)
}

// CreatePackageFromServerFile registers a software package directly from a file in Server File Manager.
func (h *Handler) CreatePackageFromServerFile(c *gin.Context) {
	if h.fileSource == nil {
		response.Fail(c, response.CodeInternal, "服务端文件库未就绪")
		return
	}
	var req struct {
		ServerFilePath string `json:"serverFilePath" binding:"required"`
		Name           string `json:"name"`
		Version        string `json:"version"`
		Platform       string `json:"platform"`
		Arch           string `json:"arch"`
		InstallPreset  string `json:"installPreset"`
		InstallArgs    string `json:"installArgs"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "请选择服务端文件")
		return
	}
	rc, size, origName, err := h.fileSource(c.Request.Context(), req.ServerFilePath)
	if err != nil {
		response.Fail(c, response.CodeNotFound, err.Error())
		return
	}
	defer rc.Close()

	if size > maxPackageUploadBytes {
		response.Fail(c, response.CodeBadRequest, "软件包大小须小于或等于 512 MiB")
		return
	}

	filename := sanitizeFilename(origName)

	storageName, err := randomHex(16)
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	root, err := h.root(true)
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	defer root.Close()

	dst, err := root.OpenFile(storageName, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0600)
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	hasher := sha256.New()
	written, copyErr := io.Copy(io.MultiWriter(dst, hasher), io.LimitReader(rc, maxPackageUploadBytes+1))
	closeErr := dst.Close()
	if copyErr != nil || closeErr != nil || written <= 0 || written > maxPackageUploadBytes {
		_ = root.Remove(storageName)
		response.Fail(c, response.CodeBadRequest, "读取或保存服务端文件失败")
		return
	}

	inspected := InspectPackageFile(filename, filepath.Join(h.dir, storageName))
	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = inspected.Name
	}
	if name == "" {
		name = filename
	}
	version := strings.TrimSpace(req.Version)
	if version == "" {
		version = inspected.Version
	}
	platform := normalizePlatform(req.Platform)
	if strings.TrimSpace(req.Platform) == "" {
		platform = inspected.Platform
	}
	arch := normalizeArch(req.Arch)
	if strings.TrimSpace(req.Arch) == "" {
		arch = inspected.Arch
	}
	preset := strings.TrimSpace(req.InstallPreset)
	if preset == "" {
		preset = inspected.InstallPreset
	}
	preset = inferPreset(filename, preset)
	category := inspected.Category
	if category == "" {
		category = inferCategory(name, filename)
	}

	createdBy := ""
	if claims, ok := middleware.CurrentClaims(c); ok && claims != nil {
		createdBy = claims.Username
	}
	pkg := Package{
		Name:          name,
		Version:       version,
		Category:      category,
		Description:   inspected.Description,
		IconData:      inspected.IconData,
		Platform:      platform,
		Arch:          arch,
		Filename:      filename,
		Size:          written,
		SHA256:        hex.EncodeToString(hasher.Sum(nil)),
		InstallPreset: preset,
		InstallArgs:   strings.TrimSpace(req.InstallArgs),
		StorageName:   storageName,
		CreatedBy:     createdBy,
	}
	if err := h.db.WithContext(c.Request.Context()).Create(&pkg).Error; err != nil {
		_ = root.Remove(storageName)
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	art := Artifact{
		PackageID:     pkg.ID,
		Platform:      pkg.Platform,
		Arch:          pkg.Arch,
		Version:       pkg.Version,
		Filename:      pkg.Filename,
		Size:          pkg.Size,
		SHA256:        pkg.SHA256,
		InstallPreset: pkg.InstallPreset,
		InstallArgs:   pkg.InstallArgs,
		StorageName:   pkg.StorageName,
	}
	_ = h.db.WithContext(c.Request.Context()).Create(&art).Error
	h.hydratePackageFull(c.Request.Context(), &pkg)
	response.OK(c, pkg)
}

// ReinspectPackage re-runs package inspection (metadata + icon extraction) on an existing stored file.
func (h *Handler) ReinspectPackage(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 64)
	if err != nil || id == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的软件包 ID")
		return
	}
	var pkg Package
	if err := h.db.WithContext(c.Request.Context()).First(&pkg, "id = ?", id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			response.Fail(c, response.CodeNotFound, "未找到该软件包")
		} else {
			response.Fail(c, response.CodeInternal, err.Error())
		}
		return
	}
	if pkg.StorageName == "" {
		response.Fail(c, response.CodeBadRequest, "纯脚本软件无关联安装包，无法重新解析")
		return
	}
	fullPath := filepath.Join(h.dir, pkg.StorageName)
	if _, err := os.Stat(fullPath); err != nil {
		response.Fail(c, response.CodeNotFound, "安装包文件不存在")
		return
	}
	res := InspectPackageFile(pkg.Filename, fullPath)
	updates := map[string]any{
		"platform":       res.Platform,
		"arch":           res.Arch,
		"install_preset": inferPreset(pkg.Filename, res.InstallPreset),
	}
	if res.Name != "" {
		updates["name"] = res.Name
	}
	if res.Version != "" {
		updates["version"] = res.Version
	}
	if res.Category != "" {
		updates["category"] = res.Category
	}
	if res.Description != "" {
		updates["description"] = res.Description
	}
	if res.IconData != "" {
		updates["icon_data"] = res.IconData
	}
	if err := h.db.WithContext(c.Request.Context()).Model(&Package{}).Where("id = ?", id).Updates(updates).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	_ = h.db.WithContext(c.Request.Context()).First(&pkg, "id = ?", id).Error
	h.hydratePackageFull(c.Request.Context(), &pkg)
	response.OK(c, pkg)
}

// DeletePackage removes a software package and its stored file.
func (h *Handler) DeletePackage(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 64)
	if err != nil || id == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的软件包 ID")
		return
	}
	var pkg Package
	if err := h.db.WithContext(c.Request.Context()).First(&pkg, "id = ?", id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			response.Fail(c, response.CodeNotFound, "未找到该软件包")
		} else {
			response.Fail(c, response.CodeInternal, err.Error())
		}
		return
	}
	if err := h.db.WithContext(c.Request.Context()).Delete(&Package{}, "id = ?", id).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	if root, err := h.root(false); err == nil {
		_ = root.Remove(pkg.StorageName)
		_ = root.Close()
	}
	response.OK(c, gin.H{"id": id})
}

// AgentDownload streams a software package to a managed device when signed with a valid HMAC token.
func (h *Handler) AgentDownload(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 64)
	if err != nil || id == 0 {
		c.AbortWithStatus(http.StatusNotFound)
		return
	}
	exp, err := strconv.ParseInt(c.Query("exp"), 10, 64)
	if err != nil || !h.verifyDownload(id, exp, c.Query("sig")) {
		c.AbortWithStatus(http.StatusForbidden)
		return
	}
	var pkg Package
	if err := h.db.WithContext(c.Request.Context()).First(&pkg, "id = ?", id).Error; err != nil {
		c.AbortWithStatus(http.StatusNotFound)
		return
	}
	root, err := h.root(false)
	if err != nil {
		c.AbortWithStatus(http.StatusNotFound)
		return
	}
	defer root.Close()
	f, err := root.Open(pkg.StorageName)
	if err != nil {
		c.AbortWithStatus(http.StatusNotFound)
		return
	}
	defer f.Close()
	c.Header("Content-Type", "application/octet-stream")
	c.Header("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, pkg.Filename))
	http.ServeContent(c.Writer, c.Request, pkg.Filename, pkg.CreatedAt, f)
}

type deployReq struct {
	RetryTaskID   uint64   `json:"retryTaskId"`
	PackageID     uint64   `json:"packageId"`
	DeviceIDs     []uint64 `json:"deviceIds"`
	InstallArgs   string   `json:"installArgs"`
	CustomCommand string   `json:"customCommand"`
	TimeoutSec    int      `json:"timeoutSec"`
	ServerBaseURL string   `json:"serverBaseUrl"`
}

func resolveServerBaseURL(c *gin.Context, override string) string {
	trimmed := strings.TrimRight(strings.TrimSpace(override), "/")
	if trimmed != "" && (strings.HasPrefix(trimmed, "http://") || strings.HasPrefix(trimmed, "https://")) {
		return trimmed
	}
	scheme := "http"
	if c.Request.TLS != nil || strings.EqualFold(c.GetHeader("X-Forwarded-Proto"), "https") {
		scheme = "https"
	}
	host := strings.TrimSpace(c.GetHeader("X-Forwarded-Host"))
	if host == "" {
		host = c.Request.Host
	}
	return fmt.Sprintf("%s://%s", scheme, host)
}

func isWindowsDevice(dev ops.OpsDevice) bool {
	return devicePlatform(dev) == "windows"
}

func buildInstallCommand(pkg Package, downloadURL string, isWin bool, argsOverride, customCmd string) string {
	args := strings.TrimSpace(argsOverride)
	if args == "" {
		args = strings.TrimSpace(pkg.InstallArgs)
	}
	custom := strings.TrimSpace(customCmd)

	if isWin {
		var installCmd string
		switch {
		case custom != "":
			installCmd = strings.ReplaceAll(custom, "{file}", "$tmp")
		case pkg.InstallPreset == "msi":
			if args == "" {
				args = "/qn /norestart"
			}
			installCmd = fmt.Sprintf(`$p = Start-Process msiexec.exe -ArgumentList ('/i', ('"' + $tmp + '"'), '%s') -Wait -PassThru; exit $p.ExitCode`, strings.ReplaceAll(args, "'", "''"))
		case pkg.InstallPreset == "exe_inno":
			if args == "" {
				args = "/VERYSILENT /NORESTART"
			}
			installCmd = fmt.Sprintf(`$p = Start-Process -FilePath $tmp -ArgumentList '%s' -Wait -PassThru; exit $p.ExitCode`, strings.ReplaceAll(args, "'", "''"))
		case pkg.InstallPreset == "exe_nsis":
			if args == "" {
				args = "/S"
			}
			installCmd = fmt.Sprintf(`$p = Start-Process -FilePath $tmp -ArgumentList '%s' -Wait -PassThru; exit $p.ExitCode`, strings.ReplaceAll(args, "'", "''"))
		default:
			if args == "" {
				installCmd = `$p = Start-Process -FilePath $tmp -Wait -PassThru; exit $p.ExitCode`
			} else {
				installCmd = fmt.Sprintf(`$p = Start-Process -FilePath $tmp -ArgumentList '%s' -Wait -PassThru; exit $p.ExitCode`, strings.ReplaceAll(args, "'", "''"))
			}
		}
		return fmt.Sprintf(
			`powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; [System.Net.ServicePointManager]::ServerCertificateValidationCallback={$true}; $tmp=Join-Path $env:TEMP ('ao-%d-%s'); try { Invoke-WebRequest -UseBasicParsing -Uri '%s' -OutFile $tmp; $h=(Get-FileHash -Algorithm SHA256 $tmp).Hash.ToLower(); if ($h -ne '%s') { Write-Error ('SHA256 mismatch: ' + $h); exit 2 }; %s } finally { Remove-Item -Force -ErrorAction SilentlyContinue $tmp }"`,
			pkg.ID, pkg.Filename, downloadURL, strings.ToLower(pkg.SHA256), installCmd,
		)
	}

	var installCmd string
	switch {
	case custom != "":
		installCmd = strings.ReplaceAll(custom, "{file}", `"$tmp"`)
	case pkg.InstallPreset == "deb":
		if args == "" {
			args = "--force-confdef --force-confold"
		}
		installCmd = fmt.Sprintf(`if [ "$(id -u)" -eq 0 ]; then dpkg -i %s "$tmp"; else sudo -n dpkg -i %s "$tmp"; fi`, args, args)
	case pkg.InstallPreset == "rpm":
		if args == "" {
			args = "-Uvh"
		}
		installCmd = fmt.Sprintf(`if [ "$(id -u)" -eq 0 ]; then rpm %s "$tmp"; else sudo -n rpm %s "$tmp"; fi`, args, args)
	case pkg.InstallPreset == "shell":
		installCmd = fmt.Sprintf(`chmod +x "$tmp" && bash "$tmp" %s`, args)
	default:
		installCmd = fmt.Sprintf(`chmod +x "$tmp" && "$tmp" %s`, args)
	}

	return fmt.Sprintf(
		`tmp="/tmp/ao-%d-%s"; trap 'rm -f "$tmp"' EXIT; (curl -fsSLk '%s' -o "$tmp" || wget -qO "$tmp" --no-check-certificate '%s') && got=$(sha256sum "$tmp" 2>/dev/null | awk '{print $1}' || shasum -a 256 "$tmp" | awk '{print $1}') && [ "$got" = "%s" ] && %s`,
		pkg.ID, pkg.Filename, downloadURL, downloadURL, strings.ToLower(pkg.SHA256), installCmd,
	)
}

func devicePlatform(dev ops.OpsDevice) string {
	return normalizePlatform(dev.OsName)
}

func deviceArch(dev ops.OpsDevice) string {
	return normalizeArch(dev.Architecture)
}

func packageMatchesDevice(pkg Package, dev ops.OpsDevice) bool {
	pPlat := normalizePlatform(pkg.Platform)
	dPlat := devicePlatform(dev)
	if pPlat != "all" && dPlat != "all" && pPlat != dPlat {
		return false
	}
	pArch := normalizeArch(pkg.Arch)
	dArch := deviceArch(dev)
	if pArch != "all" && dArch != "all" && pArch != dArch {
		return false
	}
	return true
}

func matchPlatformScript(scripts []PlatformScript, plat, arch string) *PlatformScript {
	for i := range scripts {
		if !scripts[i].hasAnyHook() {
			continue
		}
		if normalizePlatform(scripts[i].Platform) == plat && normalizeArch(scripts[i].Arch) == arch {
			return &scripts[i]
		}
	}
	for i := range scripts {
		if !scripts[i].hasAnyHook() {
			continue
		}
		if normalizePlatform(scripts[i].Platform) == plat && normalizeArch(scripts[i].Arch) == "all" {
			return &scripts[i]
		}
	}
	for i := range scripts {
		if !scripts[i].hasAnyHook() {
			continue
		}
		if normalizePlatform(scripts[i].Platform) == "all" && normalizeArch(scripts[i].Arch) == "all" {
			return &scripts[i]
		}
	}
	return nil
}

func buildDefaultInstallStep(pkg Package, isWin bool, argsOverride string) string {
	args := strings.TrimSpace(argsOverride)
	if args == "" {
		args = strings.TrimSpace(pkg.InstallArgs)
	}
	if isWin {
		switch pkg.InstallPreset {
		case "msi":
			if args == "" {
				args = "/qn /norestart"
			}
			return fmt.Sprintf(`$p = Start-Process msiexec.exe -ArgumentList ('/i', ('"' + $tmp + '"'), '%s') -Wait -PassThru; if ($p.ExitCode -ne 0) { exit $p.ExitCode }`, strings.ReplaceAll(args, "'", "''"))
		case "exe_inno":
			if args == "" {
				args = "/VERYSILENT /NORESTART"
			}
			return fmt.Sprintf(`$p = Start-Process -FilePath $tmp -ArgumentList '%s' -Wait -PassThru; if ($p.ExitCode -ne 0) { exit $p.ExitCode }`, strings.ReplaceAll(args, "'", "''"))
		case "exe_nsis":
			if args == "" {
				args = "/S"
			}
			return fmt.Sprintf(`$p = Start-Process -FilePath $tmp -ArgumentList '%s' -Wait -PassThru; if ($p.ExitCode -ne 0) { exit $p.ExitCode }`, strings.ReplaceAll(args, "'", "''"))
		default:
			if args == "" {
				return `$p = Start-Process -FilePath $tmp -Wait -PassThru; if ($p.ExitCode -ne 0) { exit $p.ExitCode }`
			}
			return fmt.Sprintf(`$p = Start-Process -FilePath $tmp -ArgumentList '%s' -Wait -PassThru; if ($p.ExitCode -ne 0) { exit $p.ExitCode }`, strings.ReplaceAll(args, "'", "''"))
		}
	}
	switch pkg.InstallPreset {
	case "deb":
		if args == "" {
			args = "--force-confdef --force-confold"
		}
		return fmt.Sprintf(`if [ "$(id -u)" -eq 0 ]; then dpkg -i %s "$tmp"; else sudo -n dpkg -i %s "$tmp"; fi`, args, args)
	case "rpm":
		if args == "" {
			args = "-Uvh"
		}
		return fmt.Sprintf(`if [ "$(id -u)" -eq 0 ]; then rpm %s "$tmp"; else sudo -n rpm %s "$tmp"; fi`, args, args)
	case "shell":
		return fmt.Sprintf(`chmod +x "$tmp" && bash "$tmp" %s`, args)
	default:
		return fmt.Sprintf(`chmod +x "$tmp" && "$tmp" %s`, args)
	}
}

func composeLifecycleBody(pkg Package, isWin bool, matched *PlatformScript, argsOverride, customCmd string) string {
	fileVar := `"$tmp"`
	sep := "\n"
	if isWin {
		fileVar = "$tmp"
		sep = "; "
	}
	sub := func(raw string) string {
		return strings.ReplaceAll(strings.TrimSpace(raw), "{file}", fileVar)
	}

	var stages []string
	if matched != nil && strings.TrimSpace(matched.Prepare) != "" {
		stages = append(stages, sub(matched.Prepare))
	}
	if matched != nil && strings.TrimSpace(matched.PreInstall) != "" {
		stages = append(stages, sub(matched.PreInstall))
	}

	mainInstall := strings.TrimSpace(customCmd)
	if mainInstall == "" && matched != nil && strings.TrimSpace(matched.Script) != "" {
		mainInstall = matched.Script
	}
	if mainInstall != "" {
		stages = append(stages, sub(mainInstall))
	} else if pkg.StorageName != "" {
		stages = append(stages, buildDefaultInstallStep(pkg, isWin, argsOverride))
	}

	if matched != nil && strings.TrimSpace(matched.PostInstall) != "" {
		stages = append(stages, sub(matched.PostInstall))
	}
	if matched != nil && strings.TrimSpace(matched.Verify) != "" {
		stages = append(stages, sub(matched.Verify))
	}
	return strings.Join(stages, sep)
}

func encodePowerShellCommand(script string) string {
	b64 := base64.StdEncoding.EncodeToString(encodeUTF16LE(script))
	return "powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand " + b64
}

func buildDeviceInstallCommand(pkg Package, dev ops.OpsDevice, downloadURL, argsOverride, customCmd string) string {
	pkg.hydrateScripts()
	isWin := isWindowsDevice(dev)
	matched := matchPlatformScript(pkg.InstallScripts, devicePlatform(dev), deviceArch(dev))
	body := composeLifecycleBody(pkg, isWin, matched, argsOverride, customCmd)

	// Pure script-only package (no binary file to download).
	if pkg.StorageName == "" {
		if isWin {
			return encodePowerShellCommand("$ErrorActionPreference='Stop'; " + body)
		}
		return "set -e\nif [ \"$(id -u)\" -eq 0 ]; then sudo() { \"$@\"; }; fi\n" + body
	}
	if isWin {
		psScript := fmt.Sprintf(
			"$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [System.Net.ServicePointManager]::ServerCertificateValidationCallback={$true}; $tmp=Join-Path $env:TEMP ('ao-%d-%s'); try { Invoke-WebRequest -UseBasicParsing -Uri '%s' -OutFile $tmp; $h=(Get-FileHash -Algorithm SHA256 $tmp).Hash.ToLower(); if ($h -ne '%s') { Write-Error ('SHA256 mismatch: ' + $h); exit 2 }; %s } finally { Remove-Item -Force -ErrorAction SilentlyContinue $tmp }",
			pkg.ID, strings.ReplaceAll(pkg.Filename, "'", "''"), strings.ReplaceAll(downloadURL, "'", "''"), strings.ToLower(pkg.SHA256), body,
		)
		return encodePowerShellCommand(psScript)
	}
	return fmt.Sprintf(
		"set -e\nif [ \"$(id -u)\" -eq 0 ]; then sudo() { \"$@\"; }; fi\ntmp=\"/tmp/ao-%d-%s\"\ntrap 'rm -f \"$tmp\"' EXIT\n(curl -fsSLk '%s' -o \"$tmp\" || wget -qO \"$tmp\" --no-check-certificate '%s')\ngot=$(sha256sum \"$tmp\" 2>/dev/null | awk '{print $1}' || shasum -a 256 \"$tmp\" | awk '{print $1}')\n[ \"$got\" = \"%s\" ]\n%s",
		pkg.ID, pkg.Filename, downloadURL, downloadURL, strings.ToLower(pkg.SHA256), body,
	)
}

func redactSigInCommand(raw string) string {
	idx := strings.Index(raw, "sig=")
	for idx >= 0 {
		end := idx + 4
		for end < len(raw) && ((raw[end] >= '0' && raw[end] <= '9') || (raw[end] >= 'a' && raw[end] <= 'f') || (raw[end] >= 'A' && raw[end] <= 'F')) {
			end++
		}
		raw = raw[:idx+4] + "***" + raw[end:]
		next := strings.Index(raw[idx+7:], "sig=")
		if next < 0 {
			break
		}
		idx = idx + 7 + next
	}
	return raw
}

func buildReadableInstallCommand(pkg Package, dev ops.OpsDevice, downloadURL, argsOverride, customCmd string) string {
	pkg.hydrateScripts()
	isWin := isWindowsDevice(dev)
	matched := matchPlatformScript(pkg.InstallScripts, devicePlatform(dev), deviceArch(dev))
	body := composeLifecycleBody(pkg, isWin, matched, argsOverride, customCmd)
	safeURL := redactSigInCommand(downloadURL)
	if pkg.StorageName == "" {
		if isWin {
			return "$ErrorActionPreference='Stop';\n" + body
		}
		return "set -e\nif [ \"$(id -u)\" -eq 0 ]; then sudo() { \"$@\"; }; fi\n" + body
	}
	if isWin {
		return fmt.Sprintf(
			"$ErrorActionPreference='Stop'\n$tmp = Join-Path $env:TEMP 'ao-%d-%s'\nInvoke-WebRequest -UseBasicParsing -Uri '%s' -OutFile $tmp\n# SHA256 verify (%s)\n%s",
			pkg.ID, pkg.Filename, safeURL, strings.ToLower(pkg.SHA256[:min(12, len(pkg.SHA256))]), body,
		)
	}
	return fmt.Sprintf(
		"set -e\nif [ \"$(id -u)\" -eq 0 ]; then sudo() { \"$@\"; }; fi\ntmp=\"/tmp/ao-%d-%s\"\ntrap 'rm -f \"$tmp\"' EXIT\n(curl -fsSLk '%s' -o \"$tmp\" || wget -qO \"$tmp\" --no-check-certificate '%s')\ngot=$(sha256sum \"$tmp\" | awk '{print $1}')\n[ \"$got\" = \"%s\" ]\n%s",
		pkg.ID, pkg.Filename, safeURL, safeURL, strings.ToLower(pkg.SHA256), body,
	)
}

func deploymentMismatch(pkg Package, dev ops.OpsDevice, customCmd string) (string, string) {
	platform, arch := devicePlatform(dev), deviceArch(dev)
	if strings.TrimSpace(customCmd) != "" || matchPlatformScript(pkg.InstallScripts, platform, arch) != nil {
		return "", ""
	}
	if len(pkg.Artifacts) > 0 {
		if selectBestArtifact(pkg.Artifacts, platform, arch) == nil {
			return "no_matching_artifact", fmt.Sprintf("应用「%s」未包含适配 %s/%s 的安装包", pkg.Name, platform, arch)
		}
		return "", ""
	}
	if !packageMatchesDevice(pkg, dev) {
		pkgPlatform, pkgArch := normalizePlatform(pkg.Platform), normalizeArch(pkg.Arch)
		code := "platform_mismatch"
		if pkgPlatform == "all" || pkgPlatform == platform {
			code = "arch_mismatch"
		}
		return code, fmt.Sprintf("软件包不兼容当前设备（软件包：%s/%s，目标设备：%s/%s）", pkgPlatform, pkgArch, platform, arch)
	}
	return "", ""
}

func (h *Handler) executeForDevice(ctx context.Context, pkg Package, dev ops.OpsDevice, baseURL, installArgs, customCmd string, timeoutSec int) TaskItem {
	h.hydratePackageFull(ctx, &pkg)
	devPlat := devicePlatform(dev)
	devArch := deviceArch(dev)
	if code, message := deploymentMismatch(pkg, dev, customCmd); code != "" {
		return TaskItem{PackageID: pkg.ID, DeviceID: dev.ID, DeviceName: dev.Name,
			Status: "failed", Code: code, Message: message, ExitCode: -1}
	}

	execPkg := pkg
	selectedArt := selectBestArtifact(pkg.Artifacts, devPlat, devArch)
	if selectedArt != nil {
		execPkg.Platform = selectedArt.Platform
		execPkg.Arch = selectedArt.Arch
		execPkg.Version = selectedArt.Version
		execPkg.Filename = selectedArt.Filename
		execPkg.Size = selectedArt.Size
		execPkg.SHA256 = selectedArt.SHA256
		execPkg.InstallPreset = selectedArt.InstallPreset
		if strings.TrimSpace(selectedArt.InstallArgs) != "" {
			execPkg.InstallArgs = selectedArt.InstallArgs
		}
		execPkg.StorageName = selectedArt.StorageName
	} else if len(pkg.Artifacts) > 0 {
		execPkg.StorageName = ""
	}

	effectiveBaseURL := strings.TrimSpace(baseURL)
	if h.tunnel != nil {
		if agentBase := strings.TrimSpace(h.tunnel.AgentBaseURL(dev.ID)); agentBase != "" {
			effectiveBaseURL = agentBase
		}
	}
	effectiveBaseURL = strings.TrimRight(effectiveBaseURL, "/")

	exp := time.Now().Add(20 * time.Minute).Unix()
	var downloadURL string
	if selectedArt != nil {
		sig := h.signArtifactDownload(selectedArt.ID, exp)
		downloadURL = fmt.Sprintf("%s/admin/opsSoftware/artifacts/%d/agent-download?exp=%d&sig=%s", effectiveBaseURL, selectedArt.ID, exp, sig)
	} else {
		sig := h.signDownload(pkg.ID, exp)
		downloadURL = fmt.Sprintf("%s/admin/opsSoftware/packages/%d/agent-download?exp=%d&sig=%s", effectiveBaseURL, pkg.ID, exp, sig)
	}
	cmd := buildDeviceInstallCommand(execPkg, dev, downloadURL, installArgs, customCmd)
	readableCmd := buildReadableInstallCommand(execPkg, dev, downloadURL, installArgs, customCmd)
	payloadRaw, _ := json.Marshal(map[string]any{
		"command":    cmd,
		"timeoutSec": timeoutSec,
	})
	rpcCtx, cancel := context.WithTimeout(ctx, time.Duration(timeoutSec+10)*time.Second)
	resp, err := h.tunnel.SendRPC(rpcCtx, dev.ID, agentproto.Frame{
		Type:    agentproto.FrameExecCommand,
		Payload: payloadRaw,
	})
	cancel()
	if err != nil {
		return TaskItem{
			PackageID:  pkg.ID,
			DeviceID:   dev.ID,
			DeviceName: dev.Name,
			Status:     "failed",
			Stage:      "failed",
			Progress:   100,
			OK:         false,
			Code:       "rpc_failed",
			Message:    err.Error(),
			Command:    readableCmd,
			ExitCode:   -1,
		}
	}
	var out struct {
		ExitCode   *int   `json:"exitCode"`
		Stdout     string `json:"stdout"`
		Stderr     string `json:"stderr"`
		TimedOut   bool   `json:"timedOut"`
		DurationMs int64  `json:"durationMs"`
		Error      string `json:"error"`
	}
	parseErr := json.Unmarshal(resp.Payload, &out)
	exitCode := -1
	if out.ExitCode != nil {
		exitCode = *out.ExitCode
	}
	ok := parseErr == nil && resp.Error == "" && !out.TimedOut && out.Error == "" && exitCode == 0
	status := "succeeded"
	code := "ok"
	msg := fmt.Sprintf("安装成功（耗时 %d ms）", out.DurationMs)
	if !ok {
		status = "failed"
		if out.TimedOut {
			code = "timeout"
			msg = fmt.Sprintf("安装超时（>%ds）", timeoutSec)
		} else if resp.Error != "" || out.Error != "" {
			code = "exec_error"
			msg = strings.TrimSpace(out.Error)
			if msg == "" {
				msg = strings.TrimSpace(resp.Error)
			}
			if msg == "" {
				msg = "执行失败"
			}
		} else if parseErr != nil || out.ExitCode == nil {
			code = "invalid_receipt"
			msg = "无法读取终端安装回执"
		} else if exitCode != 0 {
			code = "nonzero_exit"
			msg = fmt.Sprintf("退出码 %d", exitCode)
			combined := strings.ToLower(out.Stderr + "\n" + out.Stdout)
			if strings.Contains(combined, "sudo: a password is required") || strings.Contains(combined, "sudo: 需要密码") {
				code = "permission_denied"
				msg = "权限不足：客户端未以 root 系统服务运行，无法免密执行安装命令"
			}
		}
	}
	return TaskItem{
		PackageID:  pkg.ID,
		DeviceID:   dev.ID,
		DeviceName: dev.Name,
		Status:     status,
		Stage:      status,
		Progress:   100,
		OK:         ok,
		Code:       code,
		Message:    msg,
		Command:    readableCmd,
		ExitCode:   exitCode,
		Stdout:     out.Stdout,
		Stderr:     out.Stderr,
		DurationMs: out.DurationMs,
	}
}

// OnDeviceEnrolled queues all matching AutoInstallOnEnroll packages for a newly registered device.
func (h *Handler) OnDeviceEnrolled(ctx context.Context, deviceID uint64) {
	if h == nil || h.db == nil || deviceID == 0 {
		return
	}
	var dev ops.OpsDevice
	if err := h.db.WithContext(ctx).First(&dev, deviceID).Error; err != nil {
		return
	}
	var pkgs []Package
	if err := h.db.WithContext(ctx).Where("auto_install_on_enroll = ?", true).Find(&pkgs).Error; err != nil {
		return
	}
	baseURL := h.getLastBaseURL()
	for _, pkg := range pkgs {
		if !packageMatchesDevice(pkg, dev) {
			continue
		}
		h.enqueueAutoInstall(ctx, pkg, dev, baseURL, "auto-enroll")
	}
}

// OnDeviceOnline executes queued TaskItems and any matching AutoInstallOnOnline packages not yet succeeded on this device.
func (h *Handler) OnDeviceOnline(ctx context.Context, deviceID uint64) {
	if h == nil || h.db == nil || h.tunnel == nil || deviceID == 0 {
		return
	}
	var dev ops.OpsDevice
	if err := h.db.WithContext(ctx).First(&dev, deviceID).Error; err != nil {
		return
	}

	// 1. Auto-enqueue AutoInstallOnOnline packages not yet succeeded or queued for this device.
	var autoPkgs []Package
	if err := h.db.WithContext(ctx).Where("auto_install_on_online = ?", true).Find(&autoPkgs).Error; err == nil {
		baseURL := h.getLastBaseURL()
		for _, pkg := range autoPkgs {
			if !packageMatchesDevice(pkg, dev) {
				continue
			}
			var existingCount int64
			_ = h.db.WithContext(ctx).Model(&TaskItem{}).
				Where("package_id = ? AND device_id = ? AND status IN ?", pkg.ID, dev.ID, []string{"succeeded", "queued", "running"}).
				Count(&existingCount).Error
			if existingCount == 0 {
				h.enqueueAutoInstall(ctx, pkg, dev, baseURL, "auto-online")
			}
		}
	}

	h.drainQueuedInstalls(ctx, dev)
}

func (h *Handler) drainQueuedInstalls(ctx context.Context, dev ops.OpsDevice) {
	deviceID := dev.ID
	// 2. Drain queued TaskItems for this device.
	var queued []TaskItem
	if err := h.db.WithContext(ctx).Where("device_id = ? AND status = ?", deviceID, "queued").Order("id ASC").Find(&queued).Error; err != nil || len(queued) == 0 {
		return
	}
	for _, it := range queued {
		if !h.tunnel.HasAgentChannel(deviceID) {
			return
		}
		res := h.db.WithContext(ctx).Model(&TaskItem{}).Where("id = ? AND status = ?", it.ID, "queued").Updates(map[string]any{"status": "running", "stage": "running", "code": "running", "message": "正在执行软件安装"})
		if res.Error != nil || res.RowsAffected == 0 {
			continue
		}
		h.recomputeTaskCounts(ctx, it.TaskID)
		var pkg Package
		var task Task
		out := TaskItem{Status: "failed", ExitCode: -1, Code: "package_unavailable", Message: "软件包已删除或无法读取"}
		switch {
		case h.db.WithContext(ctx).First(&pkg, it.PackageID).Error != nil:
		case h.db.WithContext(ctx).First(&task, it.TaskID).Error != nil:
			out.Code, out.Message = "task_unavailable", "无法读取原任务"
		default:
			baseURL := it.ServerBaseURL
			if baseURL == "" {
				baseURL = h.getLastBaseURL()
			}
			timeout := task.TimeoutSec
			if timeout <= 0 {
				timeout = 180
			}
			out = h.executeForDevice(ctx, pkg, dev, baseURL, it.InstallArgs, it.CustomCommand, timeout)
		}
		h.finishTaskItem(ctx, it.ID, out)
		h.recomputeTaskCounts(ctx, it.TaskID)
	}
}

func (h *Handler) finishTaskItem(ctx context.Context, id uint64, out TaskItem) {
	err := h.db.WithContext(ctx).Model(&TaskItem{}).Where("id = ?", id).Updates(map[string]any{
		"status": out.Status, "stage": out.Status, "progress": 100,
		"ok": out.OK, "code": out.Code, "message": out.Message, "exit_code": out.ExitCode,
		"command": out.Command, "stdout": out.Stdout, "stderr": out.Stderr, "duration_ms": out.DurationMs,
	}).Error
	if err != nil {
		slog.Error("save software installation result", "taskItemId", id, "error", err)
	}
}

func (h *Handler) enqueueAutoInstall(ctx context.Context, pkg Package, dev ops.OpsDevice, baseURL, trigger string) {
	task := Task{
		PackageID:   pkg.ID,
		PackageName: pkg.Name,
		Filename:    pkg.Filename,
		Command:     fmt.Sprintf("[%s] %s", trigger, pkg.Name),
		TimeoutSec:  180,
		Total:       1,
		Queued:      1,
		Status:      "queued",
		CreatedBy:   trigger,
	}
	if err := h.db.WithContext(ctx).Create(&task).Error; err != nil {
		return
	}
	item := TaskItem{
		TaskID:        task.ID,
		PackageID:     pkg.ID,
		DeviceID:      dev.ID,
		DeviceName:    dev.Name,
		Status:        "queued",
		OK:            false,
		Code:          "queued",
		Message:       "自动安装已入队，等待设备上线执行",
		ExitCode:      -1,
		ServerBaseURL: baseURL,
	}
	_ = h.db.WithContext(ctx).Create(&item).Error
}

func summarizeTask(task *Task, items []TaskItem) {
	task.Succeeded, task.Failed, task.Queued, task.Running = 0, 0, 0, 0
	for _, it := range items {
		switch it.Status {
		case "succeeded":
			task.Succeeded++
		case "queued":
			task.Queued++
		case "running":
			task.Running++
		default:
			task.Failed++
		}
	}
	switch {
	case task.Running > 0:
		task.Status, task.FinishedAt = "running", nil
	case task.Queued > 0:
		task.Status, task.FinishedAt = "queued", nil
	default:
		task.Status = "completed"
		if task.FinishedAt == nil {
			now := time.Now()
			task.FinishedAt = &now
		}
	}
}

func (h *Handler) recomputeTaskCounts(ctx context.Context, taskID uint64) {
	h.taskCountsMu.Lock()
	defer h.taskCountsMu.Unlock()
	var items []TaskItem
	if err := h.db.WithContext(ctx).Select("status").Where("task_id = ?", taskID).Find(&items).Error; err != nil {
		slog.Error("read software task counts", "taskId", taskID, "error", err)
		return
	}
	task := Task{}
	summarizeTask(&task, items)
	if err := h.db.WithContext(ctx).Model(&Task{}).Where("id = ?", taskID).Updates(map[string]any{
		"succeeded": task.Succeeded, "failed": task.Failed, "queued": task.Queued,
		"status": task.Status, "finished_at": task.FinishedAt,
	}).Error; err != nil {
		slog.Error("save software task counts", "taskId", taskID, "error", err)
	}
}

func (h *Handler) retryRequest(c *gin.Context, taskID uint64, selected []uint64) (deployReq, bool) {
	var task Task
	db := h.db.WithContext(c.Request.Context())
	if err := db.First(&task, taskID).Error; err != nil {
		response.Fail(c, response.CodeNotFound, "未找到原下发任务")
		return deployReq{}, false
	}
	var items []TaskItem
	query := db.Where("task_id = ? AND status = ?", taskID, "failed")
	if len(selected) > 0 {
		query = query.Where("device_id IN ?", selected)
	}
	if err := query.Order("id").Find(&items).Error; err != nil {
		response.Fail(c, response.CodeInternal, "无法读取失败终端")
		return deployReq{}, false
	}
	req := deployReq{RetryTaskID: taskID, PackageID: task.PackageID, TimeoutSec: task.TimeoutSec}
	for _, item := range items {
		req.DeviceIDs = append(req.DeviceIDs, item.DeviceID)
	}
	if len(req.DeviceIDs) > 0 {
		var existing []uint64
		if err := db.Model(&ops.OpsDevice{}).Where("id IN ?", req.DeviceIDs).Pluck("id", &existing).Error; err != nil {
			response.Fail(c, response.CodeInternal, "无法读取失败终端")
			return deployReq{}, false
		}
		req.DeviceIDs = existing
		if h.scopeDevices != nil {
			req.DeviceIDs = h.scopeDevices(c, req.DeviceIDs)
		}
	}
	if c.Writer.Written() {
		return deployReq{}, false
	}
	if len(req.DeviceIDs) == 0 {
		response.Fail(c, response.CodeBadRequest, "没有可重试的失败终端")
		return deployReq{}, false
	}
	// All items in a manual deployment share the request's installation overrides.
	req.InstallArgs, req.CustomCommand = items[0].InstallArgs, items[0].CustomCommand
	req.ServerBaseURL = items[0].ServerBaseURL
	return req, true
}

// Deploy concurrently pushes a software package to online devices and queues offline devices.
func (h *Handler) Deploy(c *gin.Context) {
	var req deployReq
	if err := c.ShouldBindJSON(&req); err != nil || (req.PackageID == 0 && req.RetryTaskID == 0) {
		response.Fail(c, response.CodeBadRequest, "请选择有效的软件包")
		return
	}
	if len(req.DeviceIDs) > 100 {
		response.Fail(c, response.CodeBadRequest, "每批最多选择 100 台目标设备")
		return
	}
	if req.RetryTaskID != 0 {
		var ok bool
		req, ok = h.retryRequest(c, req.RetryTaskID, req.DeviceIDs)
		if !ok {
			return
		}
	}
	if len(req.DeviceIDs) == 0 || len(req.DeviceIDs) > 100 {
		response.Fail(c, response.CodeBadRequest, "请选择 1 到 100 台目标设备")
		return
	}
	var pkg Package
	if err := h.db.WithContext(c.Request.Context()).First(&pkg, "id = ?", req.PackageID).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			response.Fail(c, response.CodeNotFound, "未找到该软件包")
		} else {
			response.Fail(c, response.CodeInternal, err.Error())
		}
		return
	}

	seen := make(map[uint64]struct{}, len(req.DeviceIDs))
	uniqueIDs := make([]uint64, 0, len(req.DeviceIDs))
	for _, id := range req.DeviceIDs {
		if id == 0 {
			continue
		}
		if _, ok := seen[id]; !ok {
			seen[id] = struct{}{}
			uniqueIDs = append(uniqueIDs, id)
		}
	}
	if len(uniqueIDs) == 0 {
		response.Fail(c, response.CodeBadRequest, "请选择有效的目标设备")
		return
	}
	if h.scopeDevices != nil {
		allowed := h.scopeDevices(c, uniqueIDs)
		if c.Writer.Written() {
			return
		}
		if len(allowed) != len(uniqueIDs) {
			response.Fail(c, response.CodeForbidden, "部分目标终端不存在或无权操作，请刷新后重新选择")
			return
		}
	}
	h.hydratePackageFull(c.Request.Context(), &pkg)
	var devices []ops.OpsDevice
	if err := h.db.WithContext(c.Request.Context()).Where("id IN ?", uniqueIDs).Find(&devices).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	byID := make(map[uint64]ops.OpsDevice, len(devices))
	for _, d := range devices {
		byID[d.ID] = d
	}

	timeoutSec := req.TimeoutSec
	if timeoutSec <= 0 {
		timeoutSec = 180
	}
	if timeoutSec > 600 {
		timeoutSec = 600
	}

	baseURL := resolveServerBaseURL(c, req.ServerBaseURL)
	h.setLastBaseURL(baseURL)

	createdBy := ""
	if claims, ok := middleware.CurrentClaims(c); ok && claims != nil {
		createdBy = claims.Username
	}
	previewCmd := fmt.Sprintf("%s (%s)", pkg.Filename, pkg.InstallPreset)
	task := Task{
		PackageID:   pkg.ID,
		PackageName: pkg.Name,
		Filename:    pkg.Filename,
		Command:     previewCmd,
		TimeoutSec:  timeoutSec,
		Total:       len(uniqueIDs),
		Status:      "running",
		CreatedBy:   createdBy,
	}
	items := make([]TaskItem, len(uniqueIDs))
	type runJob struct {
		itemIdx int
		dev     ops.OpsDevice
	}
	var onlineJobs []runJob

	for idx, id := range uniqueIDs {
		d, exists := byID[id]
		if !exists {
			items[idx] = TaskItem{
				PackageID:   pkg.ID,
				DeviceID:    id,
				Status:      "failed",
				OK:          false,
				Code:        "not_found",
				Message:     "设备不存在",
				ExitCode:    -1,
				InstallArgs: req.InstallArgs, CustomCommand: req.CustomCommand, ServerBaseURL: baseURL,
			}
			continue
		}
		if code, message := deploymentMismatch(pkg, d, req.CustomCommand); code != "" {
			items[idx] = TaskItem{
				PackageID: pkg.ID, DeviceID: d.ID, DeviceName: d.Name, Status: "failed",
				Code: code, Message: message, ExitCode: -1, InstallArgs: req.InstallArgs,
				CustomCommand: req.CustomCommand, ServerBaseURL: baseURL,
			}
			continue
		}
		if h.tunnel == nil || !h.tunnel.HasAgentChannel(d.ID) {
			items[idx] = TaskItem{
				PackageID:     pkg.ID,
				DeviceID:      d.ID,
				DeviceName:    d.Name,
				Status:        "queued",
				OK:            false,
				Code:          "queued",
				Message:       "设备当前离线，已入队待上线后自动安装",
				ExitCode:      -1,
				InstallArgs:   req.InstallArgs,
				CustomCommand: req.CustomCommand,
				ServerBaseURL: baseURL,
			}
			continue
		}
		items[idx] = TaskItem{
			PackageID:     pkg.ID,
			DeviceID:      d.ID,
			DeviceName:    d.Name,
			Status:        "running",
			OK:            false,
			Code:          "running",
			Message:       "正在执行软件安装",
			ExitCode:      -1,
			InstallArgs:   req.InstallArgs,
			CustomCommand: req.CustomCommand,
			ServerBaseURL: baseURL,
		}
		onlineJobs = append(onlineJobs, runJob{itemIdx: idx, dev: d})
	}

	summarizeTask(&task, items)
	if err := h.db.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(&task).Error; err != nil {
			return err
		}
		for i := range items {
			items[i].TaskID = task.ID
		}
		return tx.Create(&items).Error
	}); err != nil {
		slog.Error("save software deployment", "error", err)
		response.Fail(c, response.CodeInternal, "无法保存下发任务，请重试")
		return
	}

	if h.tunnel != nil {
		for _, it := range items {
			if it.Status == "queued" && h.tunnel.HasAgentChannel(it.DeviceID) {
				go h.drainQueuedInstalls(context.Background(), byID[it.DeviceID])
			}
		}
	}

	if len(onlineJobs) == 0 {
		response.OK(c, gin.H{"task": task, "items": items})
		return
	}

	// Execute online installs asynchronously with detached context so large installers never hit HTTP proxy timeouts.
	go func(taskID uint64, p Package, jobs []runJob, persistedItems []TaskItem, bURL, args, custom string, tSec int) {
		bgCtx := context.Background()
		workers := min(64, max(16, runtime.GOMAXPROCS(0)*4))
		sem := make(chan struct{}, workers)
		var wg sync.WaitGroup
		for _, job := range jobs {
			wg.Add(1)
			go func(j runJob) {
				defer wg.Done()
				sem <- struct{}{}
				defer func() { <-sem }()
				itemID := persistedItems[j.itemIdx].ID
				packageForPreview := p
				h.hydratePackageFull(bgCtx, &packageForPreview)
				devicePlatformName, deviceArchitecture := devicePlatform(j.dev), deviceArch(j.dev)
				matchedArtifact := selectBestArtifact(packageForPreview.Artifacts, devicePlatformName, deviceArchitecture)
				previewPackage := packageForPreview
				previewURL := fmt.Sprintf("%s/admin/opsSoftware/packages/%d/agent-download?exp=0&sig=***", bURL, packageForPreview.ID)
				artifactName := packageForPreview.Filename
				if matchedArtifact != nil {
					previewPackage.Filename = matchedArtifact.Filename
					previewPackage.SHA256 = matchedArtifact.SHA256
					previewPackage.InstallPreset = matchedArtifact.InstallPreset
					previewPackage.StorageName = matchedArtifact.StorageName
					previewURL = fmt.Sprintf("%s/admin/opsSoftware/artifacts/%d/agent-download?exp=0&sig=***", bURL, matchedArtifact.ID)
					artifactName = fmt.Sprintf("%s (%s/%s)", matchedArtifact.Filename, matchedArtifact.Platform, matchedArtifact.Arch)
				}
				previewCommand := buildReadableInstallCommand(previewPackage, j.dev, previewURL, args, custom)
				startLog := fmt.Sprintf("[%s] 目标终端：%s (%s/%s)\n[%s] 匹配安装包：%s\n[%s] 正在下载、校验并执行安装命令…\n",
					time.Now().Format("15:04:05"), j.dev.Name, devicePlatformName, deviceArchitecture,
					time.Now().Format("15:04:05"), artifactName, time.Now().Format("15:04:05"))
				if err := h.db.WithContext(bgCtx).Model(&TaskItem{}).Where("id = ?", itemID).Updates(map[string]any{
					"stage": "downloading", "progress": 15, "command": previewCommand, "stdout": startLog,
				}).Error; err != nil {
					slog.Error("update software installation progress", "taskItemId", itemID, "error", err)
				}
				progressDone := make(chan struct{})
				go func(id uint64) {
					ticker := time.NewTicker(3 * time.Second)
					defer ticker.Stop()
					progress := 15
					for {
						select {
						case <-progressDone:
							return
						case <-ticker.C:
							if progress < 55 {
								progress += 10
								if err := h.db.WithContext(bgCtx).Model(&TaskItem{}).Where("id = ? AND status = ?", id, "running").Updates(map[string]any{
									"stage": "downloading", "progress": progress,
								}).Error; err != nil {
									slog.Error("update software download progress", "taskItemId", id, "error", err)
								}
							} else if progress < 90 {
								progress += 5
								if err := h.db.WithContext(bgCtx).Model(&TaskItem{}).Where("id = ? AND status = ?", id, "running").Updates(map[string]any{
									"stage": "installing", "progress": progress,
								}).Error; err != nil {
									slog.Error("update software installation progress", "taskItemId", id, "error", err)
								}
							}
						}
					}
				}(itemID)
				out := h.executeForDevice(bgCtx, p, j.dev, bURL, args, custom, tSec)
				close(progressDone)
				combinedOutput := startLog + out.Stdout
				if out.OK {
					combinedOutput += fmt.Sprintf("\n[%s] ✓ 安装完成（耗时 %d ms）", time.Now().Format("15:04:05"), out.DurationMs)
				} else {
					combinedOutput += fmt.Sprintf("\n[%s] ✗ 执行失败：%s", time.Now().Format("15:04:05"), out.Message)
				}
				if out.Command == "" {
					out.Command = previewCommand
				}
				out.Stdout = combinedOutput
				h.finishTaskItem(bgCtx, itemID, out)
				if h.auditLog != nil {
					st := "ok"
					if !out.OK {
						st = "failed"
					}
					h.auditLog(j.dev.ID, j.dev.Name, "device.software_install",
						fmt.Sprintf("软件安装「%s」：%s", p.Name, out.Message), st, out.DurationMs,
						map[string]any{"taskId": taskID, "packageId": p.ID, "code": out.Code, "exitCode": out.ExitCode})
				}
				h.recomputeTaskCounts(bgCtx, taskID)
			}(job)
		}
		wg.Wait()
		h.recomputeTaskCounts(bgCtx, taskID)
	}(task.ID, pkg, onlineJobs, items, baseURL, req.InstallArgs, req.CustomCommand, timeoutSec)

	response.OK(c, gin.H{
		"task":  task,
		"items": items,
	})
}

// ListTasks returns recent software deployment tasks.
func (h *Handler) ListTasks(c *gin.Context) {
	var tasks []Task
	if err := h.db.WithContext(c.Request.Context()).Order("id DESC").Limit(50).Find(&tasks).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	for i := range tasks {
		if tasks[i].Status == "running" {
			tasks[i].Running = max(0, tasks[i].Total-tasks[i].Succeeded-tasks[i].Failed-tasks[i].Queued)
		}
	}
	response.OK(c, gin.H{"list": tasks})
}

// GetTask returns a software deployment task and its per-device results.
func (h *Handler) GetTask(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 64)
	if err != nil || id == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的任务 ID")
		return
	}
	var task Task
	if err := h.db.WithContext(c.Request.Context()).First(&task, "id = ?", id).Error; err != nil {
		response.Fail(c, response.CodeNotFound, "未找到部署任务")
		return
	}
	var items []TaskItem
	if err := h.db.WithContext(c.Request.Context()).Where("task_id = ?", id).Order("id ASC").Find(&items).Error; err != nil {
		response.Fail(c, response.CodeInternal, "无法读取下发明细")
		return
	}
	summarizeTask(&task, items)
	response.OK(c, gin.H{
		"task":  task,
		"items": items,
	})
}
