package branding

import (
	"bytes"
	"context"
	"image"
	"image/png"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"auroraops/internal/config"
	"auroraops/internal/pkg/db"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

func TestBrandingSurvivesDatabaseReopen(t *testing.T) {
	cfg := config.Default().Database
	cfg.Driver = "sqlite"
	cfg.DSN = filepath.Join(t.TempDir(), "site.db")
	openDB := func() *gorm.DB {
		t.Helper()
		gdb, err := db.Open(cfg)
		if err != nil {
			t.Fatal(err)
		}
		return gdb
	}
	closeDB := func(gdb *gorm.DB) {
		t.Helper()
		sqlDB, err := gdb.DB()
		if err != nil {
			t.Fatal(err)
		}
		if err := sqlDB.Close(); err != nil {
			t.Fatal(err)
		}
	}

	first := openDB()
	if err := AutoMigrate(first); err != nil {
		closeDB(first)
		t.Fatal(err)
	}

	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	if err := form.WriteField("name", "独立部署实例"); err != nil {
		t.Fatal(err)
	}
	img, err := form.CreateFormFile("logo", "brand.png")
	if err != nil {
		t.Fatal(err)
	}
	if err := png.Encode(img, image.NewRGBA(image.Rect(0, 0, 4, 2))); err != nil {
		t.Fatal(err)
	}
	if err := form.Close(); err != nil {
		t.Fatal(err)
	}
	handler := gin.New()
	handler.POST("/custom/settings/branding", NewHandler(first).Update)
	req := httptest.NewRequest(http.MethodPost, "/custom/settings/branding", &body)
	req.Header.Set("Content-Type", form.FormDataContentType())
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"code":0`) ||
		!strings.Contains(rec.Body.String(), "/custom/site/branding/logo?v=") {
		t.Fatalf("failed to update brand: %d %s", rec.Code, rec.Body.String())
	}
	closeDB(first)

	second := openDB()
	defer closeDB(second)
	result, err := NewHandler(second).site(context.Background(), "/custom/site/branding")
	if err != nil || result.Name != "独立部署实例" || !strings.HasPrefix(result.LogoURL, "/custom/site/branding/logo?v=") ||
		result.IconURL != "/favicon.ico" {
		t.Fatalf("brand did not persist: %+v %v", result, err)
	}
	router := gin.New()
	router.GET("/custom/site/branding/logo", NewHandler(second).Logo)
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, result.LogoURL, nil))
	if img, err := png.Decode(rec.Body); err != nil || img.Bounds().Dx() != 4 {
		t.Fatalf("logo did not persist: %v", err)
	}
}
