//go:build linux && (amd64 || arm64)

package router_test

import (
	"bytes"
	"crypto/ed25519"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"auroraops/internal/config"
	"auroraops/internal/module/auth"
	"auroraops/internal/module/system"
	"auroraops/internal/pkg/db"
	jwtpkg "auroraops/internal/pkg/jwt"
	"auroraops/internal/pkg/offlineupdate"
	"auroraops/internal/pkg/password"
	"auroraops/internal/pkg/rbac"
	"auroraops/internal/router"
)

func TestOfflineStagedStatusThroughActualTLS(t *testing.T) {
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	slot := filepath.Join(t.TempDir(), "synthetic-private-quarantine")
	check(os.Mkdir(slot, 0700))
	c := config.Default()
	c.Server.Mode = "test"
	c.Server.AdminPrefix = "/management"
	c.Server.StaticAdminDir = ""
	c.Database.Driver = "sqlite"
	c.Database.DSN = "file:offline_staged_status?mode=memory&cache=shared"
	g, err := db.Open(c.Database)
	check(err)
	check(system.AutoMigrate(g))
	check(auth.AutoMigrateSessions(g))
	enforcer, err := rbac.New(g, "", c.Database.TablePrefix, c.RBAC.SuperRoleKey)
	check(err)
	userPass := "QASyntheticOfflineFixture"
	hash, err := password.Hash(userPass)
	check(err)
	for name, key := range map[string]string{"qa_admin": c.RBAC.SuperRoleKey, "qa_viewer": "offline_viewer"} {
		role := system.AdminRole{Key: key, Name: key, Status: system.StatusEnabled}
		check(g.Create(&role).Error)
		check(g.Create(&system.AdminMember{Username: name, RoleID: role.ID, PasswordHash: hash, Status: system.StatusEnabled}).Error)
	}
	check(enforcer.ReplaceRolePolicies("offline_viewer", []string{"GET:/settings/offline-update/status"}))
	jwt := jwtpkg.NewManager("synthetic-offline-status-test-key-never-production", c.JWT.Issuer, c.JWT.ExpireHours)
	svc := system.NewService(g, enforcer)
	deps := router.Dependencies{Config: c, JWT: jwt, Enforcer: enforcer, AuthH: auth.NewHandler(svc, jwt, auth.NewSessionStore(g)), SysH: system.NewHandler(svc)}
	const status = "/management/settings/offline-update/status"
	const upload = "/management/settings/offline-update/quarantine"
	disabled := httptest.NewRecorder()
	router.New(deps).ServeHTTP(disabled, httptest.NewRequest(http.MethodGet, status, nil))
	if disabled.Code != 404 || strings.Contains(disabled.Body.String(), slot) {
		t.Fatal("disabled status route revealed state")
	}
	enable := httptest.NewUnstartedServer(nil)
	origin := "https://" + enable.Listener.Addr().String()
	pub, priv, err := ed25519.GenerateKey(nil)
	check(err)
	der, err := x509.MarshalPKIXPublicKey(pub)
	check(err)
	sequence := uint64(0)
	h, err := offlineupdate.NewHTTPHandler(offlineupdate.HTTPConfig{Enabled: true, Directory: slot,
		TrustedPublicKey: string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: der})), BrowserOrigin: origin,
		Deployment: "linux-container", CurrentVersion: "1.0.0", LastReleaseSequence: &sequence})
	check(err)
	deps.OfflineUpdateH = h
	app := router.New(deps)
	enable.Config.Handler = app
	enable.StartTLS()
	defer enable.Close()
	cli := enable.Client()
	cli.Timeout = 3 * time.Second
	loginAt := func(name string) string {
		t.Helper()
		a := doJSON(t, app, http.MethodPost, "/management/site/accountLogin", "", map[string]string{"username": name, "password": userPass})
		if a.Code != 0 {
			t.Fatal("synthetic login refused")
		}
		return a.Data.(map[string]any)["token"].(string)
	}
	admin, viewer := loginAt("qa_admin"), loginAt("qa_viewer")
	revoked := loginAt("qa_admin")
	if e := doJSON(t, app, http.MethodPost, "/management/site/logout", revoked, nil); e.Code != 0 {
		t.Fatal("could not revoke synthetic login")
	}
	type env struct {
		Code    int             `json:"code"`
		Message string          `json:"message"`
		Data    json.RawMessage `json:"data"`
	}
	request := func(method, path, bearer, from, host string, sites []string, body []byte) (env, []byte) {
		t.Helper()
		r, err := http.NewRequest(method, origin+path, bytes.NewReader(body))
		check(err)
		if host != "" {
			r.Host = host
		}
		if bearer != "" {
			r.Header.Set("Authorization", "Bearer "+bearer)
		}
		if from != "" {
			r.Header.Set("Origin", from)
		}
		if method == http.MethodPost {
			r.Header.Set("Content-Type", "application/octet-stream")
		}
		for _, site := range sites {
			r.Header.Add("Sec-Fetch-Site", site)
		}
		w, err := cli.Do(r)
		check(err)
		defer w.Body.Close()
		got, err := io.ReadAll(io.LimitReader(w.Body, 64<<10))
		check(err)
		if w.Header.Get("Cache-Control") != "no-store" || w.Header.Get("X-Content-Type-Options") != "nosniff" {
			t.Fatal("missing response cache/content controls")
		}
		var out env
		check(json.Unmarshal(got, &out))
		return out, got
	}
	for _, tc := range []struct {
		name, token, from, host, path string
		sites                         []string
		want                          int
	}{
		{"no auth", "", "", "", status, nil, 401},
		{"revoked", revoked, "", "", status, nil, 401},
		{"ordinary with route grant", viewer, "", "", status, nil, 403},
		{"wrong Origin", admin, "https://other.example.test", "", status, nil, 403},
		{"wrong Host", admin, origin, "untrusted.example.test", status, nil, 403},
		{"same-site fetch", admin, "", "", status, []string{"same-site"}, 403},
		{"cross-site fetch", admin, "", "", status, []string{"cross-site"}, 403},
		{"duplicate Fetch Metadata", admin, "", "", status, []string{"same-origin", "cross-site"}, 403},
		{"read cannot select filename", admin, "", "", status + "?file=unrelated", nil, 401},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e, raw := request(http.MethodGet, tc.path, tc.token, tc.from, tc.host, tc.sites, nil)
			if e.Code != tc.want || len(e.Data) != 0 || bytes.Contains(raw, []byte(slot)) {
				t.Fatalf("status access unexpectedly revealed state: %+v", e)
			}
		})
	}
	clear := func(peer string, forward string, want int) {
		t.Helper()
		r := httptest.NewRequest(http.MethodGet, "http://"+enable.Listener.Addr().String()+status, nil)
		r.RemoteAddr = peer
		r.Header.Set("Authorization", "Bearer "+admin)
		if forward != "" {
			r.Header.Set("X-Forwarded-Proto", forward)
		}
		w := httptest.NewRecorder()
		app.ServeHTTP(w, r)
		var e env
		check(json.Unmarshal(w.Body.Bytes(), &e))
		if e.Code != want {
			t.Fatalf("unexpected scheme handling: %+v", e)
		}
	}
	clear("192.0.2.70:4444", "https", 403)
	clear("127.0.0.1:4444", "", 403)
	clear("127.0.0.1:4444", "https", 0)
	missing, raw := request(http.MethodGet, status, admin, "", "", []string{"same-origin"}, nil)
	if missing.Code != 0 || string(missing.Data) != `{"state":"missing"}` || bytes.Contains(raw, []byte(slot)) {
		t.Fatal("missing leaked config or did not match browser GET")
	}
	if got, _ := request(http.MethodGet, status, admin, "", "", []string{"same-origin"}, []byte("body forbidden")); got.Code != 400 {
		t.Fatal("accepted GET body")
	}
	// Staging is the existing isolated upload contract; the new endpoint is only a reader.
	archive := signedOfflineFixture(t, priv)
	if got, _ := request(http.MethodPost, upload, admin, origin, "", []string{"same-origin"}, archive); got.Code != 0 {
		t.Fatal("synthetic fixture upload rejected")
	}
	staged := filepath.Join(slot, "verified.aoupdate")
	before, err := os.Stat(staged)
	check(err)
	ready, raw := request(http.MethodGet, status, admin, "", "", []string{"same-origin"}, nil)
	if ready.Code != 0 || len(raw) > 512 {
		t.Fatalf("unbounded or unusable valid summary: %s", raw)
	}
	var data offlineupdate.StagedStatus
	check(json.Unmarshal(ready.Data, &data))
	if data.State != "verified" || data.Summary == nil || data.Summary.TargetVersion != "1.0.0" || data.Summary.ReleaseSequence != "1" ||
		data.Summary.VerifiedArtifacts != 1 || data.Summary.ArchiveBytes != int64(len(archive)) {
		t.Fatalf("unexpected valid status: %+v", data)
	}
	var fields map[string]json.RawMessage
	check(json.Unmarshal(ready.Data, &fields))
	if len(fields) != 2 {
		t.Fatal("unexpected state fields")
	}
	var summaryFields map[string]json.RawMessage
	check(json.Unmarshal(fields["summary"], &summaryFields))
	if len(summaryFields) != 6 {
		t.Fatal("unexpected summary fields")
	}
	for _, secret := range []string{slot, "verified.aoupdate", "artifacts/fixture.deb", "private-note", "fixture", "BEGIN PUBLIC KEY", "manifest", "Sha256", "deployment"} {
		if bytes.Contains(raw, []byte(secret)) {
			t.Fatalf("status exposed controlled/sensitive field: %s", secret)
		}
	}
	after, err := os.Stat(staged)
	check(err)
	got, err := os.ReadFile(staged)
	check(err)
	if !bytes.Equal(archive, got) || before.Mode() != after.Mode() || !before.ModTime().Equal(after.ModTime()) {
		t.Fatal("status changed staged bytes or permissions")
	}
	if got, _ := request(http.MethodGet, status, viewer, "", "", nil, nil); got.Code != 403 || len(got.Data) != 0 {
		t.Fatal("ordinary account learned occupied status")
	}
	detect := func() {
		t.Helper()
		got, r := request(http.MethodGet, status, admin, "", "", []string{"same-origin"}, nil)
		if got.Code != 400 || got.Message != "离线升级包不可用或验证失败" || len(got.Data) != 0 || bytes.Contains(r, []byte(staged)) {
			t.Fatalf("invalid status revealed details: %s", r)
		}
	}
	check(os.Chmod(staged, 0600))
	altered := archive[:len(archive)-1]
	check(os.WriteFile(staged, altered, 0400))
	check(os.Chmod(staged, 0400))
	detect()
	check(os.Remove(staged))
	_, otherKey, err := ed25519.GenerateKey(nil)
	check(err)
	check(os.WriteFile(staged, signedOfflineFixture(t, otherKey), 0400))
	detect() // Well-formed bytes signed by an untrusted key are not verified.
	check(os.Remove(staged))
	external := filepath.Join(t.TempDir(), "synthetic-regular-file")
	check(os.WriteFile(external, archive, 0400))
	check(os.Link(external, staged))
	detect() // Refuse the additional hard link even when bytes verify.
	check(os.Remove(staged))
	check(os.Symlink(filepath.Join(t.TempDir(), "dangling-private-target"), staged))
	detect()
	check(os.Remove(staged))
	check(syscall.Mkfifo(staged, 0400))
	detect()
	check(os.Remove(staged))
	oversized, err := os.OpenFile(staged, os.O_CREATE|os.O_WRONLY, 0400)
	check(err)
	check(oversized.Truncate(offlineupdate.MaxArchiveBytes + 1))
	check(oversized.Close())
	detect()
	check(os.Remove(staged))
	children, err := os.ReadDir(slot)
	check(err)
	if len(children) != 0 {
		t.Fatal("reader caused unexpected writes")
	}
}
