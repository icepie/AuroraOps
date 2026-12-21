package service_test

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/pem"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"auroraops-client/internal/enrollclient"
	"auroraops-client/internal/ipc"
	"auroraops-client/internal/service"
	"auroraops-client/internal/state"
)

func TestServiceIPCAndLoopbackTLSEnrollmentFlow(t *testing.T) {
	// Synthetic AuroraOps HTTPS TLS server on loopback.
	const validToken = "aops_enroll_test_token_12345"
	const issuedCred = "aops_dev_secret_credential_999"
	tokenUsed := false
	profileVersion := 1
	storedName := ""
	storedLocation := ""
	seenDiag := map[string]bool{}

	mux := http.NewServeMux()
	mux.HandleFunc("/api/v1/client/server-info", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"code": 0,
			"data": map[string]any{
				"protocolVersion":       "1",
				"serverName":            "AuroraOps-Loopback",
				"enrollmentRequired":    true,
				"udpDiscoverySupported": false,
			},
		})
	})
	mux.HandleFunc("/api/v1/client/enrollment/schema", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			EnrollmentToken string `json:"enrollmentToken"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		if req.EnrollmentToken != validToken || tokenUsed {
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(map[string]any{"code": 401, "message": "invalid or used token"})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"code": 0,
			"data": map[string]any{
				"protocolVersion": "1",
				"serverName":      "AuroraOps-Loopback",
				"templateVersion": 2,
				"locationHint":    "机房A",
				"fields": []map[string]any{
					{"id": 1, "fieldKey": "asset_tag", "label": "资产编号", "fieldType": "short_text", "required": true, "enabled": true},
					{"id": 2, "fieldKey": "rack_photo", "label": "机柜照片", "fieldType": "image", "required": true, "enabled": true},
				},
			},
		})
	})
	mux.HandleFunc("/api/v1/client/enrollment/images", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Enrollment-Token") != validToken {
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(map[string]any{"code": 401, "message": "unauthorized image upload"})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"code": 0,
			"data": map[string]any{"fileId": "img_staged_001", "contentType": "image/png", "width": 8, "height": 8, "sizeBytes": 100},
		})
	})
	mux.HandleFunc("/api/v1/client/enrollment/register", func(w http.ResponseWriter, r *http.Request) {
		var req enrollclient.RegisterRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		if req.EnrollmentToken != validToken || tokenUsed {
			w.WriteHeader(http.StatusConflict)
			_ = json.NewEncoder(w).Encode(map[string]any{"code": 409, "message": "token already used"})
			return
		}
		tokenUsed = true
		storedName = req.DeviceName
		storedLocation = req.Location
		_ = json.NewEncoder(w).Encode(map[string]any{
			"code": 0,
			"data": map[string]any{
				"deviceId":         42,
				"deviceUuid":       req.DeviceUUID,
				"bindingState":     "enrolled",
				"online":           false,
				"profileVersion":   profileVersion,
				"profileValues":    req.ProfileValues,
				"deviceCredential": issuedCred,
				"enrolledAt":       time.Now().UTC().Format(time.RFC3339),
			},
		})
	})
	mux.HandleFunc("/api/v1/client/profile", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Device-Credential") != issuedCred {
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(map[string]any{"code": 401, "message": "bad credential"})
			return
		}
		if r.Method == http.MethodPut {
			var req enrollclient.UpdateProfileRequest
			_ = json.NewDecoder(r.Body).Decode(&req)
			if req.ExpectedVersion != profileVersion {
				w.WriteHeader(http.StatusConflict)
				_ = json.NewEncoder(w).Encode(map[string]any{"code": 409, "message": "stale version"})
				return
			}
			profileVersion++
			storedName = req.DeviceName
			storedLocation = req.Location
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"code": 0,
			"data": map[string]any{
				"deviceId":       42,
				"deviceUuid":     r.Header.Get("X-Device-UUID"),
				"deviceName":     storedName,
				"location":       storedLocation,
				"bindingState":   "enrolled",
				"online":         false,
				"profileVersion": profileVersion,
				"profileValues":  map[string]any{"asset_tag": "AST-42"},
				"fields":         []any{},
			},
		})
	})
	mux.HandleFunc("/api/v1/client/diagnostics/logs", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Device-Credential") != issuedCred {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		var req struct {
			Events []state.DiagnosticEvent `json:"events"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		acked := make([]string, 0, len(req.Events))
		accepted, dedup := 0, 0
		for _, ev := range req.Events {
			if seenDiag[ev.EventID] {
				dedup++
			} else {
				seenDiag[ev.EventID] = true
				accepted++
			}
			acked = append(acked, ev.EventID)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"code": 0,
			"data": map[string]any{"ackedIds": acked, "accepted": accepted, "deduplicated": dedup, "rejected": 0},
		})
	})

	tlsSrv := httptest.NewTLSServer(mux)
	defer tlsSrv.Close()

	tmpDir := t.TempDir()
	caPath := filepath.Join(tmpDir, "test-ca.pem")
	pemBytes := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: tlsSrv.Certificate().Raw})
	if err := os.WriteFile(caPath, pemBytes, 0o600); err != nil {
		t.Fatal(err)
	}

	sockPath := filepath.Join(tmpDir, "svc.sock")
	daemon, err := service.New(service.Config{
		StateDir:         filepath.Join(tmpDir, "state"),
		IPCAddr:          sockPath,
		Version:          "0.1.0-test",
		CoreName:         "go",
		GUIName:          "mygo",
		DisableDiscovery: true,
	})
	if err != nil {
		t.Fatalf("new daemon: %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = daemon.Run(ctx) }()

	// Wait briefly for Unix socket listener.
	cli := ipc.NewClient(sockPath)
	var caps ipc.Capabilities
	for i := 0; i < 30; i++ {
		if err := cli.Call(ctx, ipc.MethodGetCapabilities, nil, &caps); err == nil {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if caps.ProtocolVersion != ipc.ProtocolVersion || caps.Core != "go" || caps.GUI != "mygo" {
		t.Fatalf("unexpected capabilities: %+v", caps)
	}

	// 0. Nearby discovery MUST honestly report unavailable with zero fabricated candidates by default.
	var nearby service.NearbyServersResult
	if err := cli.Call(ctx, ipc.MethodListNearbyServers, nil, &nearby); err != nil {
		t.Fatalf("list_nearby_servers failed: %v", err)
	}
	if nearby.Status != "unavailable" || len(nearby.Candidates) != 0 {
		t.Fatalf("expected honest unavailable discovery with 0 candidates, got %+v", nearby)
	}

	// 1. Strict TLS negative check: probing WITHOUT CA cert MUST fail with cert_untrusted!
	var info enrollclient.ServerInfo
	if err := cli.Call(ctx, ipc.MethodProbeServer, service.ProbeParams{ServerURL: tlsSrv.URL}, &info); err == nil {
		t.Fatal("expected TLS probe without trusted CA to fail")
	} else if !strings.Contains(err.Error(), "cert_untrusted") {
		t.Fatalf("expected cert_untrusted error code, got %v", err)
	}

	// 2. Probing WITH trusted CA succeeds.
	if err := cli.Call(ctx, ipc.MethodProbeServer, service.ProbeParams{ServerURL: tlsSrv.URL, CACertPath: caPath}, &info); err != nil {
		t.Fatalf("probe with trusted CA failed: %v", err)
	}
	if info.ServerName != "AuroraOps-Loopback" {
		t.Fatalf("unexpected server info: %+v", info)
	}

	// 3. Stage real PNG image and enroll via IPC.
	imgPath := filepath.Join(tmpDir, "rack.png")
	img := image.NewRGBA(image.Rect(0, 0, 8, 8))
	img.Set(0, 0, color.RGBA{R: 10, G: 20, B: 30, A: 255})
	var pngBuf bytes.Buffer
	_ = png.Encode(&pngBuf, img)
	_ = os.WriteFile(imgPath, pngBuf.Bytes(), 0o600)

	var staged enrollclient.StageImageResponse
	if err := cli.Call(ctx, ipc.MethodStageImage, service.StageImageParams{
		ServerURL:       tlsSrv.URL,
		CACertPath:      caPath,
		EnrollmentToken: validToken,
		FieldKey:        "rack_photo",
		FilePath:        imgPath,
	}, &staged); err != nil {
		t.Fatalf("stage image: %v", err)
	}

	var status state.PublicStatus
	if err := cli.Call(ctx, ipc.MethodEnroll, service.EnrollParams{
		ServerURL:       tlsSrv.URL,
		CACertPath:      caPath,
		EnrollmentToken: validToken,
		DeviceName:      "kylin-workstation-01",
		Location:        "",
		DevicePassword:  "DevicePass#2026",
		ProfileValues:   map[string]any{"asset_tag": "AST-42", "rack_photo": []string{staged.FileID}},
	}, &status); err != nil {
		t.Fatalf("enroll via IPC: %v", err)
	}
	if !status.Enrolled || status.Online || status.DeviceID != 42 {
		t.Fatalf("unexpected status after enrollment (must NOT fake online): %+v", status)
	}

	// Verify IPC status JSON never leaks credential or password plaintext/hash.
	rawStatus, _ := json.Marshal(status)
	if strings.Contains(string(rawStatus), issuedCred) || strings.Contains(string(rawStatus), "DevicePass#2026") || strings.Contains(string(rawStatus), "$2a$") {
		t.Fatalf("IPC status leaked secret material: %s", string(rawStatus))
	}

	// 4. Local device password check blocks wrong password, accepts right password.
	var prof enrollclient.ProfileResponse
	if err := cli.Call(ctx, ipc.MethodUpdateProfile, service.UpdateProfileParams{
		DevicePassword:  "wrong-password",
		DeviceName:      "hijack",
		ExpectedVersion: 1,
	}, &prof); err == nil {
		t.Fatal("expected wrong device password to be rejected")
	}
	if err := cli.Call(ctx, ipc.MethodUpdateProfile, service.UpdateProfileParams{
		DevicePassword:  "DevicePass#2026",
		DeviceName:      "kylin-workstation-01-updated",
		Location:        "研发二楼",
		ExpectedVersion: 1,
		ProfileValues:   map[string]any{"asset_tag": "AST-42"},
	}, &prof); err != nil {
		t.Fatalf("update profile with valid device password failed: %v", err)
	}
	if prof.ProfileVersion != 2 {
		t.Fatalf("expected profileVersion=2, got %d", prof.ProfileVersion)
	}

	// 5. Flush diagnostics queue and verify drain.
	var diagRes enrollclient.DiagnosticIngestResponse
	if err := cli.Call(ctx, ipc.MethodFlushDiagnostics, nil, &diagRes); err != nil {
		t.Fatalf("flush diagnostics failed: %v", err)
	}
	if len(diagRes.AckedIDs) == 0 {
		t.Fatal("expected pending diagnostic events to be uploaded and acked")
	}
	var diagSnap service.DiagnosticsSnapshot
	if err := cli.Call(ctx, ipc.MethodGetDiagnostics, nil, &diagSnap); err != nil {
		t.Fatalf("get diagnostics: %v", err)
	}
	if diagSnap.PendingCount != 0 {
		t.Fatalf("expected 0 pending diagnostics after ack, got %d", diagSnap.PendingCount)
	}
}

func TestIPCWritePermissionIsolation(t *testing.T) {
	tmpDir := t.TempDir()
	sockPath := filepath.Join(tmpDir, "ro.sock")
	daemon, err := service.New(service.Config{
		StateDir:         filepath.Join(tmpDir, "state"),
		IPCAddr:          sockPath,
		DisableDiscovery: true,
		AccessPolicy: ipc.AccessPolicy{
			AllowedWriteUIDs: []int{999999}, // disallow current UID from writes
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = daemon.Run(ctx) }()

	cli := ipc.NewClient(sockPath)
	var st state.PublicStatus
	for i := 0; i < 30; i++ {
		if err := cli.Call(ctx, ipc.MethodGetStatus, nil, &st); err == nil {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if st.DeviceUUID == "" {
		t.Fatal("expected read-only get_status to succeed")
	}

	// Write operation MUST be rejected by SO_PEERCRED policy.
	var info enrollclient.ServerInfo
	err = cli.Call(ctx, ipc.MethodProbeServer, service.ProbeParams{ServerURL: "https://127.0.0.1:1"}, &info)
	if err == nil || !strings.Contains(err.Error(), "forbidden_caller") {
		t.Fatalf("expected forbidden_caller error on unauthorized write, got %v", err)
	}

	// Normal builds must never activate synthetic nearby fixtures.
	var nearby service.NearbyServersResult
	if err := cli.Call(ctx, ipc.MethodListNearbyServers, nil, &nearby); err != nil {
		t.Fatalf("list_nearby_servers failed: %v", err)
	}
	if nearby.Status != "unavailable" || len(nearby.Candidates) != 0 {
		t.Fatalf("normal build must return unavailable with 0 nearby candidates, got %+v", nearby)
	}
}
