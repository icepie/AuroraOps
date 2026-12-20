package offlineupdate

import (
	"crypto/ed25519"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

type HTTPConfig struct {
	Enabled             bool    `yaml:"enabled"`
	Directory           string  `yaml:"directory"`
	TrustedPublicKey    string  `yaml:"trustedPublicKey"`
	BrowserOrigin       string  `yaml:"browserOrigin"`
	Deployment          string  `yaml:"deployment"`
	CurrentVersion      string  `yaml:"currentVersion"`
	LastReleaseSequence *uint64 `yaml:"lastReleaseSequence"`
}

type HTTPHandler struct {
	directory, origin string
	originHost        string
	directoryIdentity os.FileInfo
	key               ed25519.PublicKey
	options           Options
	// Quarantine is a single slot. Avoid allocating extra verification workers.
	busy chan struct{}
}

func NewHTTPHandler(cfg HTTPConfig, separatedRoots ...string) (*HTTPHandler, error) {
	if !cfg.Enabled {
		return nil, nil
	}
	if runtime.GOOS != "linux" || !validArch(runtime.GOARCH) || !validDeployment(cfg.Deployment) || !stableVersion.MatchString(cfg.CurrentVersion) || cfg.LastReleaseSequence == nil {
		return nil, errors.New("offline updates require supported Linux deployment, explicit current version and sequence")
	}
	origin, err := url.Parse(cfg.BrowserOrigin)
	if err != nil || origin.Scheme != "https" || origin.Hostname() == "" || origin.User != nil || origin.String() != "https://"+origin.Host {
		return nil, errors.New("offline updates require an exact HTTPS browser origin")
	}
	if !filepath.IsAbs(cfg.Directory) {
		return nil, errors.New("offline update quarantine requires an absolute path")
	}
	dir, err := filepath.EvalSymlinks(cfg.Directory)
	if err != nil || dir != filepath.Clean(cfg.Directory) {
		return nil, errors.New("offline update quarantine requires an existing canonical directory")
	}
	for _, root := range separatedRoots {
		if root == "" {
			continue
		}
		abs, err := filepath.Abs(root)
		if err != nil {
			return nil, err
		}
		real, err := potentialPath(abs)
		if err != nil {
			return nil, err
		}
		if overlaps(dir, abs) || overlaps(dir, real) {
			return nil, errors.New("offline update quarantine must be separate from web and existing artifact roots")
		}
	}
	key, err := PublicKey([]byte(cfg.TrustedPublicKey))
	if err != nil {
		return nil, err
	}
	if err := checkDirectory(dir); err != nil {
		return nil, err
	}
	identity, err := os.Lstat(dir)
	if err != nil || identity.Mode() != os.ModeDir|0700 {
		return nil, errors.New("offline update quarantine requires an existing private directory")
	}
	return &HTTPHandler{directory: dir, origin: cfg.BrowserOrigin, originHost: origin.Host, directoryIdentity: identity, key: key,
		options: Options{Deployment: cfg.Deployment, Architecture: runtime.GOARCH, CurrentVersion: cfg.CurrentVersion, LastReleaseSequence: *cfg.LastReleaseSequence},
		busy:    make(chan struct{}, 1)}, nil
}

func potentialPath(path string) (string, error) {
	// Existing ancestor symlinks matter even when the static/storage leaf does not yet exist.
	if _, err := os.Lstat(path); err == nil {
		return filepath.EvalSymlinks(path)
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", err
	}
	parent := filepath.Dir(path)
	if parent == path {
		return "", errors.New("could not resolve artifact root")
	}
	resolved, err := potentialPath(parent)
	return filepath.Join(resolved, filepath.Base(path)), err
}

func overlaps(a, b string) bool {
	in := func(child, parent string) bool {
		rel, err := filepath.Rel(parent, child)
		return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
	}
	return in(a, b) || in(b, a)
}

// Guard must run before the standard JWT / current-principal / RBAC middleware.
// It intentionally refuses cookie or query credentials, including same-origin ones.
func (h *HTTPHandler) Guard(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	c.Header("X-Content-Type-Options", "nosniff")
	if c.Request.TLS == nil {
		peer, err := netip.ParseAddrPort(c.Request.RemoteAddr)
		scheme := c.Request.Header.Values("X-Forwarded-Proto")
		if err != nil || !peer.Addr().Unmap().IsLoopback() || len(scheme) != 1 || scheme[0] != "https" {
			response.Abort(c, response.CodeForbidden, "离线升级包必须通过 HTTPS 管理入口上传")
			return
		}
	}
	origins := c.Request.Header.Values("Origin")
	site := c.GetHeader("Sec-Fetch-Site")
	// Same-origin fetch GET commonly has no Origin header. Its current Host
	// must be the configured HTTPS host nevertheless; do not use forwarded Host.
	statusRead := c.Request.Method == http.MethodGet
	if (statusRead && (len(c.Request.Header.Values("Sec-Fetch-Site")) > 1 ||
		(site != "" && site != "same-origin" && site != "none"))) ||
		len(origins) > 1 || (len(origins) == 1 && origins[0] != h.origin) ||
		site == "cross-site" || site == "same-site" ||
		(!statusRead && site == "same-origin" && len(origins) != 1) ||
		(statusRead && !strings.EqualFold(c.Request.Host, h.originHost)) {
		response.Abort(c, response.CodeForbidden, "不允许跨来源上传离线升级包")
		return
	}
	authorization := c.Request.Header.Values("Authorization")
	if len(authorization) != 1 || !strings.HasPrefix(authorization[0], "Bearer ") || len(authorization[0]) <= 7 || len(authorization[0]) > 8192 || c.Request.URL.RawQuery != "" {
		response.Abort(c, response.CodeUnauthorized, "请在请求头提供登录凭据")
		return
	}
	c.Next()
}

// Upload is served only behind Guard and standard super-admin authorization.
func (h *HTTPHandler) Upload(c *gin.Context) {
	if c.GetHeader("Content-Type") != "application/octet-stream" || c.GetHeader("Content-Encoding") != "" || c.Request.Body == nil || c.Request.ContentLength == 0 || c.Request.ContentLength > MaxArchiveBytes {
		response.Fail(c, response.CodeBadRequest, "离线升级包必须是限额内的原始二进制请求")
		return
	}
	select {
	case h.busy <- struct{}{}:
		defer func() { <-h.busy }()
	default:
		response.Fail(c, 409, "已有离线升级包正在验证")
		return
	}
	body := http.MaxBytesReader(c.Writer, c.Request.Body, MaxArchiveBytes)
	defer body.Close()
	report, err := Quarantine(h.directory, body, h.key, h.options)
	if errors.Is(err, ErrQuarantineOccupied) {
		response.Fail(c, 409, "离线升级隔离区已占用")
		return
	}
	if err != nil {
		// Avoid returning absolute paths or untrusted parser details in a network response.
		slog.Warn("offline package quarantine rejected", "reason", fmt.Sprintf("%T", err))
		response.Fail(c, response.CodeBadRequest, "离线升级包验证失败或无法隔离")
		return
	}
	slog.Info("offline package quarantined", "releaseId", report.Manifest.ReleaseID, "archiveSha256", report.ArchiveSHA256)
	response.OK(c, report)
}
