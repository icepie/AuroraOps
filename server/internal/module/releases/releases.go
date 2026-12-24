// Package releases manages the per-installation client download catalog.
package releases

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"auroraops/internal/pkg/response"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

const MaxArtifactBytes int64 = 256 << 20
const notesLimit = 16000

var (
	idPattern       = regexp.MustCompile("^[a-f0-9]{32}$")
	versionPattern  = regexp.MustCompile("^[A-Za-z0-9][A-Za-z0-9._+~-]{0,79}$")
	filenamePattern = regexp.MustCompile("^[A-Za-z0-9][A-Za-z0-9._+-]{0,159}$")
	errInvalid      = errors.New("invalid release")
)

type release struct {
	ID          string `gorm:"size:32;primaryKey"`
	Version     string `gorm:"size:80;not null;uniqueIndex:release_variant,priority:1"`
	Platform    string `gorm:"size:16;not null;uniqueIndex:release_variant,priority:2"`
	Arch        string `gorm:"size:16;not null;uniqueIndex:release_variant,priority:3"`
	Notes       string `gorm:"type:text;not null"`
	Filename    string `gorm:"size:160;not null"`
	Size        int64  `gorm:"not null"`
	SHA256      string `gorm:"size:64;not null"`
	Remote      bool   `gorm:"not null;default:false"`
	CreatedAt   time.Time
	PublishedAt *time.Time `gorm:"index"`
}

type releaseView struct {
	ID          string     `json:"id"`
	Version     string     `json:"version"`
	Platform    string     `json:"platform"`
	Arch        string     `json:"arch"`
	Notes       string     `json:"notes"`
	Filename    string     `json:"filename"`
	Size        int64      `json:"size"`
	SHA256      string     `json:"sha256"`
	Published   bool       `json:"published"`
	PublishedAt *time.Time `json:"publishedAt"`
	DownloadURL string     `json:"downloadUrl"`
}

func AutoMigrate(db *gorm.DB) error { return db.AutoMigrate(&release{}) }

type ArtifactStore interface {
	PutRelease(context.Context, string, io.ReadSeeker, int64) error
	SizeRelease(context.Context, string) (int64, error)
	GetRelease(context.Context, string) (io.ReadCloser, int64, error)
	DeleteRelease(context.Context, string) error
}

type PushItem struct {
	DeviceID   uint64 `json:"deviceId"`
	DeviceName string `json:"deviceName"`
	OK         bool   `json:"ok"`
	Message    string `json:"message"`
}

type PushResult struct {
	ReleaseID string     `json:"releaseId"`
	Version   string     `json:"version"`
	Total     int        `json:"total"`
	Pushed    int        `json:"pushed"`
	Skipped   int        `json:"skipped"`
	Results   []PushItem `json:"results"`
}

type ReleasePushInfo struct {
	ID          string `json:"id"`
	Version     string `json:"version"`
	Platform    string `json:"platform"`
	Arch        string `json:"arch"`
	Filename    string `json:"filename"`
	SHA256      string `json:"sha256"`
	DownloadURL string `json:"downloadUrl"`
}

type UpdatePusher func(ctx context.Context, r ReleasePushInfo, deviceIDs []uint64) (PushResult, error)

type Handler struct {
	remote   ArtifactStore
	db       *gorm.DB
	dir      string
	prefix   string
	maxBytes int64
	pusher   UpdatePusher
}

func (h *Handler) WithUpdatePusher(fn UpdatePusher) *Handler {
	h.pusher = fn
	return h
}

func NewHandler(db *gorm.DB, dir, adminPrefix string) (*Handler, error) {
	if strings.TrimSpace(dir) == "" {
		return nil, errors.New("missing release artifact directory")
	}
	absolute, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	return &Handler{db: db, dir: absolute, prefix: adminPrefix, maxBytes: MaxArtifactBytes}, nil
}

