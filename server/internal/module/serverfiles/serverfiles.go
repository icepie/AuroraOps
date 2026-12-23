// Package serverfiles provides unified server-side file management backed by
// either a local directory or S3-compatible object storage (MinIO / RustFS).
package serverfiles

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"auroraops/internal/pkg/objectstorage"
	"auroraops/internal/pkg/response"

	"github.com/gin-gonic/gin"
)

const MaxUploadBytes int64 = 512 << 20

type StorageInfo struct {
	Driver   string `json:"driver"` // "local" | "s3"
	Location string `json:"location"`
	Endpoint string `json:"endpoint,omitempty"`
	Bucket   string `json:"bucket,omitempty"`
	Prefix   string `json:"prefix,omitempty"`
}

type FileEntry struct {
	Name     string `json:"name"`
	Path     string `json:"path"`
	IsDir    bool   `json:"isDir"`
	Size     int64  `json:"size"`
	ModTime  string `json:"modTime"`
	MimeType string `json:"mimeType,omitempty"`
}

type Backend interface {
	Info() StorageInfo
	List(ctx context.Context, relDir string) ([]FileEntry, error)
	Mkdir(ctx context.Context, relDir string) error
	Put(ctx context.Context, relPath string, r io.Reader, size int64, contentType string) (string, int64, error)
	Open(ctx context.Context, relPath string) (io.ReadCloser, int64, string, error)
	Rename(ctx context.Context, oldRel, newRel string) error
	Delete(ctx context.Context, relPath string) error
}

func CleanRelPath(raw string) (string, error) {
	s := strings.TrimSpace(strings.ReplaceAll(raw, "\\", "/"))
	if strings.ContainsRune(s, 0) {
		return "", errors.New("invalid path")
	}
	s = strings.Trim(s, "/")
	if s == "" || s == "." {
		return "", nil
	}
	cleaned := path.Clean(s)
	if cleaned == "." {
		return "", nil
	}
	if cleaned == ".." || strings.HasPrefix(cleaned, "../") {
		return "", errors.New("path traversal is not allowed")
	}
	return cleaned, nil
}

// ---------- Local Folder Backend ----------

type LocalBackend struct {
	root string
}

func NewLocalBackend(rootDir string) (*LocalBackend, error) {
	if strings.TrimSpace(rootDir) == "" {
		rootDir = "storage/files"
	}
	abs, err := filepath.Abs(rootDir)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(abs, 0o755); err != nil {
		return nil, err
	}
	return &LocalBackend{root: abs}, nil
}

func (b *LocalBackend) resolve(rel string) (string, string, error) {
	clean, err := CleanRelPath(rel)
	if err != nil {
		return "", "", err
	}
	target := b.root
	if clean != "" {
		target = filepath.Join(b.root, filepath.FromSlash(clean))
	}
	r, err := filepath.Rel(b.root, target)
	if err != nil || r == ".." || strings.HasPrefix(r, ".."+string(filepath.Separator)) {
		return "", "", errors.New("path escapes storage root")
	}
	return target, clean, nil
}

func (b *LocalBackend) Info() StorageInfo {
	return StorageInfo{Driver: "local", Location: b.root}
}

func (b *LocalBackend) List(_ context.Context, relDir string) ([]FileEntry, error) {
	absDir, cleanDir, err := b.resolve(relDir)
	if err != nil {
		return nil, err
	}
	items, err := os.ReadDir(absDir)
	if err != nil {
		return nil, err
	}
	out := make([]FileEntry, 0, len(items))
	for _, it := range items {
		info, err := it.Info()
		if err != nil {
			continue
		}
		name := it.Name()
		rel := name
		if cleanDir != "" {
			rel = cleanDir + "/" + name
		}
		mt := ""
		if !info.ModTime().IsZero() {
			mt = info.ModTime().UTC().Format(time.RFC3339)
		}
		mimeType := ""
		if !it.IsDir() {
			mimeType = mime.TypeByExtension(filepath.Ext(name))
		}
		out = append(out, FileEntry{
			Name:     name,
			Path:     rel,
			IsDir:    it.IsDir(),
			Size:     info.Size(),
			ModTime:  mt,
			MimeType: mimeType,
		})
	}
	sortEntries(out)
	return out, nil
}

