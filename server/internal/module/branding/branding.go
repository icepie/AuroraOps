package branding

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"image"
	_ "image/jpeg"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"strings"
	"unicode"
	"unicode/utf8"

	"auroraops/internal/pkg/response"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const (
	maxUpload  = 2 << 20
	maxRequest = 2*maxUpload + (64 << 10)
	maxLogo    = 1024
	maxIcon    = 512
)

type installationBrand struct {
	ID         int `gorm:"primaryKey;autoIncrement:false"`
	Name       string
	Version    string
	Logo       []byte
	Icon       []byte
	HasLogo    bool
	HasIcon    bool
	LogoObject string `gorm:"size:128"`
	IconObject string `gorm:"size:128"`
}

func AutoMigrate(db *gorm.DB) error {
	return db.AutoMigrate(&installationBrand{})
}

type siteBrand struct {
	Name    string `json:"name"`
	LogoURL string `json:"logoUrl"`
	IconURL string `json:"iconUrl"`
	Version string `json:"version"`
}

type imageStore interface {
	Put(context.Context, string, []byte) error
	Get(context.Context, string) ([]byte, error)
}

type Handler struct {
	db    *gorm.DB
	store imageStore
}

func NewHandler(db *gorm.DB) *Handler { return &Handler{db: db} }

func (h *Handler) WithImageStore(store imageStore) *Handler {
	h.store = store
	return h
}

func objectKey(kind string, data []byte) string {
	return fmt.Sprintf("branding/%s/%x.png", kind, sha256.Sum256(data))
}

func (h *Handler) site(ctx context.Context, path string) (siteBrand, error) {
	result := siteBrand{
		Name: "AuroraOps", LogoURL: "/assets/auroraops-mark.svg",
		IconURL: "/favicon.ico", Version: "default",
	}
	var current installationBrand
	err := h.db.WithContext(ctx).Select("name", "version", "has_logo", "has_icon").First(&current, 1).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return result, nil
	}
	if err != nil {
		return result, err
	}
	result.Name, result.Version = current.Name, current.Version
	if current.HasLogo {
		result.LogoURL = path + "/logo?v=" + current.Version
	}
	if current.HasIcon {
		result.IconURL = path + "/icon?v=" + current.Version
	}
	return result, nil
}

func (h *Handler) Site(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	h.respond(c, c.FullPath())
}

func (h *Handler) respond(c *gin.Context, sitePath string) {
	result, err := h.site(c.Request.Context(), sitePath)
	if err != nil {
		response.Fail(c, response.CodeInternal, "读取品牌设置失败")
		return
	}
	response.OK(c, result)
}

func (h *Handler) Logo(c *gin.Context) { h.serveImage(c, "logo") }
func (h *Handler) Icon(c *gin.Context) { h.serveImage(c, "icon") }

func (h *Handler) serveImage(c *gin.Context, column string) {
	c.Header("X-Content-Type-Options", "nosniff")
	c.Header("Cache-Control", "no-cache")
	var row installationBrand
	err := h.db.WithContext(c.Request.Context()).Select(column, column+"_object").First(&row, 1).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		c.Status(http.StatusNotFound)
		return
	}
	if err != nil {
		c.Status(http.StatusInternalServerError)
		return
	}
	data, ref := row.Logo, row.LogoObject
	if column == "icon" {
		data, ref = row.Icon, row.IconObject
	}
	if ref != "" {
		if h.store == nil {
			c.Status(http.StatusServiceUnavailable)
			return
		}
		data, err = h.store.Get(c.Request.Context(), ref)
		if err != nil || len(data) == 0 || len(data) > maxUpload || objectKey(column, data) != ref {
			c.Status(http.StatusServiceUnavailable)
			return
		}
	}
	if len(data) == 0 {
		c.Status(http.StatusNotFound)
		return
	}
	c.Data(http.StatusOK, "image/png", data)
}

