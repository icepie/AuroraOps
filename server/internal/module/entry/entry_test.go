package entry

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"auroraops/internal/config"
	"auroraops/internal/pkg/db"
	"github.com/gin-gonic/gin"
)

func TestEntryStagingAndRecovery(t *testing.T) {
	cfg := config.Default().Database
	cfg.Driver = "sqlite"
	cfg.DSN = "file:entry_settings?mode=memory&cache=shared"
	gdb, err := db.Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if err := AutoMigrate(gdb); err != nil {
		t.Fatal(err)
	}
	t.Setenv("AURORA_ADMIN_ENTRY_OVERRIDE", "")
	h, err := NewHandler(gdb, "/admin")
	if err != nil {
		t.Fatal(err)
	}
	readCode := func(body, hdr string) int {
		r := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(r)
		c.Request = httptest.NewRequest(http.MethodPost, "/admin/settings/access", strings.NewReader(body))
		c.Request.Header.Set("Content-Type", "application/json")
		c.Request.Header.Set("X-Aurora-Entry", hdr)
		h.Update(c)
		var response struct{ Code int }
		if err := json.Unmarshal(r.Body.Bytes(), &response); err != nil {
			t.Fatal(err)
		}
		return response.Code
	}
	allow := func(path string) bool {
		c, _ := gin.CreateTestContext(httptest.NewRecorder())
		c.Request = httptest.NewRequest(http.MethodGet, path, nil)
		return h.Allow(c, path)
	}
	if !allow("/admin") || allow("/console") {
		t.Fatal("wrong default access")
	}
	for _, p := range []string{"/", "/assets", "/healthz", "/admin/site", "/foo%2fbar", "/bad?test", "//example.test", "/Foo"} {
		if code := readCode(`{"action":"stage","path":`+quote(p)+`}`, "/admin"); code == 0 {
			t.Fatalf("accepted %s", p)
		}
	}
	if code := readCode(`{"action":"stage","path":"/console"}`, "/admin"); code != 0 {
		t.Fatal(code)
	}
	if !allow("/admin") || !allow("/console") {
		t.Fatal("missing staged entrance")
	}
	if code := readCode(`{"action":"confirm","path":"/console"}`, "/admin"); code == 0 {
		t.Fatal("confirmed on old entry")
	}
	if code := readCode(`{"action":"confirm","path":"/console"}`, "/console"); code != 0 {
		t.Fatal(code)
	}
	if allow("/admin") || !allow("/console") {
		t.Fatal("wrong switched access")
	}
	t.Setenv("AURORA_ADMIN_ENTRY_OVERRIDE", "/admin")
	forced, err := NewHandler(gdb, "/admin")
	if err != nil {
		t.Fatal(err)
	}
	saved, err := forced.status(gdb)
	if err != nil || !saved.Locked || saved.Active != "/admin" {
		t.Fatalf("%+v %v", saved, err)
	}
	saved, err = h.status(gdb)
	if err != nil || saved.Active != "/console" {
		t.Fatalf("override rewrote persistent state: %+v %v", saved, err)
	}
}
func quote(s string) string { val, _ := json.Marshal(s); return string(val) }
