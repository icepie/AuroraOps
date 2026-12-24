package releases

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/schema"
)

func TestReleaseLifecycle(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "aurora.db")), &gorm.Config{NamingStrategy: schema.NamingStrategy{TablePrefix: "hg_"}})
	if err != nil {
		t.Fatal(err)
	}
	if err := AutoMigrate(db); err != nil {
		t.Fatal(err)
	}
	if !db.Migrator().HasTable("hg_releases") {
		t.Fatal("expected configured table prefix")
	}
	dir := filepath.Join(t.TempDir(), "artifacts")
	h, err := NewHandler(db, dir, "/admin")
	if err != nil {
		t.Fatal(err)
	}
	h.maxBytes = 64
	engine := gin.New()
	engine.GET("/admin/site/releases", h.PublicList)
	engine.GET("/admin/site/releases/:id/download", h.Download)
	engine.HEAD("/admin/site/releases/:id/download", h.Download)
	engine.GET("/admin/settings/releases", h.AdminList)
	engine.POST("/admin/settings/releases", h.Create)
	engine.POST("/admin/settings/releases/:id/publish", h.Publish)
	engine.POST("/admin/settings/releases/:id/unpublish", h.Unpublish)
	req := func(method, path string) *httptest.ResponseRecorder {
		t.Helper()
		w := httptest.NewRecorder()
		engine.ServeHTTP(w, httptest.NewRequest(method, path, nil))
		return w
	}
	const public = "/admin/site/releases"
	const settings = "/admin/settings/releases"
	list := func(path string) []releaseView {
		t.Helper()
		var e struct {
			Code int
			Data struct{ List []releaseView }
		}
		if err := json.Unmarshal(req("GET", path).Body.Bytes(), &e); err != nil || e.Code != 0 || e.Data.List == nil {
			t.Fatalf("invalid list response: %+v, %v", e, err)
		}
		return e.Data.List
	}
	type envelope struct {
		Code int
		Data releaseView
	}
	upload := func(filename, body string) envelope {
		t.Helper()
		var buf bytes.Buffer
		form := multipart.NewWriter(&buf)
		for key, val := range map[string]string{"version": "1.2.3", "platform": "linux", "arch": "arm64", "notes": "用于端到端测试"} {
			if err := form.WriteField(key, val); err != nil {
				t.Fatal(err)
			}
		}
		part, err := form.CreateFormFile("artifact", filename)
		if err != nil {
			t.Fatal(err)
		}
		fmt.Fprint(part, body)
		if err := form.Close(); err != nil {
			t.Fatal(err)
		}
		request := httptest.NewRequest("POST", settings, &buf)
		request.Header.Set("Content-Type", form.FormDataContentType())
		w := httptest.NewRecorder()
		engine.ServeHTTP(w, request)
		var e envelope
		if err := json.Unmarshal(w.Body.Bytes(), &e); err != nil {
			t.Fatal(err)
		}
		return e
	}

	if len(list(public)) != 0 {
		t.Fatal("fresh install must be empty")
	}
	if e := upload("../path.deb", "hello"); e.Code != 400 {
		t.Fatalf("path traversal filename accepted: %+v", e)
	}
	if e := upload("client.deb", string(bytes.Repeat([]byte{'a'}, 65))); e.Code != 400 {
		t.Fatalf("oversize upload accepted: %+v", e)
	}
	if entries, err := os.ReadDir(dir); err != nil || len(entries) != 0 {
		t.Fatalf("rejected upload leaked artifact: %v %v", entries, err)
	}
	const fixture = "harmless installer fixture"
	draft := upload("client.deb", fixture)
	if draft.Code != 0 || draft.Data.ID == "" || draft.Data.Published || draft.Data.DownloadURL != "" ||
		draft.Data.SHA256 != fmt.Sprintf("%x", sha256.Sum256([]byte(fixture))) {
		t.Fatalf("invalid draft: %+v", draft)
	}
	if len(list(public)) != 0 || len(list(settings)) != 1 {
		t.Fatal("draft visibility is wrong")
	}
	if e := upload("duplicate.deb", "duplicate"); e.Code != 400 {
		t.Fatalf("duplicate selected version was accepted: %+v", e)
	}
	for _, item := range []struct {
		name string
		perm os.FileMode
	}{{dir, 0700}, {filepath.Join(dir, draft.Data.ID), 0600}} {
		info, err := os.Stat(item.name)
		if err != nil || info.Mode().Perm() != item.perm {
			t.Fatalf("artifact permissions: %v %v", info, err)
		}
	}
	download := public + "/" + draft.Data.ID + "/download"
	if w := req("GET", download); w.Code != 404 {
		t.Fatalf("draft download exposed: %d", w.Code)
	}
	if w := req("POST", settings+"/"+draft.Data.ID+"/publish"); w.Code != http.StatusOK {
		t.Fatalf("publish: %d %s", w.Code, w.Body)
	}
	published := list(public)
	if len(published) != 1 || !published[0].Published || published[0].PublishedAt == nil || published[0].DownloadURL != download {
		t.Fatalf("invalid published list: %+v", published)
	}
	if w := req("GET", download); w.Code != 200 || w.Body.String() != fixture || w.Header().Get("Content-Type") != "application/octet-stream" ||
		w.Header().Get("Content-Disposition") != "attachment; filename=auroraops-1.2.3-linux-arm64.deb" || w.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("invalid download: %d %v %s", w.Code, w.Header(), w.Body)
	}
	if w := req("HEAD", download); w.Code != 200 || w.Body.Len() != 0 || w.Header().Get("Content-Length") != fmt.Sprint(len(fixture)) {
		t.Fatalf("invalid HEAD: %d %v %s", w.Code, w.Header(), w.Body)
	}
	if w := req("POST", settings+"/"+draft.Data.ID+"/unpublish"); w.Code != 200 {
		t.Fatalf("unpublish: %d", w.Code)
	}
	if len(list(public)) != 0 || req("GET", download).Code != 404 {
		t.Fatal("unpublished package remains visible")
	}
}

func TestPublicNaming(t *testing.T) {
	cases := map[string]string{"0.2.6-rs.2": "0.2.6.2", "0.2.5-rs": "0.2.5", "0.2.3-go": "0.2.3", "1.2.3": "1.2.3"}
	for in, want := range cases {
		if got := publicVersion(in); got != want {
			t.Fatalf("publicVersion(%q)=%q want %q", in, got, want)
		}
	}
	r := release{Version: "0.2.6-rs.2", Platform: "windows", Arch: "amd64", Filename: "auroraops-client-rs.exe"}
	if got := publicFilename(r); got != "AuroraOps-Setup-0.2.6.2-windows-amd64.exe" {
		t.Fatalf("publicFilename=%q", got)
	}
	list := publicFilter([]release{r, {Version: "0.2.3-go", Platform: "windows", Arch: "amd64", Filename: "auroraops-client.exe"}})
	if len(list) != 1 {
		t.Fatalf("legacy flavor not hidden: %+v", list)
	}
	setup := release{Version: "0.2.7", Platform: "windows", Arch: "amd64", Filename: "AuroraOps-Setup-0.2.7-windows-amd64.exe"}
	list = publicFilter([]release{r, setup})
	if len(list) != 1 || list[0].Filename != setup.Filename {
		t.Fatalf("raw exe not hidden behind installer: %+v", list)
	}
}
