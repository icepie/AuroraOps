// Package appearance manages the public-safe styling of the installation's login page.
package appearance

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type loginAppearance struct {
	ID              int    `gorm:"primaryKey;autoIncrement:false"`
	Layout          string `gorm:"size:8;not null"`
	Background      string `gorm:"size:16;not null"`
	BackgroundColor string `gorm:"size:7;not null"`
	Copyright       string `gorm:"size:120;not null"`
}

type settings struct {
	Layout          string `json:"layout"`
	Background      string `json:"background"`
	BackgroundColor string `json:"backgroundColor"`
	Copyright       string `json:"copyright"`
}

type validationError string

func (e validationError) Error() string { return string(e) }

var hexColor = regexp.MustCompile(`^#[0-9A-Fa-f]{6}$`)

func defaults() loginAppearance {
	return loginAppearance{ID: 1, Layout: "dual", Background: "neutral", Copyright: "© AuroraOps"}
}

func (row loginAppearance) settings() settings {
	return settings{Layout: row.Layout, Background: row.Background, BackgroundColor: row.BackgroundColor, Copyright: row.Copyright}
}

func AutoMigrate(db *gorm.DB) error {
	return db.AutoMigrate(&loginAppearance{})
}

type Handler struct{ db *gorm.DB }

func NewHandler(db *gorm.DB) *Handler { return &Handler{db: db} }

func (h *Handler) Public(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	var row loginAppearance
	err := h.db.WithContext(c.Request.Context()).First(&row, 1).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		row = defaults()
	} else if err != nil {
		response.Fail(c, response.CodeInternal, "读取登录外观失败")
		return
	}
	// Apply the same safety envelope when loading persisted data, including
	// data created by older versions or edited outside this API.
	if err := normalize(&row); err != nil {
		row = defaults()
	}
	response.OK(c, row.settings())
}

func normalize(row *loginAppearance) error {
	switch row.Layout {
	case "dual", "single":
	default:
		return validationError("请选择双栏或单栏登录布局")
	}
	switch row.Background {
	case "neutral", "slate", "blue", "warm":
		row.BackgroundColor = ""
	case "custom":
		if !hexColor.MatchString(row.BackgroundColor) {
			return validationError("自定义背景只支持六位十六进制颜色，例如 #eef2ff")
		}
		row.BackgroundColor = strings.ToLower(row.BackgroundColor)
	default:
		return validationError("请选择有效的背景样式")
	}
	row.Copyright = strings.TrimSpace(row.Copyright)
	if !utf8.ValidString(row.Copyright) || utf8.RuneCountInString(row.Copyright) > 120 ||
		strings.IndexFunc(row.Copyright, unicode.IsControl) >= 0 {
		return validationError("版权文字不能超过 120 个字符或包含控制字符")
	}
	return nil
}

func decodePatch(raw map[string]json.RawMessage) (map[string]string, error) {
	if len(raw) == 0 {
		return nil, validationError("请至少提供一项登录外观设置")
	}
	p := make(map[string]string, len(raw))
	for key, value := range raw {
		switch key {
		case "layout", "background", "backgroundColor", "copyright":
		default:
			return nil, validationError("不支持的登录外观设置")
		}
		var s string
		if string(value) == "null" || json.Unmarshal(value, &s) != nil {
			return nil, validationError("登录外观设置必须是字符串")
		}
		p[key] = s
	}
	if v, ok := p["backgroundColor"]; ok && v != "" && !hexColor.MatchString(v) {
		return nil, validationError("自定义背景只支持六位十六进制颜色，例如 #eef2ff")
	}
	return p, nil
}

func (h *Handler) save(ctx context.Context, p map[string]string) (settings, error) {
	var row loginAppearance
	err := h.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		// Establish the singleton before locking. The UPSERT handles first-run
		// races across processes on both SQLite and MySQL without overwrites.
		seed := defaults()
		if err := tx.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "id"}}, DoNothing: true}).Create(&seed).Error; err != nil {
			return err
		}
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&row, 1).Error; err != nil {
			return err
		}
		for key, value := range p {
			switch key {
			case "layout":
				row.Layout = value
			case "background":
				row.Background = value
			case "backgroundColor":
				row.BackgroundColor = value
			case "copyright":
				row.Copyright = value
			}
		}
		if err := normalize(&row); err != nil {
			return err
		}
		return tx.Model(&row).Select("layout", "background", "background_color", "copyright").Updates(&row).Error
	})
	return row.settings(), err
}

// Update must be mounted behind authenticated, current super-role authorization.
func (h *Handler) Update(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	limited := http.MaxBytesReader(c.Writer, c.Request.Body, 4<<10)
	decoder := json.NewDecoder(limited)
	var raw map[string]json.RawMessage
	if err := decoder.Decode(&raw); err != nil || decoder.Decode(new(any)) != io.EOF {
		response.Fail(c, response.CodeBadRequest, "登录外观设置格式有误")
		return
	}
	patch, err := decodePatch(raw)
	if err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	data, err := h.save(c.Request.Context(), patch)
	if err != nil {
		var invalid validationError
		if errors.As(err, &invalid) {
			response.Fail(c, response.CodeBadRequest, invalid.Error())
		} else {
			response.Fail(c, response.CodeInternal, "保存登录外观失败")
		}
		return
	}
	response.OK(c, data)
}
