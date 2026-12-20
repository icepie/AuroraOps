//go:build linux && (amd64 || arm64)

package offlineupdate

import (
	"crypto/ed25519"
	"crypto/x509"
	"encoding/pem"
	"os"
	"path/filepath"
	"testing"
)

func TestHTTPConfigRefusesUnsafeActivation(t *testing.T) {
	key, _, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKIXPublicKey(key)
	if err != nil {
		t.Fatal(err)
	}
	dir := privateSlot(t)
	seq := uint64(0)
	cfg := HTTPConfig{Enabled: true, Directory: dir, TrustedPublicKey: string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: der})), BrowserOrigin: "https://admin.example.test", Deployment: "linux-standalone", CurrentVersion: "1.0.0", LastReleaseSequence: &seq}
	h, err := NewHTTPHandler(cfg)
	if h == nil || err != nil {
		t.Fatalf("valid: %v %v", h, err)
	}
	alias := filepath.Join(t.TempDir(), "alias")
	if err := os.Symlink(filepath.Dir(dir), alias); err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name   string
		mutate func(*HTTPConfig)
		roots  []string
	}{
		{"missing sequence", func(c *HTTPConfig) { c.LastReleaseSequence = nil }, nil},
		{"invalid public key", func(c *HTTPConfig) { c.TrustedPublicKey = "invalid" }, nil},
		{"insecure origin", func(c *HTTPConfig) { c.BrowserOrigin = "http://admin.example.test" }, nil},
		{"non-origin URL", func(c *HTTPConfig) { c.BrowserOrigin = "https://admin.example.test/" }, nil},
		{"quarantine under web root", nil, []string{filepath.Dir(dir)}},
		{"quarantine through a symlink", func(c *HTTPConfig) { c.Directory = filepath.Join(alias, filepath.Base(dir)) }, nil},
		{"web root aliases quarantine parent", nil, []string{alias}},
		{"future web root under aliased quarantine", nil, []string{filepath.Join(alias, filepath.Base(dir), "future-web")}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			c := cfg
			if tc.mutate != nil {
				tc.mutate(&c)
			}
			h, err := NewHTTPHandler(c, tc.roots...)
			if h != nil || err == nil {
				t.Fatalf("activated: %v %v", h, err)
			}
		})
	}
}
