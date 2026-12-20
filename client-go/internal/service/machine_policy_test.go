package service

import (
	"context"
	"encoding/json"
	"testing"

	"auroraops-client/internal/ipc"
)

func TestMachineServiceRejectsUnapprovedInputs(t *testing.T) {
	d, err := New(Config{StateDir: t.TempDir(), ApprovedMachineOrigin: "https://Example.test:443/"})
	if err != nil {
		t.Fatal(err)
	}
	for _, probe := range []ProbeParams{
		{ServerURL: "https://other.invalid"},
		{ServerURL: "http://example.test"},
		{ServerURL: "https://example.test:444"},
		{ServerURL: "https://secret@example.test"},
		{ServerURL: "https://example.test#fragment"},
		{ServerURL: "https://example.test/path"},
		{ServerURL: "https://example.test?query"},
		{ServerURL: "https://example.test", CACertPath: "no-privileged-file-read.pem"},
	} {
		raw, _ := json.Marshal(probe)
		res := d.handleIPC(context.Background(), ipc.CallerIdentity{}, ipc.Request{Method: ipc.MethodProbeServer, Params: raw})
		if res.OK || res.Code != "invalid_server" {
			t.Errorf("unapproved probe was not stopped before dialing: %+v", res)
		}
	}
	res := d.handleIPC(context.Background(), ipc.CallerIdentity{}, ipc.Request{
		Method: ipc.MethodStageImage,
		Params: json.RawMessage(`{"filePath":"no-privileged-file-read.png"}`),
	})
	if res.OK || res.Code != "image_staging_unavailable" {
		t.Fatalf("privileged file opening not disabled: %+v", res)
	}
	res = d.handleIPC(context.Background(), ipc.CallerIdentity{}, ipc.Request{Method: ipc.MethodGetCapabilities})
	var capabilities ipc.Capabilities
	if err := json.Unmarshal(res.Result, &capabilities); err != nil {
		t.Fatal(err)
	}
	for _, method := range capabilities.WriteMethods {
		if method == ipc.MethodStageImage {
			t.Fatal("machine service advertised privileged file staging")
		}
	}
	if _, err := d.newEndpointClient("https://example.test/", ""); err != nil {
		t.Fatalf("approved origin denied: %v", err)
	}
	if _, err := New(Config{StateDir: t.TempDir(), ApprovedMachineOrigin: "https://example.test", CACertPath: "custom.pem"}); err == nil {
		t.Fatal("machine service accepted a file-based CA override")
	}
}
