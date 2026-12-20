//go:build linux

package service

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"auroraops-client/internal/ipc"
)

func TestLinuxSystemModeWithoutApprovalBlocksNetworkAndFiles(t *testing.T) {
	d, err := New(Config{StateDir: t.TempDir(), linuxSystemMode: true, CoreName: "go"})
	if err != nil {
		t.Fatal(err)
	}
	for _, method := range []string{ipc.MethodProbeServer, ipc.MethodFetchSchema, ipc.MethodEnroll} {
		r := d.handleIPC(context.Background(), ipc.CallerIdentity{}, ipc.Request{
			Method: method, Params: json.RawMessage(`{"serverUrl":"https://127.0.0.1:9","caCertPath":"/unread-file","devicePassword":"synthetic-test"}`),
		})
		if r.OK || r.Code != "invalid_server" {
			t.Fatalf("%s unexpectedly reached networking: %+v", method, r)
		}
	}
	r := d.handleIPC(context.Background(), ipc.CallerIdentity{}, ipc.Request{Method: ipc.MethodStageImage, Params: json.RawMessage(`{"filePath":"/unread-fixture"}`)})
	if r.OK || r.Code != "image_staging_unavailable" {
		t.Fatalf("missing privileged file guard: %+v", r)
	}
	r = d.handleIPC(context.Background(), ipc.CallerIdentity{}, ipc.Request{Method: ipc.MethodGetCapabilities})
	var c ipc.Capabilities
	if err := json.Unmarshal(r.Result, &c); err != nil {
		t.Fatal(err)
	}
	for _, method := range c.WriteMethods {
		if method == ipc.MethodStageImage {
			t.Fatal("privileged file staging advertised")
		}
	}
}

func TestLinuxSystemSettingsPermissions(t *testing.T) {
	dir := t.TempDir()
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	cfg := filepath.Join(dir, "settings.json")
	if err := os.WriteFile(cfg, []byte(`{"approvedOrigin":"https://LOCALHOST:443/","operatorUid":1000}`), 0600); err != nil {
		t.Fatal(err)
	}
	if os.Geteuid() != 0 {
		if _, err := loadSystemSettings(dir); err == nil {
			t.Fatal("ordinary-account-owned settings accepted")
		}
		if _, err := NewSystemDaemon("qa"); err == nil {
			t.Fatal("system-service entry accepted non-root")
		}
		return
	}
	s, err := loadSystemSettings(dir)
	if err != nil || s.OperatorUID != 1000 || s.ApprovedOrigin != "https://localhost" {
		t.Fatalf("expected validated root config, got %+v %v", s, err)
	}
	if err := os.Chmod(cfg, 0660); err != nil {
		t.Fatal(err)
	}
	if _, err := loadSystemSettings(dir); err == nil {
		t.Fatal("group-writable settings accepted")
	}
	if err := os.Chmod(cfg, 0600); err != nil {
		t.Fatal(err)
	}
	moved := cfg + ".real"
	if err := os.Rename(cfg, moved); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(moved, cfg); err != nil {
		t.Fatal(err)
	}
	if _, err := loadSystemSettings(dir); err == nil {
		t.Fatal("symlinked settings accepted")
	}
}
