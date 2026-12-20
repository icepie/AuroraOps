//go:build linux && (amd64 || arm64)

package router_test

import (
	"archive/zip"
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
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
	"auroraops/internal/pkg/response"
	"auroraops/internal/router"
)

func TestOfflineUpdateQuarantineThroughRouter(t *testing.T) {
	dir := t.TempDir()
	slot := filepath.Join(dir, "quarantine")
	if err := os.Mkdir(slot, 0700); err != nil {
		t.Fatal(err)
	}
	cfg := config.Default()
	cfg.Server.Mode = "test"
	cfg.Server.AdminPrefix = "/management"
	cfg.Server.StaticAdminDir = ""
	cfg.Database.DSN = filepath.Join(dir, "fixture.sqlite")
	gdb, err := db.Open(cfg.Database)
	if err != nil {
		t.Fatal(err)
	}
	if err := system.AutoMigrate(gdb); err != nil {
		t.Fatal(err)
	}
	if err := auth.AutoMigrateSessions(gdb); err != nil {
		t.Fatal(err)
	}
	guard, err := rbac.New(gdb, "", cfg.Database.TablePrefix, cfg.RBAC.SuperRoleKey)
	if err != nil {
		t.Fatal(err)
	}
	const pass = "synthetic-example-123"
	hash, err := password.Hash(pass)
	if err != nil {
		t.Fatal(err)
	}
	for user, roleKey := range map[string]string{"admin": cfg.RBAC.SuperRoleKey, "viewer": "viewer"} {
		role := system.AdminRole{Key: roleKey, Name: roleKey, Status: system.StatusEnabled}
		if err := gdb.Create(&role).Error; err != nil {
			t.Fatal(err)
		}
		if err := gdb.Create(&system.AdminMember{Username: user, RoleID: role.ID, PasswordHash: hash, Status: system.StatusEnabled}).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := guard.ReplaceRolePolicies("viewer", []string{"POST:/settings/offline-update/quarantine"}); err != nil {
		t.Fatal(err)
	}
	pub, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	pubDER, err := x509.MarshalPKIXPublicKey(pub)
	if err != nil {
		t.Fatal(err)
	}
	zero := uint64(0)
	const origin = "https://admin.example.test"
	h, err := offlineupdate.NewHTTPHandler(offlineupdate.HTTPConfig{Enabled: true, Directory: slot,
		TrustedPublicKey: string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: pubDER})), BrowserOrigin: origin, Deployment: "linux-container", CurrentVersion: "1.0.0", LastReleaseSequence: &zero})
	if err != nil {
		t.Fatal(err)
	}
	svc := system.NewService(gdb, guard)
	jwt := jwtpkg.NewManager("synthetic-secret-thirty-two-only-for-this-test", cfg.JWT.Issuer, cfg.JWT.ExpireHours)
	deps := router.Dependencies{Config: cfg, JWT: jwt, Enforcer: guard, AuthH: auth.NewHandler(svc, jwt, auth.NewSessionStore(gdb)), SysH: system.NewHandler(svc)}
	const route = "/management/settings/offline-update/quarantine"
	if svc, err := offlineupdate.NewHTTPHandler(offlineupdate.HTTPConfig{}); svc != nil || err != nil {
		t.Fatalf("default: %v %v", svc, err)
	}
	w := httptest.NewRecorder()
	router.New(deps).ServeHTTP(w, httptest.NewRequest(http.MethodPost, route, nil))
	if w.Code != 404 {
		t.Fatalf("disabled route: %d", w.Code)
	}
	deps.OfflineUpdateH = h
	app := router.New(deps)
	// Shared login helper assumes the default prefix.
	logIn := func(user string) string {
		t.Helper()
		env := doJSON(t, app, "POST", "/management/site/accountLogin", "", map[string]string{"username": user, "password": pass})
		raw, _ := json.Marshal(env.Data)
		var parsed struct {
			Token string `json:"token"`
		}
		if err := json.Unmarshal(raw, &parsed); err != nil || parsed.Token == "" {
			t.Fatalf("login %s: %v %+v", user, err, env)
		}
		return parsed.Token
	}
	admin, viewer := logIn("admin"), logIn("viewer")
	revoking := logIn("admin")
	doJSON(t, app, "POST", "/management/site/logout", revoking, nil)
	fixture := signedOfflineFixture(t, priv)
	request := func(uri, token, from, media string, body []byte, length int64) (response.Envelope, *httptest.ResponseRecorder) {
		t.Helper()
		r := httptest.NewRequest(http.MethodPost, origin+uri, bytes.NewReader(body))
		if length > 0 {
			r.ContentLength = length
		}
		r.Header.Set("Content-Type", media)
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		if from != "" {
			r.Header.Set("Origin", from)
		}
		w := httptest.NewRecorder()
		app.ServeHTTP(w, r)
		var env response.Envelope
		if err := json.Unmarshal(w.Body.Bytes(), &env); err != nil {
			t.Fatalf("response: %d %v %q", w.Code, err, w.Body.String())
		}
		return env, w
	}
	const media = "application/octet-stream"
	for _, tc := range []struct {
		name, uri, token, origin, media string
		length                          int64
		want                            int
	}{
		{"no auth", route, "", origin, media, 0, 401},
		{"query auth", route + "?token=" + admin, "", origin, media, 0, 401},
		{"revoked", route, revoking, origin, media, 0, 401},
		{"non-super with RBAC grant", route, viewer, origin, media, 0, 403},
		{"cross-site bearer", route, admin, "https://other.example.test", media, 0, 403},
		{"opaque origin", route, admin, "null", media, 0, 403},
		{"wrong content type", route, admin, origin, "multipart/form-data", 0, 400},
		{"oversized length", route, admin, origin, media, offlineupdate.MaxArchiveBytes + 1, 400},
	} {
		t.Run(tc.name, func(t *testing.T) {
			env, _ := request(tc.uri, tc.token, tc.origin, tc.media, fixture, tc.length)
			if env.Code != tc.want {
				t.Fatalf("got %+v want %d", env, tc.want)
			}
			entries, err := os.ReadDir(slot)
			if err != nil || len(entries) != 0 {
				t.Fatalf("unexpected stored data: %v %v", entries, err)
			}
		})
	}
	for _, proto := range []string{"", "https"} {
		r := httptest.NewRequest(http.MethodPost, route, bytes.NewReader(fixture))
		r.Header.Set("Authorization", "Bearer "+admin)
		r.Header.Set("Content-Type", media)
		if proto != "" {
			r.Header.Set("X-Forwarded-Proto", proto)
		}
		w := httptest.NewRecorder()
		app.ServeHTTP(w, r)
		var env response.Envelope
		if err := json.Unmarshal(w.Body.Bytes(), &env); err != nil || env.Code != 403 {
			t.Fatalf("cleartext / forged proto accepted: %v %+v", err, env)
		}
	}
	r := httptest.NewRequest(http.MethodPost, route, strings.NewReader("unsigned via loopback proxy"))
	r.RemoteAddr = "127.0.0.1:12345"
	r.Header.Set("X-Forwarded-Proto", "https")
	r.Header.Set("Authorization", "Bearer "+admin)
	r.Header.Set("Content-Type", media)
	lw := httptest.NewRecorder()
	app.ServeHTTP(lw, r)
	var loopback response.Envelope
	if err := json.Unmarshal(lw.Body.Bytes(), &loopback); err != nil || loopback.Code != 400 {
		t.Fatalf("honored loopback HTTPS forwarding must reach verification: %v %+v", err, loopback)
	}
	if env, _ := request(route, admin, origin, media, []byte("unsigned"), 0); env.Code != 400 {
		t.Fatalf("unsigned: %+v", env)
	}
	env, res := request(route, admin, origin, media, fixture, 0)
	if env.Code != 0 || !strings.Contains(res.Body.String(), "\"mode\":\"quarantined-only\"") || res.Header().Get("Cache-Control") != "no-store" || strings.Contains(res.Body.String(), dir) {
		t.Fatalf("valid bundle: %+v %s", env, res.Body)
	}
	archived, err := os.ReadFile(filepath.Join(slot, "verified.aoupdate"))
	if err != nil || !bytes.Equal(archived, fixture) {
		t.Fatalf("did not preserve exact archive: %v", err)
	}
	if env, _ := request(route, admin, origin, media, fixture, 0); env.Code != 409 {
		t.Fatalf("second upload: %+v", env)
	}
	w = httptest.NewRecorder()
	app.ServeHTTP(w, httptest.NewRequest(http.MethodGet, route, nil))
	if w.Code != 404 {
		t.Fatalf("download/GET route exists: %d", w.Code)
	}
}

