package software

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// Artifact represents one platform/arch-specific installer belonging to a Software Package (App).
type Artifact struct {
	ID            uint64    `gorm:"column:id;primaryKey;autoIncrement" json:"id"`
	PackageID     uint64    `gorm:"column:package_id;index;not null" json:"packageId"`
	Platform      string    `gorm:"column:platform;size:32;not null;default:all" json:"platform"`
	Arch          string    `gorm:"column:arch;size:32;not null;default:all" json:"arch"`
	Version       string    `gorm:"column:version;size:64" json:"version"`
	Filename      string    `gorm:"column:filename;size:255;not null" json:"filename"`
	Size          int64     `gorm:"column:size;not null" json:"size"`
	SHA256        string    `gorm:"column:sha256;size:64;not null" json:"sha256"`
	InstallPreset string    `gorm:"column:install_preset;size:32;not null;default:custom" json:"installPreset"`
	InstallArgs   string    `gorm:"column:install_args;size:512" json:"installArgs"`
	StorageName   string    `gorm:"column:storage_name;size:128;not null" json:"-"`
	CreatedAt     time.Time `gorm:"column:created_at;autoCreateTime" json:"createdAt"`
}

func (Artifact) TableName() string { return "hg_ops_software_artifact" }

// migrateLegacyArtifacts ensures every existing single-file Package has a corresponding Artifact row.
func migrateLegacyArtifacts(db *gorm.DB) {
	if db == nil {
		return
	}
	var pkgs []Package
	if err := db.Where("storage_name <> ''").Find(&pkgs).Error; err != nil {
		return
	}
	for _, p := range pkgs {
		var cnt int64
		if err := db.Model(&Artifact{}).Where("package_id = ?", p.ID).Count(&cnt).Error; err != nil || cnt > 0 {
			continue
		}
		art := Artifact{
			PackageID:     p.ID,
			Platform:      normalizePlatform(p.Platform),
			Arch:          normalizeArch(p.Arch),
			Version:       p.Version,
			Filename:      p.Filename,
			Size:          p.Size,
			SHA256:        p.SHA256,
			InstallPreset: inferPreset(p.Filename, p.InstallPreset),
			InstallArgs:   p.InstallArgs,
			StorageName:   p.StorageName,
		}
		_ = db.Create(&art).Error
	}
}

func (h *Handler) hydrateArtifacts(ctx context.Context, pkgs []Package) {
	if len(pkgs) == 0 || h.db == nil {
		return
	}
	ids := make([]uint64, 0, len(pkgs))
	for _, p := range pkgs {
		ids = append(ids, p.ID)
	}
	var arts []Artifact
	if err := h.db.WithContext(ctx).Where("package_id IN ?", ids).Order("id ASC").Find(&arts).Error; err != nil {
		return
	}
	byPkg := make(map[uint64][]Artifact, len(pkgs))
	for _, a := range arts {
		byPkg[a.PackageID] = append(byPkg[a.PackageID], a)
	}
	for i := range pkgs {
		pkgs[i].Artifacts = byPkg[pkgs[i].ID]
		if pkgs[i].Artifacts == nil {
			pkgs[i].Artifacts = []Artifact{}
		}
	}
}

func (h *Handler) hydratePackageFull(ctx context.Context, pkg *Package) {
	if pkg == nil {
		return
	}
	pkg.hydrateScripts()
	if h.db == nil {
		if pkg.Artifacts == nil {
			pkg.Artifacts = []Artifact{}
		}
		return
	}
	var arts []Artifact
	_ = h.db.WithContext(ctx).Where("package_id = ?", pkg.ID).Order("id ASC").Find(&arts).Error
	if arts == nil {
		arts = []Artifact{}
	}
	pkg.Artifacts = arts
}

// selectBestArtifact chooses the most specific Artifact for a device's (platform, arch).
func selectBestArtifact(arts []Artifact, devPlat, devArch string) *Artifact {
	var best *Artifact
	bestScore := -1
	for i := range arts {
		a := &arts[i]
		ap := normalizePlatform(a.Platform)
		aa := normalizeArch(a.Arch)
		if ap != "all" && ap != devPlat {
			continue
		}
		if aa != "all" && devArch != "" && devArch != "all" && aa != devArch {
			continue
		}
		score := 0
		if ap == devPlat {
			score += 2
		}
		if aa == devArch {
			score += 1
		}
		if score > bestScore {
			bestScore = score
			best = a
		}
	}
	return best
}