// WithArtifactStore selects private object storage for new artifacts without
// changing where already created artifacts are read.
func (h *Handler) WithArtifactStore(store ArtifactStore) *Handler {
	h.remote = store
	return h
}

func (h *Handler) view(r release) releaseView {
	v := releaseView{
		ID: r.ID, Version: r.Version, Platform: r.Platform, Arch: r.Arch,
		Notes: r.Notes, Filename: r.Filename, Size: r.Size, SHA256: r.SHA256,
		Published: r.PublishedAt != nil, PublishedAt: r.PublishedAt,
	}
	if v.Published {
		v.DownloadURL = path.Join("/", h.prefix, "site/releases", r.ID, "download")
	}
	return v
}

func (h *Handler) PublicList(c *gin.Context) { h.list(c, true) }
func (h *Handler) AdminList(c *gin.Context)  { h.list(c, false) }

func (h *Handler) list(c *gin.Context, public bool) {
	c.Header("Cache-Control", "no-store")
	q := h.db.WithContext(c.Request.Context())
	if public {
		q = q.Where("published_at IS NOT NULL").Order("published_at DESC")
	}
	var list []release
	if err := q.Order("created_at DESC, id ASC").Find(&list).Error; err != nil {
		internal(c, err)
		return
	}
	if public {
		list = publicFilter(list)
	}
	rows := make([]releaseView, 0, len(list))
	for _, r := range list {
		v := h.view(r)
		if public {
			v.Version = publicVersion(r.Version)
			v.Filename = publicFilename(r)
		}
		rows = append(rows, v)
	}
	response.OK(c, gin.H{"list": rows})
}

func validTarget(platform, arch string) bool {
	switch platform {
	case "linux", "windows", "macos":
	default:
		return false
	}
	switch arch {
	case "amd64", "arm64", "386", "riscv64", "loong64":
		return true
	}
	return false
}

// The configured artifact directory is dedicated to this service and not under
// web static assets. os.Root confines file access even if a symlink is replaced.
func (h *Handler) store(create bool) (*os.Root, error) {
	if create {
		if err := os.MkdirAll(h.dir, 0700); err != nil {
			return nil, err
		}
	}
	info, err := os.Lstat(h.dir)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() || info.Mode().Perm()&0077 != 0 {
		return nil, errors.New("release artifact directory must be private (0700)")
	}
	return os.OpenRoot(h.dir)
}

func (h *Handler) Create(c *gin.Context) {
	r := release{ID: hex.EncodeToString(randomID())}
	h.readUpload(c, &r)
}

func randomID() []byte {
	b := make([]byte, 16)
	rand.Read(b)
	return b
}