func signedOfflineFixture(t *testing.T, private ed25519.PrivateKey) []byte {
	t.Helper()
	now := time.Now().UTC()
	artifact := []byte("!<arch>\ndebian-binary/  0           0     0     100644  4         `\n2.0\n")
	digest := sha256.Sum256(artifact)
	const name = "artifacts/fixture.deb"
	m := offlineupdate.Manifest{FormatVersion: 1, Product: "auroraops", ReleaseID: "fixture", ReleaseSequence: 1,
		ReleasedAt: now.Add(-time.Hour), ExpiresAt: now.Add(time.Hour), Deployment: "linux-container", MinimumSourceVersion: "1.0.0", TargetVersion: "1.0.0", Notes: "controlled QA notes: /qa/private-note",
		Artifacts: []offlineupdate.Artifact{{Kind: "client", Platform: "linux", Architecture: runtime.GOARCH, Format: "deb", Path: name, Version: "1.0.1", Size: uint64(len(artifact)), SHA256: hex.EncodeToString(digest[:])}}}
	metadata, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	writer := zip.NewWriter(&out)
	for n, data := range map[string][]byte{offlineupdate.ManifestName: metadata, offlineupdate.SignatureName: ed25519.Sign(private, metadata), name: artifact} {
		w, err := writer.Create(n)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write(data); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}
