package software

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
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

// Package stores an uploaded software installer or script for remote deployment.
type Package struct {
	ID            uint64    `gorm:"primaryKey;autoIncrement" json:"id"`
	Name          string    `gorm:"size:120;not null" json:"name"`
	Version       string    `gorm:"size:80" json:"version"`
	Platform      string    `gorm:"size:24;not null" json:"platform"` // windows | linux | macos | all
	Arch          string    `gorm:"size:24;not null" json:"arch"`     // amd64 | arm64 | loong64 | all
	Filename      string    `gorm:"size:255;not null" json:"filename"`
	Size          int64     `gorm:"not null" json:"size"`
	SHA256        string    `gorm:"column:sha256;size:64;not null" json:"sha256"`
	InstallPreset string    `gorm:"size:32;not null" json:"installPreset"`
	InstallArgs   string    `gorm:"size:500" json:"installArgs"`
	StorageName   string    `gorm:"size:64;not null" json:"-"`
	CreatedBy     string    `gorm:"size:64" json:"createdBy"`
	CreatedAt     time.Time `json:"createdAt"`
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
	Status      string     `gorm:"size:24;not null" json:"status"`
	CreatedBy   string     `gorm:"size:64" json:"createdBy"`
	CreatedAt   time.Time  `json:"createdAt"`
	FinishedAt  *time.Time `json:"finishedAt,omitempty"`
}

func (Task) TableName() string { return "hg_ops_software_task" }

// TaskItem records per-device execution output for a deployment task.
type TaskItem struct {
	ID         uint64 `gorm:"primaryKey;autoIncrement" json:"id"`
	TaskID     uint64 `gorm:"index;not null" json:"taskId"`
	DeviceID   uint64 `gorm:"index;not null" json:"deviceId"`
	DeviceName string `gorm:"size:160" json:"deviceName"`
	OK         bool   `gorm:"not null" json:"ok"`
	Code       string `gorm:"size:32" json:"code"`
	Message    string `gorm:"size:500" json:"message"`
	ExitCode   int    `gorm:"not null" json:"exitCode"`
	Stdout     string `gorm:"type:text" json:"stdout,omitempty"`
	Stderr     string `gorm:"type:text" json:"stderr,omitempty"`
	DurationMs int64  `gorm:"not null" json:"durationMs"`
}

func (TaskItem) TableName() string { return "hg_ops_software_task_item" }

// AutoMigrate initializes software deployment tables.
func AutoMigrate(db *gorm.DB) error {
	return db.AutoMigrate(&Package{}, &Task{}, &TaskItem{})
}

type FileSourceFunc func(ctx context.Context, relPath string) (io.ReadCloser, int64, string, error)

type Handler struct {
	db         *gorm.DB
	tunnel     *tunnel.Manager
	dir        string
	signSecret []byte
	fileSource FileSourceFunc
}

func (h *Handler) WithFileSource(fn FileSourceFunc) *Handler {
	h.fileSource = fn
	return h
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
	return &Handler{
		db:         db,
		tunnel:     tun,
		dir:        dir,
		signSecret: []byte(secret),
	}, nil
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
	response.OK(c, gin.H{"list": list})
}