func (h *Handler) Update(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxRequest)
	if err := c.Request.ParseMultipartForm(maxRequest); err != nil {
		response.Fail(c, response.CodeBadRequest, "请提交有效的品牌设置表单")
		return
	}
	form := c.Request.MultipartForm
	defer form.RemoveAll()
	name, err := brandingName(form)
	if err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	logo, setLogo, err := brandingImage(form, "logo", "resetLogo", maxLogo)
	if err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	icon, setIcon, err := brandingImage(form, "icon", "resetIcon", maxIcon)
	if err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}

	var versionBytes [16]byte
	rand.Read(versionBytes[:])
	version := hex.EncodeToString(versionBytes[:])
	row := installationBrand{
		ID: 1, Name: name, Version: version,
		Logo: logo, HasLogo: len(logo) > 0,
		Icon: icon, HasIcon: len(icon) > 0,
	}
	// Upload immutable blobs before publishing references. No DB update occurs
	// until both uploads succeed; an interruption can only leave an unreferenced
	// object. Do not eagerly delete blobs another live request may reference.
	if h.store != nil {
		for _, asset := range []struct {
			kind string
			blob *[]byte
			ref  *string
		}{
			{"logo", &row.Logo, &row.LogoObject},
			{"icon", &row.Icon, &row.IconObject},
		} {
			if len(*asset.blob) == 0 {
				continue
			}
			key := objectKey(asset.kind, *asset.blob)
			if err := h.store.Put(c.Request.Context(), key, *asset.blob); err != nil {
				response.Fail(c, response.CodeInternal, "保存品牌图片到对象存储失败")
				return
			}
			*asset.blob, *asset.ref = nil, key
		}
	}
	update := []string{"name", "version"}
	if setLogo {
		update = append(update, "logo", "has_logo", "logo_object")
	}
	if setIcon {
		update = append(update, "icon", "has_icon", "icon_object")
	}
	db := h.db.WithContext(c.Request.Context())
	if err := db.Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: "id"}}, DoUpdates: clause.AssignmentColumns(update),
	}).Create(&row).Error; err != nil {
		response.Fail(c, response.CodeInternal, "保存品牌设置失败")
		return
	}
	h.respond(c, strings.TrimSuffix(c.FullPath(), "/settings/branding")+"/site/branding")
}

func brandingName(form *multipart.Form) (string, error) {
	for key := range form.File {
		if key != "logo" && key != "icon" {
			return "", errors.New("存在未知的品牌文件字段")
		}
	}
	for key := range form.Value {
		if key != "name" && key != "resetLogo" && key != "resetIcon" {
			return "", errors.New("存在未知的品牌设置字段")
		}
	}
	if len(form.Value["name"]) != 1 {
		return "", errors.New("请填写软件名称")
	}
	name := strings.TrimSpace(form.Value["name"][0])
	if name == "" || !utf8.ValidString(name) || utf8.RuneCountInString(name) > 80 || strings.ContainsFunc(name, unicode.IsControl) {
		return "", errors.New("软件名称须为 1–80 个字符且不能包含控制字符")
	}
	return name, nil
}

func brandingImage(form *multipart.Form, field, resetField string, limit int) ([]byte, bool, error) {
	files, resets := form.File[field], form.Value[resetField]
	if len(files) > 1 || len(resets) > 1 || (len(resets) == 1 && resets[0] != "true") ||
		(len(resets) > 0 && len(files) > 0) {
		return nil, false, fmt.Errorf("%s：只能上传一张图片或恢复默认", field)
	}
	if len(files) == 0 {
		return nil, len(resets) == 1, nil
	}
	data, err := decodeImage(files[0], limit)
	if err != nil {
		return nil, false, fmt.Errorf("%s：%w", field, err)
	}
	return data, true, nil
}

func decodeImage(file *multipart.FileHeader, limit int) ([]byte, error) {
	if file.Size == 0 || file.Size > maxUpload {
		return nil, errors.New("图片大小不得超过 2 MiB")
	}
	reader, err := file.Open()
	if err != nil {
		return nil, errors.New("无法读取图片")
	}
	defer reader.Close()
	raw, err := io.ReadAll(io.LimitReader(reader, maxUpload+1))
	if err != nil || len(raw) > maxUpload {
		return nil, errors.New("图片大小不得超过 2 MiB")
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil || (format != "png" && format != "jpeg") {
		return nil, errors.New("只支持 PNG 或 JPEG 图片")
	}
	if cfg.Width < 1 || cfg.Height < 1 || cfg.Width > limit || cfg.Height > limit {
		return nil, fmt.Errorf("图片尺寸不得超过 %d × %d", limit, limit)
	}
	img, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil, errors.New("图片损坏或无法解码")
	}
	var clean bytes.Buffer
	if err := png.Encode(&clean, img); err != nil {
		return nil, errors.New("无法处理图片")
	}
	if clean.Len() > maxUpload {
		return nil, errors.New("转换后的 PNG 图片不得超过 2 MiB")
	}
	return clean.Bytes(), nil
}
