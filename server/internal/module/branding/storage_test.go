package branding

import (
	"bytes"
	"context"
	"errors"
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
)

type testStore struct {
	objects  map[string][]byte
	failIcon bool
}

func (s *testStore) Put(_ context.Context, key string, data []byte) error {
	if s.failIcon && strings.Contains(key, "/icon/") {
		return errors.New("upstream credential detail")
	}
	s.objects[key] = bytes.Clone(data)
	return nil
}

func (s *testStore) Get(_ context.Context, key string) ([]byte, error) {
	data, ok := s.objects[key]
	if !ok {
		return nil, errors.New("upstream credential detail")
	}
	return data, nil
}

func TestBrandingStorageCutoverAndFailure(t *testing.T) {
	cfg := config.Default().Database
	cfg.Driver = "sqlite"
	cfg.DSN = filepath.Join(t.TempDir(), "site.db")
	gdb, err := db.Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := gdb.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer sqlDB.Close()
	// A pre-S3 installation schema existed before the reference columns.
	if err := gdb.Exec("CREATE TABLE hg_installation_brand (id INTEGER PRIMARY KEY, name TEXT, version TEXT, logo BLOB, icon BLOB, has_logo NUMERIC, has_icon NUMERIC)").Error; err != nil {
		t.Fatal(err)
	}
	var old bytes.Buffer
	if err := png.Encode(&old, image.NewRGBA(image.Rect(0, 0, 3, 2))); err != nil {
		t.Fatal(err)
	}
	if err := gdb.Exec("INSERT INTO hg_installation_brand (id, name, version, logo, has_logo) VALUES (1, 'Existing', 'old', ?, true)", old.Bytes()).Error; err != nil {
		t.Fatal(err)
	}
	if err := AutoMigrate(gdb); err != nil {
		t.Fatal(err)
	}
	route := func(h *Handler) *gin.Engine {
		r := gin.New()
		r.POST("/admin/settings/branding", h.Update)
		r.GET("/admin/site/branding/logo", h.Logo)
		r.GET("/admin/site/branding/icon", h.Icon)
		return r
	}
	store := &testStore{objects: map[string][]byte{}}
	router := route(NewHandler(gdb).WithImageStore(store))
	get := func(r *gin.Engine, kind string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/admin/site/branding/"+kind, nil))
		return rec
	}
	if result := get(router, "logo"); result.Code != http.StatusOK || !bytes.Equal(result.Body.Bytes(), old.Bytes()) {
		t.Fatal("previous SQL image not readable after S3 config")
	}
	post := func(r *gin.Engine, icon bool) *httptest.ResponseRecorder {
		t.Helper()
		var raw bytes.Buffer
		form := multipart.NewWriter(&raw)
		if err := form.WriteField("name", "New name"); err != nil {
			t.Fatal(err)
		}
		kinds := []string{"logo"}
		if icon {
			kinds = append(kinds, "icon")
		}
		for _, kind := range kinds {
			f, err := form.CreateFormFile(kind, "new.png")
			if err != nil {
				t.Fatal(err)
			}
			if err := png.Encode(f, image.NewRGBA(image.Rect(0, 0, 4, 2))); err != nil {
				t.Fatal(err)
			}
		}
		if err := form.Close(); err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(http.MethodPost, "/admin/settings/branding", &raw)
		req.Header.Set("Content-Type", form.FormDataContentType())
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		return rec
	}
	store.failIcon = true
	if rec := post(router, true); !strings.Contains(rec.Body.String(), `"code":500`) ||
		strings.Contains(rec.Body.String(), "upstream") {
		t.Fatal("S3 failure must not leak backend detail or claim success")
	}
	row := installationBrand{}
	if err := gdb.First(&row, 1).Error; err != nil || row.Version != "old" || row.Name != "Existing" {
		t.Fatalf("partial update published despite failed icon: %v", err)
	}
	store.failIcon = false
	if rec := post(router, true); !strings.Contains(rec.Body.String(), `"code":0`) {
		t.Fatalf("S3 update failed: %s", rec.Body.String())
	}
	row = installationBrand{}
	if err := gdb.First(&row, 1).Error; err != nil || row.LogoObject == "" || row.IconObject == "" || row.Logo != nil || row.Icon != nil {
		t.Fatalf("SQL must retain references but no PNG bytes: %v", err)
	}
	if rec := get(router, "icon"); rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), store.objects[row.IconObject]) {
		t.Fatal("S3 icon not relayed through app")
	}
	store.objects[row.LogoObject] = old.Bytes()
	if rec := get(router, "logo"); rec.Code != http.StatusServiceUnavailable || rec.Body.Len() != 0 {
		t.Fatal("stale/mismatched logo must not be served")
	}
	localRouter := route(NewHandler(gdb))
	if rec := get(localRouter, "icon"); rec.Code != http.StatusServiceUnavailable {
		t.Fatal("switching off S3 silently masked an S3-backed image")
	}
	if rec := post(localRouter, false); !strings.Contains(rec.Body.String(), `"code":0`) {
		t.Fatal("could not re-upload a local image after removing S3")
	}
	if rec := get(localRouter, "logo"); rec.Code != http.StatusOK {
		t.Fatal("could not read re-uploaded local image after removing S3")
	}
}