func (h *Handler) readUpload(c *gin.Context, r *release) {
	if c.Request.ContentLength > h.maxBytes+(64<<10) {
		badUpload(c)
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, h.maxBytes+(64<<10))
	m, err := c.Request.MultipartReader()
	if err != nil {
		badUpload(c)
		return
	}
	var root *os.Root
	var staged, remoteAttempted bool
	defer func() {
		if root != nil {
			if !staged || r.Remote {
				_ = root.Remove(r.ID)
			}
			_ = root.Close()
		}
		if remoteAttempted && !staged {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			if err := h.remote.DeleteRelease(ctx, r.ID); err != nil {
				slog.Warn("failed to remove unused release artifact", "id", r.ID, "error", err)
			}
		}
	}()
	seen := make(map[string]bool, 5)
	for {
		p, err := m.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			badUpload(c)
			return
		}
		name := p.FormName()
		if seen[name] {
			badUpload(c)
			return
		}
		seen[name] = true
		if name == "artifact" {
			// Inspect the original name before multipart strips path components.
			_, params, err := mime.ParseMediaType(p.Header.Get("Content-Disposition"))
			if err != nil || !filenamePattern.MatchString(params["filename"]) {
				badUpload(c)
				return
			}
			r.Filename = params["filename"]
			root, err = h.store(true)
			if err != nil {
				internal(c, err)
				return
			}
			f, err := root.OpenFile(r.ID, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
			if err != nil {
				staged = true
				internal(c, err)
				return
			}
			digest := sha256.New()
			r.Size, err = io.Copy(io.MultiWriter(f, digest), io.LimitReader(p, h.maxBytes+1))
			if err != nil || r.Size == 0 || r.Size > h.maxBytes {
				_ = f.Close()
				badUpload(c)
				return
			}
			if err := f.Sync(); err != nil {
				_ = f.Close()
				internal(c, err)
				return
			}
			if err := f.Close(); err != nil {
				internal(c, err)
				return
			}
			r.SHA256 = hex.EncodeToString(digest.Sum(nil))
			continue
		}
		if p.FileName() != "" {
			badUpload(c)
			return
		}
		var target *string
		var limit int64 = 80
		switch name {
		case "version":
			target = &r.Version
		case "platform":
			target = &r.Platform
		case "arch":
			target = &r.Arch
		case "notes":
			target = &r.Notes
			limit = notesLimit
		default:
			badUpload(c)
			return
		}
		value, err := io.ReadAll(io.LimitReader(p, limit+1))
		if err != nil || int64(len(value)) > limit {
			badUpload(c)
			return
		}
		*target = strings.TrimSpace(string(value))
	}

	if !seen["artifact"] || !versionPattern.MatchString(r.Version) || !validTarget(r.Platform, r.Arch) ||
		!utf8.ValidString(r.Notes) {
		badUpload(c)
		return
	}
	if h.remote != nil {
		f, err := root.Open(r.ID)
		if err != nil {
			internal(c, err)
			return
		}
		remoteAttempted = true
		err = h.remote.PutRelease(c.Request.Context(), r.ID, f, r.Size)
		_ = f.Close()
		if err != nil {
			internal(c, err)
			return
		}
		r.Remote = true
	}
	if err := h.db.WithContext(c.Request.Context()).Create(r).Error; err != nil {
		var count int64
		if e := h.db.WithContext(c.Request.Context()).Model(&release{}).
			Where("version = ? AND platform = ? AND arch = ?", r.Version, r.Platform, r.Arch).Count(&count).Error; e == nil && count > 0 {
			response.Fail(c, response.CodeBadRequest, "同一版本和平台架构的安装包已存在")
			return
		}
		internal(c, err)
		return
	}
	staged = true
	response.OK(c, h.view(*r))
}

func badUpload(c *gin.Context) {
	response.Fail(c, response.CodeBadRequest, "请检查版本、平台、架构和安装包；安装包须小于或等于 256 MiB")
}

func internal(c *gin.Context, err error) {
	slog.Error("client release operation failed", "error", err)
	response.Fail(c, response.CodeInternal, "客户端发布操作失败")
}