func (b *LocalBackend) Mkdir(_ context.Context, relDir string) error {
	absDir, clean, err := b.resolve(relDir)
	if err != nil || clean == "" {
		return errors.New("invalid directory path")
	}
	return os.MkdirAll(absDir, 0o755)
}

func (b *LocalBackend) Put(_ context.Context, relPath string, r io.Reader, _ int64, _ string) (string, int64, error) {
	absPath, clean, err := b.resolve(relPath)
	if err != nil || clean == "" {
		return "", 0, errors.New("invalid file path")
	}
	if err := os.MkdirAll(filepath.Dir(absPath), 0o755); err != nil {
		return "", 0, err
	}
	tmp, err := os.CreateTemp(filepath.Dir(absPath), ".upload-*")
	if err != nil {
		return "", 0, err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)

	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(tmp, h), r)
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return "", 0, err
	}
	if err := os.Rename(tmpName, absPath); err != nil {
		return "", 0, err
	}
	return hex.EncodeToString(h.Sum(nil)), n, nil
}

func (b *LocalBackend) Open(_ context.Context, relPath string) (io.ReadCloser, int64, string, error) {
	absPath, clean, err := b.resolve(relPath)
	if err != nil || clean == "" {
		return nil, 0, "", errors.New("invalid file path")
	}
	st, err := os.Stat(absPath)
	if err != nil {
		return nil, 0, "", err
	}
	if st.IsDir() {
		return nil, 0, "", errors.New("cannot download directory")
	}
	f, err := os.Open(absPath)
	if err != nil {
		return nil, 0, "", err
	}
	return f, st.Size(), path.Base(clean), nil
}

func (b *LocalBackend) Rename(_ context.Context, oldRel, newRel string) error {
	absOld, cleanOld, err := b.resolve(oldRel)
	if err != nil || cleanOld == "" {
		return errors.New("invalid source path")
	}
	absNew, cleanNew, err := b.resolve(newRel)
	if err != nil || cleanNew == "" {
		return errors.New("invalid target path")
	}
	if err := os.MkdirAll(filepath.Dir(absNew), 0o755); err != nil {
		return err
	}
	return os.Rename(absOld, absNew)
}

func (b *LocalBackend) Delete(_ context.Context, relPath string) error {
	absPath, clean, err := b.resolve(relPath)
	if err != nil || clean == "" {
		return errors.New("invalid file path")
	}
	return os.RemoveAll(absPath)
}

// ---------- S3 / MinIO / RustFS Backend ----------

type S3Backend struct {
	store    *objectstorage.Store
	endpoint string
}

func NewS3Backend(store *objectstorage.Store, endpoint string) *S3Backend {
	return &S3Backend{store: store, endpoint: endpoint}
}

func (b *S3Backend) Info() StorageInfo {
	return StorageInfo{
		Driver:   "s3",
		Location: fmt.Sprintf("%s/%s", strings.TrimRight(b.endpoint, "/"), b.store.Bucket()),
		Endpoint: b.endpoint,
		Bucket:   b.store.Bucket(),
		Prefix:   b.store.Prefix() + "/files",
	}
}

func (b *S3Backend) keyFor(rel string) (string, string, error) {
	clean, err := CleanRelPath(rel)
	if err != nil {
		return "", "", err
	}
	if clean == "" {
		return "files", "", nil
	}
	return "files/" + clean, clean, nil
}

