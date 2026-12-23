package software

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"auroraops/internal/middleware"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

const aospkgFormatVersion = 1

type ExportManifest struct {
	FormatVersion int               `json:"formatVersion"`
	ExportedAt    string            `json:"exportedAt"`
	Packages      []ExportedPackage `json:"packages"`
}

type ExportedPackage struct {
	Name                string           `json:"name"`
	Version             string           `json:"version"`
	Category            string           `json:"category"`
	Description         string           `json:"description"`
	IconData            string           `json:"iconData,omitempty"`
	Platform            string           `json:"platform"`
	Arch                string           `json:"arch"`
	Filename            string           `json:"filename"`
	Size                int64            `json:"size"`
	SHA256              string           `json:"sha256"`
	InstallPreset       string           `json:"installPreset"`
	InstallArgs         string           `json:"installArgs"`
	InstallScripts      []PlatformScript `json:"installScripts,omitempty"`
	AutoInstallOnEnroll bool             `json:"autoInstallOnEnroll"`
	AutoInstallOnOnline bool             `json:"autoInstallOnOnline"`
	BlobPath            string           `json:"blobPath,omitempty"`
}

// ExportPackages exports one or more packages (metadata, icons, custom scripts, blobs) as a single .aospkg bundle.
func (h *Handler) ExportPackages(c *gin.Context) {
	var req struct {
		PackageIDs []uint64 `json:"packageIds"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || len(req.PackageIDs) == 0 {
		response.Fail(c, response.CodeBadRequest, "请选择至少一个要导出的软件包")
		return
	}
	var pkgs []Package
	if err := h.db.WithContext(c.Request.Context()).Where("id IN ?", req.PackageIDs).Order("id ASC").Find(&pkgs).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	if len(pkgs) == 0 {
		response.Fail(c, response.CodeNotFound, "未找到可导出的软件包")
		return
	}
	root, err := h.root(true)
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	defer root.Close()

	bundleName := fmt.Sprintf("auroraops-software-%s.aospkg", time.Now().Format("20060102-150405"))
	if len(pkgs) == 1 {
		bundleName = sanitizeFilename(pkgs[0].Name) + ".aospkg"
	}

	c.Header("Content-Type", "application/octet-stream")
	c.Header("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, bundleName))
	c.Status(http.StatusOK)

	zw := zip.NewWriter(c.Writer)
	defer zw.Close()

	manifest := ExportManifest{
		FormatVersion: aospkgFormatVersion,
		ExportedAt:    time.Now().UTC().Format(time.RFC3339),
		Packages:      make([]ExportedPackage, 0, len(pkgs)),
	}
	writtenBlobs := map[string]bool{}

	for i := range pkgs {
		pkgs[i].hydrateScripts()
		p := pkgs[i]
		ep := ExportedPackage{
			Name:                p.Name,
			Version:             p.Version,
			Category:            p.Category,
			Description:         p.Description,
			IconData:            p.IconData,
			Platform:            p.Platform,
			Arch:                p.Arch,
			Filename:            p.Filename,
			Size:                p.Size,
			SHA256:              p.SHA256,
			InstallPreset:       p.InstallPreset,
			InstallArgs:         p.InstallArgs,
			InstallScripts:      p.InstallScripts,
			AutoInstallOnEnroll: p.AutoInstallOnEnroll,
			AutoInstallOnOnline: p.AutoInstallOnOnline,
		}
		if p.StorageName != "" && p.SHA256 != "" {
			blobPath := "blobs/" + p.SHA256
			ep.BlobPath = blobPath
			if !writtenBlobs[blobPath] {
				f, ferr := root.Open(p.StorageName)
				if ferr == nil {
					w, werr := zw.CreateHeader(&zip.FileHeader{
						Name:   blobPath,
						Method: zip.Store, // Installers are already compressed; store for speed.
					})
					if werr == nil {
						_, _ = io.Copy(w, f)
						writtenBlobs[blobPath] = true
					}
					_ = f.Close()
				}
			}
		}
		manifest.Packages = append(manifest.Packages, ep)
	}

	mw, err := zw.Create("manifest.json")
	if err == nil {
		enc := json.NewEncoder(mw)
		enc.SetIndent("", "  ")
		_ = enc.Encode(manifest)
	}
}

// ImportPackages imports a .aospkg bundle exported from another AuroraOps server.
func (h *Handler) ImportPackages(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxPackageUploadBytes*2)
	fh, err := c.FormFile("file")
	if err != nil || fh == nil {
		response.Fail(c, response.CodeBadRequest, "请选择 .aospkg 配置包文件")
		return
	}
	conflict := strings.ToLower(strings.TrimSpace(c.PostForm("conflict")))
	if conflict == "" {
		conflict = "skip"
	}

	tmp, err := os.CreateTemp("", "aurora-import-*.aospkg")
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
	_, copyErr := io.Copy(tmp, src)
	_ = src.Close()
	_ = tmp.Close()
	if copyErr != nil {
		response.Fail(c, response.CodeBadRequest, "读取导入文件失败")
		return
	}

	zr, err := zip.OpenReader(tmpPath)
	if err != nil {
		response.Fail(c, response.CodeBadRequest, "无效的 .aospkg 归档文件")
		return
	}
	defer zr.Close()

	filesByName := make(map[string]*zip.File, len(zr.File))
	for _, f := range zr.File {
		filesByName[f.Name] = f
	}
	mf, ok := filesByName["manifest.json"]
	if !ok {
		response.Fail(c, response.CodeBadRequest, "配置包缺少 manifest.json")
		return
	}
	mrc, err := mf.Open()
	if err != nil {
		response.Fail(c, response.CodeBadRequest, "无法读取 manifest.json")
		return
	}
	var manifest ExportManifest
	err = json.NewDecoder(io.LimitReader(mrc, 8<<20)).Decode(&manifest)
	_ = mrc.Close()
	if err != nil || manifest.FormatVersion != aospkgFormatVersion || len(manifest.Packages) == 0 {
		response.Fail(c, response.CodeBadRequest, "manifest.json 格式无效或版本不兼容")
		return
	}

	root, err := h.root(true)
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	defer root.Close()

	createdBy := ""
	if claims, ok := middleware.CurrentClaims(c); ok && claims != nil {
		createdBy = claims.Username
	}

	imported := make([]Package, 0, len(manifest.Packages))
	skipped := 0

	for _, ep := range manifest.Packages {
		if strings.TrimSpace(ep.Name) == "" {
			skipped++
			continue
		}
		var existing Package
		hasExisting := h.db.WithContext(c.Request.Context()).
			Where("name = ? AND version = ? AND platform = ? AND arch = ?", ep.Name, ep.Version, ep.Platform, ep.Arch).
			First(&existing).Error == nil
		if hasExisting && conflict == "skip" {
			skipped++
			continue
		}

		storageName := ""
		var size int64
		shaHex := strings.ToLower(strings.TrimSpace(ep.SHA256))

		if ep.BlobPath != "" {
			bf, ok := filesByName[ep.BlobPath]
			if !ok {
				skipped++
				continue
			}
			brc, err := bf.Open()
			if err != nil {
				skipped++
				continue
			}
			sn, _ := randomHex(16)
			dst, err := root.OpenFile(sn, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0600)
			if err != nil {
				_ = brc.Close()
				skipped++
				continue
			}
			h256 := sha256.New()
			n, cerr := io.Copy(io.MultiWriter(dst, h256), io.LimitReader(brc, maxPackageUploadBytes+1))
			_ = dst.Close()
			_ = brc.Close()
			actualSha := hex.EncodeToString(h256.Sum(nil))
			if cerr != nil || n > maxPackageUploadBytes || (shaHex != "" && actualSha != shaHex) {
				_ = root.Remove(sn)
				skipped++
				continue
			}
			storageName = sn
			size = n
			shaHex = actualSha
		}

		scriptsJSON, _ := json.Marshal(ep.InstallScripts)
		cat := strings.TrimSpace(ep.Category)
		if cat == "" {
			cat = "其他"
		}
		pkg := Package{
			Name:                strings.TrimSpace(ep.Name),
			Version:             strings.TrimSpace(ep.Version),
			Category:            cat,
			Description:         strings.TrimSpace(ep.Description),
			IconData:            ep.IconData,
			Platform:            normalizePlatform(ep.Platform),
			Arch:                normalizeArch(ep.Arch),
			Filename:            sanitizeFilename(ep.Filename),
			Size:                size,
			SHA256:              shaHex,
			InstallPreset:       ep.InstallPreset,
			InstallArgs:         ep.InstallArgs,
			InstallScriptsJSON:  string(scriptsJSON),
			AutoInstallOnEnroll: ep.AutoInstallOnEnroll,
			AutoInstallOnOnline: ep.AutoInstallOnOnline,
			StorageName:         storageName,
			CreatedBy:           createdBy,
		}
		if hasExisting && conflict == "overwrite" {
			oldStorage := existing.StorageName
			pkg.ID = existing.ID
			pkg.CreatedAt = existing.CreatedAt
			if err := h.db.WithContext(c.Request.Context()).Save(&pkg).Error; err != nil {
				if storageName != "" {
					_ = root.Remove(storageName)
				}
				skipped++
				continue
			}
			if oldStorage != "" && oldStorage != storageName {
				_ = root.Remove(oldStorage)
			}
		} else {
			if err := h.db.WithContext(c.Request.Context()).Create(&pkg).Error; err != nil {
				if storageName != "" {
					_ = root.Remove(storageName)
				}
				skipped++
				continue
			}
		}
		pkg.hydrateScripts()
		imported = append(imported, pkg)
	}

	response.OK(c, gin.H{
		"imported": len(imported),
		"skipped":  skipped,
		"list":     imported,
	})
}