func (h *Handler) UpdateDraft(c *gin.Context) {
	id := c.Param("id")
	if !idPattern.MatchString(id) {
		response.Fail(c, response.CodeNotFound, "未找到安装包")
		return
	}
	var req struct {
		Version  string `json:"version"`
		Platform string `json:"platform"`
		Arch     string `json:"arch"`
		Notes    string `json:"notes"`
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 128<<10)
	decoder := json.NewDecoder(c.Request.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&req); err != nil || decoder.Decode(new(any)) != io.EOF {
		response.Fail(c, response.CodeBadRequest, "发布信息格式不正确")
		return
	}
	req.Version = strings.TrimSpace(req.Version)
	req.Notes = strings.TrimSpace(req.Notes)
	if !versionPattern.MatchString(req.Version) || !validTarget(req.Platform, req.Arch) || len(req.Notes) > notesLimit {
		response.Fail(c, response.CodeBadRequest, "请检查版本、平台、架构和发布说明")
		return
	}
	q := h.db.WithContext(c.Request.Context())
	var r release
	if err := q.First(&r, "id = ?", id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			response.Fail(c, response.CodeNotFound, "未找到安装包")
		} else {
			internal(c, err)
		}
		return
	}
	if r.PublishedAt != nil {
		response.Fail(c, response.CodeBadRequest, "请先下架版本再编辑发布信息")
		return
	}
	if r.Version == req.Version && r.Platform == req.Platform && r.Arch == req.Arch && r.Notes == req.Notes {
		response.OK(c, h.view(r))
		return
	}
	result := q.Model(&release{}).Where("id = ? AND published_at IS NULL", id).Updates(map[string]any{
		"version": req.Version, "platform": req.Platform, "arch": req.Arch, "notes": req.Notes,
	})
	if result.Error != nil {
		var duplicates int64
		if err := q.Model(&release{}).Where("id <> ? AND version = ? AND platform = ? AND arch = ?", id, req.Version, req.Platform, req.Arch).
			Count(&duplicates).Error; err == nil && duplicates > 0 {
			response.Fail(c, response.CodeBadRequest, "同一版本和平台架构的安装包已存在")
			return
		}
		internal(c, result.Error)
		return
	}
	if result.RowsAffected != 1 {
		response.Fail(c, response.CodeBadRequest, "发布状态已变化，请刷新后重试")
		return
	}
	if err := q.First(&r, "id = ?", id).Error; err != nil {
		internal(c, err)
		return
	}
	response.OK(c, h.view(r))
}

func (h *Handler) Publish(c *gin.Context)   { h.setPublication(c, true) }
func (h *Handler) Unpublish(c *gin.Context) { h.setPublication(c, false) }

// Delete removes a release record and its stored artifact permanently.
func (h *Handler) Delete(c *gin.Context) {
	id := c.Param("id")
	if !idPattern.MatchString(id) {
		response.Fail(c, response.CodeNotFound, "未找到安装包")
		return
	}
	q := h.db.WithContext(c.Request.Context())
	var r release
	if err := q.First(&r, "id = ?", id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			response.Fail(c, response.CodeNotFound, "未找到安装包")
		} else {
			internal(c, err)
		}
		return
	}
	if err := q.Delete(&release{}, "id = ?", id).Error; err != nil {
		internal(c, err)
		return
	}
	if r.Remote && h.remote != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := h.remote.DeleteRelease(ctx, r.ID); err != nil {
			slog.Warn("failed to delete remote release artifact", "id", r.ID, "error", err)
		}
	} else if root, err := h.store(false); err == nil {
		_ = root.Remove(r.ID)
		_ = root.Close()
	}
	response.OK(c, gin.H{"id": id})
}

func (h *Handler) setPublication(c *gin.Context, publish bool) {
	id := c.Param("id")
	if !idPattern.MatchString(id) {
		response.Fail(c, response.CodeNotFound, "未找到安装包")
		return
	}
	q := h.db.WithContext(c.Request.Context())
	var r release
	if err := q.First(&r, "id = ?", id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			response.Fail(c, response.CodeNotFound, "未找到安装包")
		} else {
			internal(c, err)
		}
		return
	}
	if publish {
		if err := h.checkArtifact(c.Request.Context(), r); err != nil {
			internal(c, err)
			return
		}
		now := time.Now().UTC()
		if err := q.Model(&release{}).Where("id = ? AND published_at IS NULL", id).Update("published_at", now).Error; err != nil {
			internal(c, err)
			return
		}
	} else {
		if err := q.Model(&release{}).Where("id = ?", id).Update("published_at", nil).Error; err != nil {
			internal(c, err)
			return
		}
	}
	var current release
	if err := q.First(&current, "id = ?", id).Error; err != nil {
		internal(c, err)
		return
	}
	response.OK(c, h.view(current))
}