func (b *S3Backend) List(ctx context.Context, relDir string) ([]FileEntry, error) {
	keyPrefix, _, err := b.keyFor(relDir)
	if err != nil {
		return nil, err
	}
	rawEntries, err := b.store.ListObjects(ctx, keyPrefix)
	if err != nil {
		return nil, err
	}
	out := make([]FileEntry, 0, len(rawEntries))
	for _, it := range rawEntries {
		rel := strings.TrimPrefix(it.Key, "files/")
		rel = strings.TrimSuffix(rel, "/")
		if rel == "" {
			continue
		}
		name := path.Base(rel)
		mt := ""
		if !it.ModTime.IsZero() {
			mt = it.ModTime.UTC().Format(time.RFC3339)
		}
		mimeType := ""
		if !it.IsDir {
			mimeType = mime.TypeByExtension(path.Ext(name))
		}
		out = append(out, FileEntry{
			Name:     name,
			Path:     rel,
			IsDir:    it.IsDir,
			Size:     it.Size,
			ModTime:  mt,
			MimeType: mimeType,
		})
	}
	sortEntries(out)
	return out, nil
}

func (b *S3Backend) Mkdir(ctx context.Context, relDir string) error {
	key, clean, err := b.keyFor(relDir)
	if err != nil || clean == "" {
		return errors.New("invalid directory path")
	}
	return b.store.PutObjectStream(ctx, key+"/.aurora_keep", bytes.NewReader(nil), 0, "application/octet-stream")
}

func (b *S3Backend) Put(ctx context.Context, relPath string, r io.Reader, size int64, contentType string) (string, int64, error) {
	key, clean, err := b.keyFor(relPath)
	if err != nil || clean == "" {
		return "", 0, errors.New("invalid file path")
	}
	// Stage via temp file to compute sha256 & known Content-Length for S3/MinIO/RustFS.
	tmp, err := os.CreateTemp("", "aurora-s3-upload-*")
	if err != nil {
		return "", 0, err
	}
	defer func() {
		_ = tmp.Close()
		_ = os.Remove(tmp.Name())
	}()
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(tmp, h), r)
	if err != nil {
		return "", 0, err
	}
	if _, err := tmp.Seek(0, io.SeekStart); err != nil {
		return "", 0, err
	}
	if err := b.store.PutObjectStream(ctx, key, tmp, n, contentType); err != nil {
		return "", 0, err
	}
	return hex.EncodeToString(h.Sum(nil)), n, nil
}

func (b *S3Backend) Open(ctx context.Context, relPath string) (io.ReadCloser, int64, string, error) {
	key, clean, err := b.keyFor(relPath)
	if err != nil || clean == "" {
		return nil, 0, "", errors.New("invalid file path")
	}
	rc, size, err := b.store.OpenObjectStream(ctx, key)
	if err != nil {
		return nil, 0, "", err
	}
	return rc, size, path.Base(clean), nil
}

func (b *S3Backend) Rename(ctx context.Context, oldRel, newRel string) error {
	oldKey, cleanOld, err := b.keyFor(oldRel)
	if err != nil || cleanOld == "" {
		return errors.New("invalid source path")
	}
	newKey, cleanNew, err := b.keyFor(newRel)
	if err != nil || cleanNew == "" {
		return errors.New("invalid target path")
	}
	// Check if source is a directory prefix with child objects.
	dirPrefix := strings.TrimSuffix(oldKey, "/") + "/"
	objs, listErr := b.store.ListObjects(ctx, dirPrefix)
	if listErr == nil && len(objs) > 0 {
		newPrefix := strings.TrimSuffix(newKey, "/") + "/"
		for _, obj := range objs {
			relSuffix := strings.TrimPrefix(obj.Key, dirPrefix)
			dstKey := newPrefix + relSuffix
			if err := b.store.CopyObject(ctx, obj.Key, dstKey); err != nil {
				return err
			}
			if err := b.store.DeleteObject(ctx, obj.Key); err != nil {
				return err
			}
		}
		return nil
	}
	if err := b.store.CopyObject(ctx, oldKey, newKey); err != nil {
		return err
	}
	return b.store.DeleteObject(ctx, oldKey)
}

func (b *S3Backend) Delete(ctx context.Context, relPath string) error {
	key, clean, err := b.keyFor(relPath)
	if err != nil || clean == "" {
		return errors.New("invalid file path")
	}
	// Recursively delete child objects if target is a directory prefix.
	dirPrefix := strings.TrimSuffix(key, "/") + "/"
	if objs, listErr := b.store.ListObjects(ctx, dirPrefix); listErr == nil && len(objs) > 0 {
		for _, obj := range objs {
			if err := b.store.DeleteObject(ctx, obj.Key); err != nil {
				return err
			}
		}
		return nil
	}
	return b.store.DeleteObject(ctx, key)
}