func (h *Handler) signArtifactDownload(artifactID uint64, exp int64) string {
	mac := hmac.New(sha256.New, h.signSecret)
	mac.Write([]byte(fmt.Sprintf("art:%d:%d", artifactID, exp)))
	return hex.EncodeToString(mac.Sum(nil))
}

// AgentDownloadArtifact serves an HMAC-signed artifact file to managed devices.
func (h *Handler) AgentDownloadArtifact(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("artifactId"), 10, 64)
	if err != nil || id == 0 {
		c.AbortWithStatus(http.StatusNotFound)
		return
	}
	exp, err := strconv.ParseInt(c.Query("exp"), 10, 64)
	sig := strings.TrimSpace(c.Query("sig"))
	if err != nil || time.Now().Unix() > exp || !hmac.Equal([]byte(sig), []byte(h.signArtifactDownload(id, exp))) {
		c.AbortWithStatus(http.StatusForbidden)
		return
	}
	var art Artifact
	if err := h.db.WithContext(c.Request.Context()).First(&art, "id = ?", id).Error; err != nil {
		c.AbortWithStatus(http.StatusNotFound)
		return
	}
	full := filepath.Join(h.dir, art.StorageName)
	if _, err := os.Stat(full); err != nil {
		c.AbortWithStatus(http.StatusNotFound)
		return
	}
	c.FileAttachment(full, art.Filename)
}

func (h *Handler) saveArtifactFromReader(ctx context.Context, pkg *Package, r io.Reader, origName, platformOverride, archOverride, versionOverride, presetOverride, argsOverride string) (*Artifact, error) {
	filename := sanitizeFilename(origName)
	storageName, err := randomHex(16)
	if err != nil {
		return nil, err
	}
	root, err := h.root(true)
	if err != nil {
		return nil, err
	}
	defer root.Close()

	dst, err := root.OpenFile(storageName, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0600)
	if err != nil {
		return nil, err
	}
	hasher := sha256.New()
	written, copyErr := io.Copy(io.MultiWriter(dst, hasher), io.LimitReader(r, maxPackageUploadBytes+1))
	closeErr := dst.Close()
	if copyErr != nil || closeErr != nil || written <= 0 || written > maxPackageUploadBytes {
		_ = root.Remove(storageName)
		return nil, errors.New("安装包读取失败或超过 512 MiB 限制")
	}

	inspected := InspectPackageFile(filename, filepath.Join(h.dir, storageName))
	plat := normalizePlatform(platformOverride)
	if strings.TrimSpace(platformOverride) == "" {
		plat = inspected.Platform
	}
	arch := normalizeArch(archOverride)
	if strings.TrimSpace(archOverride) == "" {
		arch = inspected.Arch
	}
	ver := strings.TrimSpace(versionOverride)
	if ver == "" {
		ver = inspected.Version
	}
	preset := strings.TrimSpace(presetOverride)
	if preset == "" {
		preset = inspected.InstallPreset
	}
	preset = inferPreset(filename, preset)

	art := Artifact{
		PackageID:     pkg.ID,
		Platform:      plat,
		Arch:          arch,
		Version:       ver,
		Filename:      filename,
		Size:          written,
		SHA256:        hex.EncodeToString(hasher.Sum(nil)),
		InstallPreset: preset,
		InstallArgs:   strings.TrimSpace(argsOverride),
		StorageName:   storageName,
	}
	if err := h.db.WithContext(ctx).Create(&art).Error; err != nil {
		_ = root.Remove(storageName)
		return nil, err
	}

	// Fill empty parent App icon/description/version if newly discovered.
	parentUpdates := map[string]any{}
	if pkg.IconData == "" && inspected.IconData != "" {
		parentUpdates["icon_data"] = inspected.IconData
	}
	if pkg.Description == "" && inspected.Description != "" {
		parentUpdates["description"] = inspected.Description
	}
	if pkg.Version == "" && ver != "" {
		parentUpdates["version"] = ver
	}
	if len(parentUpdates) > 0 {
		_ = h.db.WithContext(ctx).Model(&Package{}).Where("id = ?", pkg.ID).Updates(parentUpdates).Error
	}
	return &art, nil
}