func (h *Handler) checkArtifact(ctx context.Context, r release) error {
	if r.Remote {
		if h.remote == nil {
			return errors.New("release object storage not configured")
		}
		size, err := h.remote.SizeRelease(ctx, r.ID)
		if err != nil {
			return err
		}
		if size != r.Size {
			return errInvalid
		}
		return nil
	}
	f, err := h.openArtifact(r)
	if err != nil {
		return err
	}
	return f.Close()
}

func (h *Handler) openArtifact(r release) (*os.File, error) {
	root, err := h.store(false)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	f, err := root.Open(r.ID)
	if err != nil {
		return nil, err
	}
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() != r.Size {
		f.Close()
		return nil, errInvalid
	}
	return f, nil
}

func (h *Handler) Download(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	id := c.Param("id")
	var r release
	if !idPattern.MatchString(id) || h.db.WithContext(c.Request.Context()).
		Where("id = ? AND published_at IS NOT NULL", id).First(&r).Error != nil {
		c.Status(http.StatusNotFound)
		return
	}
	if r.Remote {
		h.downloadRemote(c, r)
		return
	}
	f, err := h.openArtifact(r)
	if err != nil {
		c.Status(http.StatusNotFound)
		return
	}
	defer f.Close()
	downloadHeaders(c, r)
	http.ServeContent(c.Writer, c.Request, r.Filename, time.Time{}, f)
}

func downloadHeaders(c *gin.Context, r release) {
	c.Header("Content-Type", "application/octet-stream")
	c.Header("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": publicFilename(r)}))
	c.Header("X-Content-Type-Options", "nosniff")
}

func (h *Handler) downloadRemote(c *gin.Context, r release) {
	if h.remote == nil {
		c.Status(http.StatusNotFound)
		return
	}
	if c.Request.Method == http.MethodHead {
		if err := h.checkArtifact(c.Request.Context(), r); err != nil {
			c.Status(http.StatusNotFound)
			return
		}
		downloadHeaders(c, r)
		c.Header("Content-Length", strconv.FormatInt(r.Size, 10))
		c.Status(http.StatusOK)
		return
	}
	body, size, err := h.remote.GetRelease(c.Request.Context(), r.ID)
	if err != nil {
		c.Status(http.StatusNotFound)
		return
	}
	defer body.Close()
	if size != r.Size {
		c.Status(http.StatusNotFound)
		return
	}
	downloadHeaders(c, r)
	c.Header("Content-Length", strconv.FormatInt(r.Size, 10))
	c.Status(http.StatusOK)
	if _, err := io.CopyN(c.Writer, body, r.Size); err != nil {
		slog.Warn("release download interrupted", "id", r.ID, "error", err)
	}
}

func (h *Handler) Push(c *gin.Context) {
	if h.pusher == nil {
		response.Fail(c, response.CodeInternal, "服务端未启用更新推送通道")
		return
	}
	id := c.Param("id")
	if !idPattern.MatchString(id) {
		response.Fail(c, response.CodeBadRequest, "版本记录无效")
		return
	}
	var r release
	if err := h.db.WithContext(c.Request.Context()).First(&r, "id = ?", id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			response.Fail(c, response.CodeNotFound, "版本不存在")
			return
		}
		internal(c, err)
		return
	}
	if r.PublishedAt == nil {
		response.Fail(c, response.CodeBadRequest, "请先发布该版本后再推送到设备")
		return
	}
	var body struct {
		DeviceIDs []uint64 `json:"deviceIds"`
	}
	_ = c.ShouldBindJSON(&body)
	v := h.view(r)
	res, err := h.pusher(c.Request.Context(), ReleasePushInfo{
		ID:          v.ID,
		Version:     v.Version,
		Platform:    v.Platform,
		Arch:        v.Arch,
		Filename:    v.Filename,
		SHA256:      v.SHA256,
		DownloadURL: v.DownloadURL,
	}, body.DeviceIDs)
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, res)
}