func sortEntries(items []FileEntry) {
	sort.Slice(items, func(i, j int) bool {
		if items[i].IsDir != items[j].IsDir {
			return items[i].IsDir
		}
		return strings.ToLower(items[i].Name) < strings.ToLower(items[j].Name)
	})
}

// ---------- Gin HTTP Handler ----------

type Handler struct {
	backend Backend
}

func NewHandler(backend Backend) *Handler {
	if backend != nil {
		ctx := context.Background()
		_ = backend.Mkdir(ctx, "软件")
		_ = backend.Mkdir(ctx, "壁纸")
	}
	return &Handler{backend: backend}
}

func (h *Handler) Backend() Backend { return h.backend }

func (h *Handler) Info(c *gin.Context) {
	response.OK(c, h.backend.Info())
}

func (h *Handler) List(c *gin.Context) {
	relDir, err := CleanRelPath(c.Query("path"))
	if err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	entries, err := h.backend.List(c.Request.Context(), relDir)
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, gin.H{
		"path":    relDir,
		"storage": h.backend.Info(),
		"list":    entries,
	})
}

func (h *Handler) Mkdir(c *gin.Context) {
	var req struct {
		Path string `json:"path" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "目录路径不能为空")
		return
	}
	if err := h.backend.Mkdir(c.Request.Context(), req.Path); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	response.OK(c, gin.H{"path": req.Path})
}

func (h *Handler) Upload(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, MaxUploadBytes+1024*1024)
	dirPath, err := CleanRelPath(c.PostForm("path"))
	if err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	fh, err := c.FormFile("file")
	if err != nil || fh == nil {
		response.Fail(c, response.CodeBadRequest, "请选择要上传的文件")
		return
	}
	name := path.Base(strings.ReplaceAll(fh.Filename, "\\", "/"))
	if name == "" || name == "." || name == ".." {
		response.Fail(c, response.CodeBadRequest, "文件名无效")
		return
	}
	relPath := name
	if dirPath != "" {
		relPath = dirPath + "/" + name
	}
	f, err := fh.Open()
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	defer f.Close()

	sha, size, err := h.backend.Put(c.Request.Context(), relPath, f, fh.Size, fh.Header.Get("Content-Type"))
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, gin.H{
		"name":   name,
		"path":   relPath,
		"size":   size,
		"sha256": sha,
	})
}

func (h *Handler) Rename(c *gin.Context) {
	var req struct {
		OldPath string `json:"oldPath" binding:"required"`
		NewPath string `json:"newPath" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "源路径与目标路径不能为空")
		return
	}
	if err := h.backend.Rename(c.Request.Context(), req.OldPath, req.NewPath); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	response.OK(c, gin.H{"path": req.NewPath})
}

func (h *Handler) Delete(c *gin.Context) {
	var req struct {
		Path string `json:"path" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "文件路径不能为空")
		return
	}
	if err := h.backend.Delete(c.Request.Context(), req.Path); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	response.OK(c, gin.H{"deleted": req.Path})
}

func (h *Handler) Download(c *gin.Context) {
	relPath := c.Query("path")
	rc, size, name, err := h.backend.Open(c.Request.Context(), relPath)
	if err != nil {
		response.Fail(c, response.CodeNotFound, err.Error())
		return
	}
	defer rc.Close()

	c.Header("X-Content-Type-Options", "nosniff")
	if cd := mime.FormatMediaType("attachment", map[string]string{"filename": name}); cd != "" {
		c.Header("Content-Disposition", cd)
	} else {
		c.Header("Content-Disposition", "attachment")
	}
	if size >= 0 {
		c.Header("Content-Length", fmt.Sprintf("%d", size))
	}
	c.Status(http.StatusOK)
	_, _ = io.Copy(c.Writer, rc)
}
