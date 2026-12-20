package service_test

import (
	"context"
	"encoding/json"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"auroraops-client/internal/enrollclient"
	"auroraops-client/internal/inventory"
	"auroraops-client/internal/ipc"
	"auroraops-client/internal/service"
	"auroraops-client/internal/state"
)

func TestServiceReportInventoryIPCAndLoopbackTLS(t *testing.T) {
	const validToken = "aops_enroll_inv_token_001"
	const issuedCred = "aops_dev_inv_cred_001"

	var mu sync.Mutex
	seenSnaps := map[string]enrollclient.InventoryIngestResponse{}
	receivedPayloads := []inventory.Snapshot{}
	failNextUpload := false

	mux := http.NewServeMux()
	mux.HandleFunc("/api/v1/client/enrollment/register", func(w http.ResponseWriter, r *http.Request) {
		var req enrollclient.RegisterRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		if req.EnrollmentToken != validToken {
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(map[string]any{"code": 401, "message": "bad token"})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"code": 0,
			"data": map[string]any{
				"deviceId":         77,
				"deviceUuid":       req.DeviceUUID,
				"bindingState":     "enrolled",
				"online":           false,
				"profileVersion":   1,
				"profileValues":    map[string]any{},
				"deviceCredential": issuedCred,
				"enrolledAt":       time.Now().UTC().Format(time.RFC3339),
			},
		})
	})
	mux.HandleFunc("/api/v1/client/inventory/snapshots", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		if r.Header.Get("X-Device-Credential") != issuedCred || strings.TrimSpace(r.Header.Get("X-Device-UUID")) == "" {
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(map[string]any{"code": 401, "message": "device auth failed"})
			return
		}
		var snap inventory.Snapshot
		if err := json.NewDecoder(r.Body).Decode(&snap); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{"code": 400, "message": "invalid json"})
			return
		}
		if r.Header.Get("Idempotency-Key") != snap.SnapshotID {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{"code": 400, "message": "idempotency key mismatch"})
			return
		}

		mu.Lock()
		defer mu.Unlock()
		if failNextUpload {
			failNextUpload = false
			w.WriteHeader(http.StatusInternalServerError)
			_ = json.NewEncoder(w).Encode(map[string]any{"code": 500, "message": "simulated ingestion outage"})
			return
		}
		if prev, ok := seenSnaps[snap.SnapshotID]; ok {
			prev.Deduplicated = true
			_ = json.NewEncoder(w).Encode(map[string]any{"code": 0, "data": prev})
			return
		}
		isBaseline := len(seenSnaps) == 0
		res := enrollclient.InventoryIngestResponse{
			SnapshotID:    snap.SnapshotID,
			Deduplicated:  false,
			IsBaseline:    isBaseline,
			HasChanges:    false,
			ChangeSummary: "",
		}
		if isBaseline {
			res.ChangeSummary = "首次采集建立资产基线"
		}
		seenSnaps[snap.SnapshotID] = res
		receivedPayloads = append(receivedPayloads, snap)
		_ = json.NewEncoder(w).Encode(map[string]any{"code": 0, "data": res})
	})

	tlsSrv := httptest.NewTLSServer(mux)
	defer tlsSrv.Close()

	tmpDir := t.TempDir()
	caPath := filepath.Join(tmpDir, "inv-ca.pem")
	pemBytes := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: tlsSrv.Certificate().Raw})
	if err := os.WriteFile(caPath, pemBytes, 0o600); err != nil {
		t.Fatal(err)
	}

	sockPath := filepath.Join(tmpDir, "inv.sock")
	daemon, err := service.New(service.Config{
		StateDir: filepath.Join(tmpDir, "state"),
		IPCAddr:  sockPath,
		Version:  "0.1.0-qa",
		CoreName: "go",
		GUIName:  "mygo",
	})
	if err != nil {
		t.Fatalf("new daemon: %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = daemon.Run(ctx) }()

	cli := ipc.NewClient(sockPath)
	var caps ipc.Capabilities
	for i := 0; i < 30; i++ {
		if err := cli.Call(ctx, ipc.MethodGetCapabilities, nil, &caps); err == nil {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	foundReportCap := false
	for _, m := range caps.WriteMethods {
		if m == ipc.MethodReportInventory {
			foundReportCap = true
			break
		}
	}
	if !foundReportCap {
		t.Fatalf("expected %q advertised in writeMethods, got %+v", ipc.MethodReportInventory, caps.WriteMethods)
	}

	// 1. Pre-enrollment call MUST fail with not_enrolled.
	var invRes enrollclient.InventoryIngestResponse
	if err := cli.Call(ctx, ipc.MethodReportInventory, map[string]any{"snapshotId": "pre-enroll"}, &invRes); err == nil || !strings.Contains(err.Error(), "not_enrolled") {
		t.Fatalf("expected not_enrolled before enrollment, got %v", err)
	}

	// 2. Enroll device via IPC.
	var pubStatus state.PublicStatus
	if err := cli.Call(ctx, ipc.MethodEnroll, service.EnrollParams{
		ServerURL:       tlsSrv.URL,
		CACertPath:      caPath,
		EnrollmentToken: validToken,
		DeviceName:      "qa-inv-node",
		DevicePassword:  "QaPass#2026",
	}, &pubStatus); err != nil {
		t.Fatalf("enroll failed: %v", err)
	}
	if !pubStatus.Enrolled || pubStatus.DeviceID != 77 {
		t.Fatalf("unexpected status: %+v", pubStatus)
	}

	// 3. First report_inventory establishes baseline.
	if err := cli.Call(ctx, ipc.MethodReportInventory, map[string]any{
		"snapshotId": "go-ipc-snap-001",
		"trigger":    "manual",
	}, &invRes); err != nil {
		t.Fatalf("report_inventory baseline failed: %v", err)
	}
	if !invRes.IsBaseline || invRes.Deduplicated || invRes.SnapshotID != "go-ipc-snap-001" {
		t.Fatalf("unexpected baseline ingest response: %+v", invRes)
	}

	// 4. Retry with identical snapshotId is deduplicated.
	var dupRes enrollclient.InventoryIngestResponse
	if err := cli.Call(ctx, ipc.MethodReportInventory, map[string]any{
		"snapshotId": "go-ipc-snap-001",
		"trigger":    "manual",
	}, &dupRes); err != nil {
		t.Fatalf("report_inventory retry failed: %v", err)
	}
	if !dupRes.Deduplicated || !dupRes.IsBaseline {
		t.Fatalf("expected deduplicated baseline response, got %+v", dupRes)
	}

	// 5. Simulated server outage returns inventory_upload_failed without losing enrollment.
	mu.Lock()
	failNextUpload = true
	mu.Unlock()
	if err := cli.Call(ctx, ipc.MethodReportInventory, map[string]any{
		"snapshotId": "go-ipc-snap-err",
	}, &invRes); err == nil || !strings.Contains(err.Error(), "inventory_upload_failed") {
		t.Fatalf("expected inventory_upload_failed on server 500, got %v", err)
	}
	var stAfterErr state.PublicStatus
	if err := cli.Call(ctx, ipc.MethodGetStatus, nil, &stAfterErr); err != nil {
		t.Fatalf("get_status after upload error: %v", err)
	}
	if !stAfterErr.Enrolled || stAfterErr.LastError == "" {
		t.Fatalf("expected enrollment preserved and lastError recorded: %+v", stAfterErr)
	}

	// 6. Verify diagnostics queue captured inventory events.
	var diagSnap service.DiagnosticsSnapshot
	if err := cli.Call(ctx, ipc.MethodGetDiagnostics, nil, &diagSnap); err != nil {
		t.Fatalf("get_diagnostics: %v", err)
	}
	invDiagCount := 0
	for _, ev := range diagSnap.PendingEvents {
		if ev.Category == "inventory" {
			invDiagCount++
		}
	}
	if invDiagCount < 2 {
		t.Fatalf("expected inventory diagnostic events recorded, got %d (%+v)", invDiagCount, diagSnap.PendingEvents)
	}

	// 7. Verify uploaded payload schema and metadata.
	mu.Lock()
	defer mu.Unlock()
	if len(receivedPayloads) != 1 {
		t.Fatalf("expected 1 unique snapshot accepted, got %d", len(receivedPayloads))
	}
	got := receivedPayloads[0]
	if got.SchemaVersion != inventory.SchemaVersion || got.ClientCore != "go" || got.ClientGUI != "mygo" || got.ClientVersion != "0.1.0-qa" {
		t.Fatalf("unexpected uploaded snapshot metadata: %+v", got)
	}
	if runtime.GOOS == "linux" && (got.Sections.OS.Quality != inventory.QualityObserved || got.Sections.CPU.Quality != inventory.QualityObserved) {
		t.Fatalf("expected OS & CPU observed on local Linux: os=%+v cpu=%+v", got.Sections.OS, got.Sections.CPU)
	}
}

func TestIPCReportInventoryWriteIsolation(t *testing.T) {
	tmpDir := t.TempDir()
	sockPath := filepath.Join(tmpDir, "inv-ro.sock")
	daemon, err := service.New(service.Config{
		StateDir: filepath.Join(tmpDir, "state"),
		IPCAddr:  sockPath,
		AccessPolicy: ipc.AccessPolicy{
			AllowedWriteUIDs: []int{999999},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = daemon.Run(ctx) }()

	cli := ipc.NewClient(sockPath)
	var caps ipc.Capabilities
	for i := 0; i < 30; i++ {
		if err := cli.Call(ctx, ipc.MethodGetCapabilities, nil, &caps); err == nil {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	var res enrollclient.InventoryIngestResponse
	err = cli.Call(ctx, ipc.MethodReportInventory, map[string]any{"snapshotId": "blocked"}, &res)
	if err == nil || !strings.Contains(err.Error(), "forbidden_caller") {
		t.Fatalf("expected forbidden_caller on unauthorized report_inventory, got %v", err)
	}
}
