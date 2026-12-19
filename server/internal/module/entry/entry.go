package entry

import (
	"errors"
	"fmt"
	"net/http"
	"os"
	"regexp"
	"strings"

	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const DefaultPath = "/admin"

var valid = regexp.MustCompile("^/[a-z][a-z0-9-]{1,47}$")
var reserved = map[string]bool{
	"/api": true, "/assets": true, "/healthz": true, "/downloads": true, "/metrics": true,
	"/public": true, "/third-party": true, "/site": true, "/robots": true, "/favicon": true, "/settings": true,
}

type setting struct {
	ID      uint   `gorm:"primaryKey;autoIncrement:false"`
	Active  string `gorm:"size:48;not null"`
	Pending string `gorm:"size:48;not null"`
}

func (setting) TableName() string { return "aurora_entry_settings" }

type Handler struct {
	db        *gorm.DB
	forced    string
	apiPrefix string
}

type Status struct {
	Active  string `json:"active"`
	Pending string `json:"pending,omitempty"`
	Locked  bool   `json:"locked"`
}

func AutoMigrate(db *gorm.DB) error { return db.AutoMigrate(&setting{}) }

func NewHandler(db *gorm.DB, apiPrefix string) (*Handler, error) {
	forced := strings.TrimSpace(os.Getenv("AURORA_ADMIN_ENTRY_OVERRIDE"))
	h := &Handler{db: db, forced: forced, apiPrefix: apiPrefix}
	if forced != "" && !h.validPath(forced) {
		return nil, fmt.Errorf("invalid AURORA_ADMIN_ENTRY_OVERRIDE")
	}
	return h, nil
}

func (h *Handler) validPath(path string) bool {
	if path == DefaultPath {
		return true
	}
	return valid.MatchString(path) && !reserved[path] && path != h.apiPrefix &&
		!strings.HasPrefix(h.apiPrefix, path+"/")
}

func (h *Handler) status(db *gorm.DB) (Status, error) {
	if h.forced != "" {
		return Status{Active: h.forced, Locked: true}, nil
	}
	var row setting
	err := db.First(&row, 1).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return Status{Active: DefaultPath}, nil
	}
	if err != nil {
		return Status{}, err
	}
	if !h.validPath(row.Active) || (row.Pending != "" && !h.validPath(row.Pending)) {
		return Status{}, errors.New("invalid stored entry")
	}
	return Status{Active: row.Active, Pending: row.Pending}, nil
}

func (h *Handler) Public(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	s, err := h.status(h.db.WithContext(c.Request.Context()))
	if err != nil {
		response.Fail(c, 500, "无法读取后台入口设置")
		return
	}
	response.OK(c, gin.H{"active": s.Active})
}

func (h *Handler) Admin(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	s, err := h.status(h.db.WithContext(c.Request.Context()))
	if err != nil {
		response.Fail(c, 500, "无法读取后台入口设置")
		return
	}
	response.OK(c, s)
}

func (h *Handler) Allow(c *gin.Context, path string) bool {
	if !h.validPath(path) {
		return false
	}
	s, err := h.status(h.db.WithContext(c.Request.Context()))
	return err == nil && (path == s.Active || path == s.Pending)
}

func (h *Handler) Update(c *gin.Context) {
	var req struct {
		Action string `json:"action"`
		Path   string `json:"path"`
	}
	if h.forced != "" {
		response.Fail(c, 409, "部署端已锁定入口")
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 1024)
	if c.ShouldBindJSON(&req) != nil {
		response.Fail(c, 400, "无效的入口设置")
		return
	}
	db := h.db.WithContext(c.Request.Context())
	if req.Action == "stage" {
		if !h.validPath(req.Path) {
			response.Fail(c, 400, "入口必须是未保留的单段小写路径")
			return
		}
		s, err := h.status(db)
		if err != nil {
			response.Fail(c, 500, "无法读取后台入口设置")
			return
		}
		pending := req.Path
		if pending == s.Active {
			pending = ""
		}
		row := setting{ID: 1, Active: s.Active, Pending: pending}
		if err := db.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "id"}}, DoUpdates: clause.AssignmentColumns([]string{"pending"})}).Create(&row).Error; err != nil {
			response.Fail(c, 500, "无法保存入口")
			return
		}
	} else if req.Action == "confirm" || req.Action == "cancel" {
		if !h.validPath(req.Path) {
			response.Fail(c, 400, "待确认入口不正确")
			return
		}
		values := map[string]any{"pending": ""}
		if req.Action == "confirm" {
			if c.GetHeader("X-Aurora-Entry") != req.Path {
				response.Fail(c, 400, "请从新入口登录后再确认")
				return
			}
			values["active"] = req.Path
		}
		result := db.Model(&setting{}).Where("id = ? AND pending = ?", 1, req.Path).Updates(values)
		if result.Error != nil {
			response.Fail(c, 500, "无法保存入口")
			return
		}
		if result.RowsAffected != 1 {
			response.Fail(c, 409, "待确认入口已经变更，请刷新")
			return
		}
	} else {
		response.Fail(c, 400, "无效的操作")
		return
	}
	h.Admin(c)
}