// AddArtifact uploads and attaches a new platform/arch installer to an existing App.
func (h *Handler) AddArtifact(c *gin.Context) {
	pkgID, err := strconv.ParseUint(c.Param("id"), 10, 64)
	if err != nil || pkgID == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的应用 ID")
		return
	}
	var pkg Package
	if err := h.db.WithContext(c.Request.Context()).First(&pkg, "id = ?", pkgID).Error; err != nil {
		response.Fail(c, response.CodeNotFound, "未找到该应用")
		return
	}
	fh, err := c.FormFile("file")
	if err != nil || fh == nil {
		response.Fail(c, response.CodeBadRequest, "请选择要上传的安装包文件")
		return
	}
	src, err := fh.Open()
	if err != nil {
		response.Fail(c, response.CodeBadRequest, "无法读取上传文件")
		return
	}
	defer src.Close()

	art, err := h.saveArtifactFromReader(
		c.Request.Context(),
		&pkg,
		src,
		fh.Filename,
		c.PostForm("platform"),
		c.PostForm("arch"),
		c.PostForm("version"),
		c.PostForm("installPreset"),
		c.PostForm("installArgs"),
	)
	if err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	response.OK(c, art)
}

// AddArtifactFromServerFile attaches an installer from Server File Manager to an existing App.
func (h *Handler) AddArtifactFromServerFile(c *gin.Context) {
	if h.fileSource == nil {
		response.Fail(c, response.CodeInternal, "服务端文件库未就绪")
		return
	}
	pkgID, err := strconv.ParseUint(c.Param("id"), 10, 64)
	if err != nil || pkgID == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的应用 ID")
		return
	}
	var pkg Package
	if err := h.db.WithContext(c.Request.Context()).First(&pkg, "id = ?", pkgID).Error; err != nil {
		response.Fail(c, response.CodeNotFound, "未找到该应用")
		return
	}
	var req struct {
		ServerFilePath string `json:"serverFilePath" binding:"required"`
		Platform       string `json:"platform"`
		Arch           string `json:"arch"`
		Version        string `json:"version"`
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
	art, err := h.saveArtifactFromReader(
		c.Request.Context(),
		&pkg,
		rc,
		origName,
		req.Platform,
		req.Arch,
		req.Version,
		req.InstallPreset,
		req.InstallArgs,
	)
	if err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	response.OK(c, art)
}

// DeleteArtifact removes a single installer artifact from an App.
func (h *Handler) DeleteArtifact(c *gin.Context) {
	pkgID, err := strconv.ParseUint(c.Param("id"), 10, 64)
	artID, err2 := strconv.ParseUint(c.Param("artifactId"), 10, 64)
	if err != nil || err2 != nil || pkgID == 0 || artID == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的参数")
		return
	}
	var art Artifact
	if err := h.db.WithContext(c.Request.Context()).First(&art, "id = ? AND package_id = ?", artID, pkgID).Error; err != nil {
		response.Fail(c, response.CodeNotFound, "未找到该安装包")
		return
	}
	if err := h.db.WithContext(c.Request.Context()).Delete(&Artifact{}, "id = ?", artID).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	if art.StorageName != "" {
		// Only remove physical file if no other record references it.
		var refCnt int64
		_ = h.db.WithContext(c.Request.Context()).Model(&Package{}).Where("storage_name = ?", art.StorageName).Count(&refCnt).Error
		if refCnt == 0 {
			if root, err := h.root(false); err == nil {
				_ = root.Remove(art.StorageName)
				_ = root.Close()
			}
		}
	}
	response.OK(c, gin.H{"id": artID})
}

// MergePackages merges one or more source Apps into a target App, consolidating all their Artifacts.
func (h *Handler) MergePackages(c *gin.Context) {
	var req struct {
		TargetID  uint64   `json:"targetId" binding:"required"`
		SourceIDs []uint64 `json:"sourceIds" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || req.TargetID == 0 || len(req.SourceIDs) == 0 {
		response.Fail(c, response.CodeBadRequest, "请指定目标应用和待合并的源应用")
		return
	}
	var target Package
	if err := h.db.WithContext(c.Request.Context()).First(&target, "id = ?", req.TargetID).Error; err != nil {
		response.Fail(c, response.CodeNotFound, "目标应用不存在")
		return
	}
	moved := 0
	for _, sid := range req.SourceIDs {
		if sid == 0 || sid == req.TargetID {
			continue
		}
		if err := h.db.WithContext(c.Request.Context()).Model(&Artifact{}).
			Where("package_id = ?", sid).
			Update("package_id", req.TargetID).Error; err == nil {
			_ = h.db.WithContext(c.Request.Context()).Delete(&Package{}, "id = ?", sid).Error
			moved++
		}
	}
	h.hydratePackageFull(c.Request.Context(), &target)
	response.OK(c, gin.H{"merged": moved, "package": target})
}