// CreatePackage uploads a software installer and saves its SHA-256 metadata.
func (h *Handler) CreatePackage(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxPackageUploadBytes+1024*1024)
	if err := c.Request.ParseMultipartForm(32 << 20); err != nil {
		response.Fail(c, response.CodeBadRequest, "上传内容过大或表单无效")
		return
	}
	fh, err := c.FormFile("file")
	if err != nil {
		response.Fail(c, response.CodeBadRequest, "请选择要上传的软件包文件")
		return
	}
	if fh.Size <= 0 || fh.Size > maxPackageUploadBytes {
		response.Fail(c, response.CodeBadRequest, "软件包大小须在 1 B 到 512 MiB 之间")
		return
	}
	filename := sanitizeFilename(fh.Filename)
	name := strings.TrimSpace(c.PostForm("name"))
	if name == "" {
		name = filename
	}
	platform := strings.ToLower(strings.TrimSpace(c.PostForm("platform")))
	if platform == "" {
		lower := strings.ToLower(filename)
		switch {
		case strings.HasSuffix(lower, ".exe"), strings.HasSuffix(lower, ".msi"):
			platform = "windows"
		case strings.HasSuffix(lower, ".deb"), strings.HasSuffix(lower, ".rpm"), strings.HasSuffix(lower, ".sh"):
			platform = "linux"
		default:
			platform = "all"
		}
	}
	arch := strings.ToLower(strings.TrimSpace(c.PostForm("arch")))
	if arch == "" {
		arch = "all"
	}
	version := strings.TrimSpace(c.PostForm("version"))
	preset := inferPreset(filename, c.PostForm("installPreset"))
	installArgs := strings.TrimSpace(c.PostForm("installArgs"))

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
	written, copyErr := io.Copy(io.MultiWriter(dst, hasher), src)
	closeErr := dst.Close()
	if copyErr != nil || closeErr != nil {
		_ = root.Remove(storageName)
		response.Fail(c, response.CodeInternal, "保存软件包失败")
		return
	}

	createdBy := ""
	if claims, ok := middleware.CurrentClaims(c); ok && claims != nil {
		createdBy = claims.Username
	}
	pkg := Package{
		Name:          name,
		Version:       version,
		Platform:      platform,
		Arch:          arch,
		Filename:      filename,
		Size:          written,
		SHA256:        hex.EncodeToString(hasher.Sum(nil)),
		InstallPreset: preset,
		InstallArgs:   installArgs,
		StorageName:   storageName,
		CreatedBy:     createdBy,
	}
	if err := h.db.WithContext(c.Request.Context()).Create(&pkg).Error; err != nil {
		_ = root.Remove(storageName)
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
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
	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = filename
	}
	platform := strings.ToLower(strings.TrimSpace(req.Platform))
	if platform == "" {
		lower := strings.ToLower(filename)
		switch {
		case strings.HasSuffix(lower, ".exe"), strings.HasSuffix(lower, ".msi"):
			platform = "windows"
		case strings.HasSuffix(lower, ".deb"), strings.HasSuffix(lower, ".rpm"), strings.HasSuffix(lower, ".sh"):
			platform = "linux"
		default:
			platform = "all"
		}
	}
	arch := strings.ToLower(strings.TrimSpace(req.Arch))
	if arch == "" {
		arch = "all"
	}
	preset := inferPreset(filename, req.InstallPreset)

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

	createdBy := ""
	if claims, ok := middleware.CurrentClaims(c); ok && claims != nil {
		createdBy = claims.Username
	}
	pkg := Package{
		Name:          name,
		Version:       strings.TrimSpace(req.Version),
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
	return strings.Contains(strings.ToLower(dev.OsName), "win")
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

// Deploy concurrently pushes a software package and silent install command to online devices.
func (h *Handler) Deploy(c *gin.Context) {
	var req deployReq
	if err := c.ShouldBindJSON(&req); err != nil || req.PackageID == 0 {
		response.Fail(c, response.CodeBadRequest, "请选择有效的软件包")
		return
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

	exp := time.Now().Add(15 * time.Minute).Unix()
	sig := h.signDownload(pkg.ID, exp)
	baseURL := resolveServerBaseURL(c, req.ServerBaseURL)
	downloadURL := fmt.Sprintf("%s/admin/opsSoftware/packages/%d/agent-download?exp=%d&sig=%s", baseURL, pkg.ID, exp, sig)

	createdBy := ""
	if claims, ok := middleware.CurrentClaims(c); ok && claims != nil {
		createdBy = claims.Username
	}
	previewCmd := fmt.Sprintf("%s (%s %s)", pkg.Filename, pkg.InstallPreset, strings.TrimSpace(req.InstallArgs))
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
	if err := h.db.WithContext(c.Request.Context()).Create(&task).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}

	items := make([]TaskItem, len(uniqueIDs))
	workers := min(64, max(16, runtime.GOMAXPROCS(0)*4))
	sem := make(chan struct{}, workers)
	var wg sync.WaitGroup
	ctx := c.Request.Context()

	for idx, id := range uniqueIDs {
		d, exists := byID[id]
		if !exists {
			items[idx] = TaskItem{
				TaskID:   task.ID,
				DeviceID: id,
				OK:       false,
				Code:     "not_found",
				Message:  "设备不存在",
				ExitCode: -1,
			}
			continue
		}
		wg.Add(1)
		go func(pos int, dev ops.OpsDevice) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()

			if h.tunnel == nil || !h.tunnel.HasAgentChannel(dev.ID) {
				items[pos] = TaskItem{
					TaskID:     task.ID,
					DeviceID:   dev.ID,
					DeviceName: dev.Name,
					OK:         false,
					Code:       "offline",
					Message:    "设备当前不在线",
					ExitCode:   -1,
				}
				return
			}

			cmd := buildInstallCommand(pkg, downloadURL, isWindowsDevice(dev), req.InstallArgs, req.CustomCommand)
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
				items[pos] = TaskItem{
					TaskID:     task.ID,
					DeviceID:   dev.ID,
					DeviceName: dev.Name,
					OK:         false,
					Code:       "rpc_failed",
					Message:    err.Error(),
					ExitCode:   -1,
				}
				return
			}
			var out struct {
				ExitCode   int    `json:"exitCode"`
				Stdout     string `json:"stdout"`
				Stderr     string `json:"stderr"`
				TimedOut   bool   `json:"timedOut"`
				DurationMs int64  `json:"durationMs"`
				Error      string `json:"error"`
			}
			if len(resp.Payload) > 0 {
				_ = json.Unmarshal(resp.Payload, &out)
			}
			ok := resp.Error == "" && !out.TimedOut && out.Error == "" && out.ExitCode == 0
			code := "ok"
			msg := fmt.Sprintf("安装成功（耗时 %d ms）", out.DurationMs)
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
			} else if out.ExitCode != 0 {
				code = "nonzero_exit"
				msg = fmt.Sprintf("退出码 %d", out.ExitCode)
			}
			items[pos] = TaskItem{
				TaskID:     task.ID,
				DeviceID:   dev.ID,
				DeviceName: dev.Name,
				OK:         ok,
				Code:       code,
				Message:    msg,
				ExitCode:   out.ExitCode,
				Stdout:     out.Stdout,
				Stderr:     out.Stderr,
				DurationMs: out.DurationMs,
			}
		}(idx, d)
	}
	wg.Wait()

	succeeded := 0
	for _, it := range items {
		if it.OK {
			succeeded++
		}
	}
	failed := len(items) - succeeded
	now := time.Now()
	task.Succeeded = succeeded
	task.Failed = failed
	task.Status = "completed"
	task.FinishedAt = &now

	if err := h.db.WithContext(ctx).Create(&items).Error; err != nil {
		slog.Warn("failed to persist software deploy items", "taskId", task.ID, "error", err)
	}
	_ = h.db.WithContext(ctx).Model(&Task{}).Where("id = ?", task.ID).Updates(map[string]any{
		"succeeded":   succeeded,
		"failed":      failed,
		"status":      "completed",
		"finished_at": now,
	}).Error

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
	_ = h.db.WithContext(c.Request.Context()).Where("task_id = ?", id).Order("id ASC").Find(&items).Error
	response.OK(c, gin.H{
		"task":  task,
		"items": items,
	})
}
