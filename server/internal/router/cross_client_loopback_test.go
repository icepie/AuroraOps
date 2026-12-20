package router_test

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"image"
	"image/color"
	"image/png"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"auroraops/internal/config"
	"auroraops/internal/module/auth"
	"auroraops/internal/module/enrollment"
	"auroraops/internal/module/ops"
	"auroraops/internal/module/system"
	"auroraops/internal/module/tunnel"
	"auroraops/internal/pkg/db"
	jwtpkg "auroraops/internal/pkg/jwt"
	"auroraops/internal/pkg/password"
	"auroraops/internal/pkg/rbac"
	"auroraops/internal/router"
)

type ipcReq struct {
	Version int    `json:"version"`
	ID      string `json:"id"`
	Method  string `json:"method"`
	Params  any    `json:"params,omitempty"`
}

type ipcResp struct {
	Version int             `json:"version"`
	ID      string          `json:"id"`
	OK      bool            `json:"ok"`
	Error   string          `json:"error"`
	Code    string          `json:"code"`
	Result  json.RawMessage `json:"result"`
}

func callUnixIPC(t *testing.T, sock, method string, params any) ipcResp {
	t.Helper()
	conn, err := net.DialTimeout("unix", sock, 3*time.Second)
	if err != nil {
		t.Fatalf("dial unix ipc %s: %v", sock, err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(15 * time.Second))

	raw, _ := json.Marshal(ipcReq{Version: 1, ID: "test-" + method, Method: method, Params: params})
	raw = append(raw, '\n')
	if _, err := conn.Write(raw); err != nil {
		t.Fatalf("write ipc: %v", err)
	}
	line, err := bufio.NewReader(conn).ReadBytes('\n')
	if err != nil {
		t.Fatalf("read ipc: %v", err)
	}
	var resp ipcResp
	if err := json.Unmarshal(bytes.TrimSpace(line), &resp); err != nil {
		t.Fatalf("decode ipc resp: %v (raw=%s)", err, string(line))
	}
	return resp
}

func waitSocket(t *testing.T, sock string) {
	t.Helper()
	deadline := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline) {
		conn, err := net.DialTimeout("unix", sock, 200*time.Millisecond)
		if err == nil {
			_ = conn.Close()
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for unix socket %s", sock)
}

// TestCrossBinaryLoopbackTLSEnrollment runs the real compiled Go/MyGo client
// and real compiled Rust/CPUI client against a real AuroraOps HTTPS server
// over loopback TLS and Unix domain socket IPC v1.
func TestCrossBinaryLoopbackTLSEnrollment(t *testing.T) {
	goBin := os.Getenv("AURORAOPS_GO_CLIENT_BIN")
	rsBin := os.Getenv("AURORAOPS_RS_CLIENT_BIN")
	if goBin == "" || rsBin == "" {
		t.Skip("set AURORAOPS_GO_CLIENT_BIN and AURORAOPS_RS_CLIENT_BIN to run cross-binary loopback TLS verification")
	}

	cfg := config.Default()
	cfg.Server.Mode = "test"
	cfg.Server.StaticAdminDir = ""
	cfg.Database.Driver = "sqlite"
	cfg.Database.DSN = "file:cross_binary_loopback?mode=memory&cache=shared"
	cfg.RBAC.ModelPath = ""

	gdb, err := db.Open(cfg.Database)
	if err != nil {
		t.Fatal(err)
	}
	_ = system.AutoMigrate(gdb)
	_ = auth.AutoMigrateSessions(gdb)
	_ = ops.AutoMigrate(gdb)
	_ = enrollment.AutoMigrate(gdb)

	enforcer, err := rbac.New(gdb, "", cfg.Database.TablePrefix, cfg.RBAC.SuperRoleKey)
	if err != nil {
		t.Fatal(err)
	}
	sysSvc := system.NewService(gdb, enforcer)
	tunnelMgr := tunnel.NewManager()
	jwtMgr := jwtpkg.NewManager(cfg.JWT.Secret, cfg.JWT.Issuer, cfg.JWT.ExpireHours)

	superRole := system.AdminRole{Name: "Super", Key: "super", Status: system.StatusEnabled}
	gdb.Create(&superRole)
	superHash, _ := password.Hash("super-loopback")
	gdb.Create(&system.AdminMember{Username: "admin", RealName: "Admin", RoleID: superRole.ID, PasswordHash: superHash, Status: system.StatusEnabled})

	tmpDir := t.TempDir()
	enrollSvc := enrollment.NewService(gdb, tunnelMgr, filepath.Join(tmpDir, "srv-imgs"), "AuroraOps-Real-Loopback")
	engine := router.New(router.Dependencies{
		Config:   cfg,
		JWT:      jwtMgr,
		Enforcer: enforcer,
		AuthH:    auth.NewHandler(sysSvc, jwtMgr, auth.NewSessionStore(gdb)),
		SysH:     system.NewHandler(sysSvc),
		OpsH:     ops.NewHandler(gdb, tunnelMgr),
		EnrollH:  enrollment.NewHandler(enrollSvc),
		Tunnel:   tunnelMgr,
	})

	// Generate a synthetic enterprise Root CA + CA-signed leaf cert for 127.0.0.1
	// so both Go x509 and Rust rustls-webpki verify a standards-compliant RFC 5280 chain.
	caKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	caTmpl := &x509.Certificate{
		SerialNumber:          big.NewInt(1),
		Subject:               pkix.Name{CommonName: "AuroraOps Synthetic Test CA"},
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              time.Now().Add(24 * time.Hour),
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
		BasicConstraintsValid: true,
		IsCA:                  true,
	}
	caDER, err := x509.CreateCertificate(rand.Reader, caTmpl, caTmpl, &caKey.PublicKey, caKey)
	if err != nil {
		t.Fatal(err)
	}
	caCert, err := x509.ParseCertificate(caDER)
	if err != nil {
		t.Fatal(err)
	}

	leafKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	leafTmpl := &x509.Certificate{
		SerialNumber: big.NewInt(2),
		Subject:      pkix.Name{CommonName: "127.0.0.1"},
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
		DNSNames:     []string{"localhost"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(24 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	leafDER, err := x509.CreateCertificate(rand.Reader, leafTmpl, caCert, &leafKey.PublicKey, caKey)
	if err != nil {
		t.Fatal(err)
	}

	tlsSrv := httptest.NewUnstartedServer(engine)
	tlsSrv.TLS = &tls.Config{
		MinVersion: tls.VersionTLS12,
		Certificates: []tls.Certificate{{
			Certificate: [][]byte{leafDER, caDER},
			PrivateKey:  leafKey,
		}},
	}
	tlsSrv.StartTLS()
	defer tlsSrv.Close()

	caPath := filepath.Join(tmpDir, "loopback-ca.pem")
	pemBytes := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: caDER})
	if err := os.WriteFile(caPath, pemBytes, 0o600); err != nil {
		t.Fatal(err)
	}

	certPool := x509.NewCertPool()
	certPool.AddCert(caCert)
	adminHTTP := &http.Client{
		Transport: &http.Transport{
			TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: certPool},
		},
	}
	adminJWT := loginOverClient(t, adminHTTP, tlsSrv.URL, "admin", "super-loopback")

	// Define dynamic fields including integer range, richtext, region, and image.
	for _, fieldJSON := range []string{
		`{"fieldKey":"asset_tag","label":"资产编号","fieldType":"short_text","required":true,"enabled":true,"sort":10}`,
		`{"fieldKey":"rack_u","label":"机位","fieldType":"integer","required":true,"enabled":true,"sort":20,"configJson":"{\"minValue\":1,\"maxValue\":42}"}`,
		`{"fieldKey":"notes","label":"说明","fieldType":"richtext","required":false,"enabled":true,"sort":30}`,
		`{"fieldKey":"photo","label":"现场图","fieldType":"image","required":true,"enabled":true,"sort":40,"configJson":"{\"maxImages\":1}"}`,
	} {
		req, _ := http.NewRequest(http.MethodPost, tlsSrv.URL+"/admin/enrollment/fields/save", strings.NewReader(fieldJSON))
		req.Header.Set("Authorization", "Bearer "+adminJWT)
		req.Header.Set("Content-Type", "application/json")
		resp, err := adminHTTP.Do(req)
		if err != nil {
			t.Fatalf("save field: %v", err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("save field status=%d", resp.StatusCode)
		}
	}

	// Create valid PNG test image.
	pngPath := filepath.Join(tmpDir, "device.png")
	img := image.NewRGBA(image.Rect(0, 0, 12, 12))
	img.Set(1, 1, color.RGBA{R: 37, G: 99, B: 235, A: 255})
	var pngBuf bytes.Buffer
	_ = png.Encode(&pngBuf, img)
	_ = os.WriteFile(pngPath, pngBuf.Bytes(), 0o600)

	location := ops.OpsLocation{Name: "TLS Test Lab", Status: ops.StatusEnabled}
	if err := gdb.Create(&location).Error; err != nil {
		t.Fatal(err)
	}

	issueToken := func(label string, locationID uint64) string {
		body := map[string]any{"label": label, "ttlMinutes": 15}
		if locationID != 0 {
			body["allowedLocationIds"] = []uint64{locationID}
		}
		raw, _ := json.Marshal(body)
		req, _ := http.NewRequest(http.MethodPost, tlsSrv.URL+"/admin/enrollment/tokens", bytes.NewReader(raw))
		req.Header.Set("Authorization", "Bearer "+adminJWT)
		req.Header.Set("Content-Type", "application/json")
		resp, err := adminHTTP.Do(req)
		if err != nil {
			t.Fatalf("issue token: %v", err)
		}
		defer resp.Body.Close()
		var out struct {
			Data struct {
				EnrollmentToken string `json:"enrollmentToken"`
			} `json:"data"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&out)
		if out.Data.EnrollmentToken == "" {
			t.Fatalf("empty enrollment token for %s", label)
		}
		return out.Data.EnrollmentToken
	}

	verifyClientBinary := func(name, bin, expectedCore, expectedGUI string, extraArgs ...string) {
		t.Helper()
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()

		stateDir := filepath.Join(tmpDir, "state-"+name)
		sockPath := filepath.Join(tmpDir, name+".sock")
		args := append([]string{"service", "--state-dir", stateDir, "--ipc-addr", sockPath}, extraArgs...)
		cmd := exec.CommandContext(ctx, bin, args...)
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		if err := cmd.Start(); err != nil {
			t.Fatalf("start %s service: %v", name, err)
		}
		defer func() {
			cancel()
			_ = cmd.Wait()
		}()
		waitSocket(t, sockPath)

		// 1. Capabilities check over IPC v1.
		capsResp := callUnixIPC(t, sockPath, "get_capabilities", nil)
		if !capsResp.OK {
			t.Fatalf("%s get_capabilities failed: %+v", name, capsResp)
		}
		var caps struct {
			ProtocolVersion int    `json:"protocolVersion"`
			Core            string `json:"core"`
			GUI             string `json:"gui"`
		}
		_ = json.Unmarshal(capsResp.Result, &caps)
		if caps.ProtocolVersion != 1 || caps.Core != expectedCore || caps.GUI != expectedGUI {
			t.Fatalf("%s unexpected capabilities: %+v", name, caps)
		}

		// 2. Negative TLS check: probing without trusted CA MUST fail.
		badTLS := callUnixIPC(t, sockPath, "probe_server", map[string]any{"serverUrl": tlsSrv.URL})
		if badTLS.OK {
			t.Fatalf("%s expected untrusted TLS probe to fail", name)
		}

		// 3. Trusted TLS probe + schema fetch + real PNG staging + enrollment!
		var selectedLocation uint64
		if expectedCore == "go" {
			selectedLocation = location.ID
		}
		tok := issueToken(name, selectedLocation)
		okProbe := callUnixIPC(t, sockPath, "probe_server", map[string]any{"serverUrl": tlsSrv.URL, "caCertPath": caPath})
		if !okProbe.OK {
			t.Fatalf("%s trusted TLS probe failed: %+v (stderr=%s)", name, okProbe, stderr.String())
		}

		if selectedLocation != 0 {
			schema := callUnixIPC(t, sockPath, "fetch_schema", map[string]any{
				"serverUrl": tlsSrv.URL, "caCertPath": caPath, "enrollmentToken": tok,
			})
			var choices struct {
				Locations []struct {
					ID    uint64 `json:"id"`
					Label string `json:"label"`
				} `json:"locations"`
			}
			if !schema.OK || json.Unmarshal(schema.Result, &choices) != nil || len(choices.Locations) != 1 ||
				choices.Locations[0].ID != selectedLocation || choices.Locations[0].Label != location.Name {
				t.Fatalf("%s expected the scoped TLS schema location over IPC", name)
			}
		}

		stageResp := callUnixIPC(t, sockPath, "stage_image", map[string]any{
			"serverUrl":       tlsSrv.URL,
			"caCertPath":      caPath,
			"enrollmentToken": tok,
			"fieldKey":        "photo",
			"filePath":        pngPath,
		})
		if !stageResp.OK {
			t.Fatalf("%s stage_image failed: %+v", name, stageResp)
		}
		var staged struct {
			FileID string `json:"fileId"`
		}
		_ = json.Unmarshal(stageResp.Result, &staged)
		if !strings.HasPrefix(staged.FileID, "img_") {
			t.Fatalf("%s unexpected staged fileId: %q", name, staged.FileID)
		}

		enrollResp := callUnixIPC(t, sockPath, "enroll", map[string]any{
			"serverUrl":       tlsSrv.URL,
			"caCertPath":      caPath,
			"enrollmentToken": tok,
			"deviceName":      "real-" + name + "-node",
			"location":        "",
			"locationId":      selectedLocation,
			"devicePassword":  "LocalPass#2026",
			"profileValues": map[string]any{
				"asset_tag": "ASSET-" + strings.ToUpper(name),
				"rack_u":    8,
				"notes":     "<p>ok</p><script>bad()</script>",
				"photo":     []string{staged.FileID},
			},
		})
		if !enrollResp.OK {
			t.Fatalf("%s enroll failed: %+v", name, enrollResp)
		}
		var pubStatus struct {
			Enrolled     bool   `json:"enrolled"`
			Online       bool   `json:"online"`
			BindingState string `json:"bindingState"`
			DeviceID     uint64 `json:"deviceId"`
			Location     string `json:"location"`
		}
		_ = json.Unmarshal(enrollResp.Result, &pubStatus)
		if !pubStatus.Enrolled || pubStatus.Online || pubStatus.BindingState != "enrolled" || pubStatus.DeviceID == 0 {
			t.Fatalf("%s invalid post-enrollment status: %+v", name, pubStatus)
		}

		var bound ops.OpsDevice
		if err := gdb.First(&bound, pubStatus.DeviceID).Error; err != nil || bound.LocationID != selectedLocation {
			t.Fatalf("%s persisted enrollment location did not match requested scope: %d, %v", name, bound.LocationID, err)
		}
		if selectedLocation != 0 && pubStatus.Location != location.Name {
			t.Fatalf("%s local display did not use the authorized server location name: %q", name, pubStatus.Location)
		}

		// 4. Device password gate: wrong password rejected, right password succeeds.
		wrongPwd := callUnixIPC(t, sockPath, "update_profile", map[string]any{
			"devicePassword":  "WrongPass",
			"deviceName":      "hijack",
			"expectedVersion": 1,
		})
		if wrongPwd.OK {
			t.Fatalf("%s expected wrong device password to fail", name)
		}
		okUpd := callUnixIPC(t, sockPath, "update_profile", map[string]any{
			"devicePassword":  "LocalPass#2026",
			"deviceName":      "real-" + name + "-renamed",
			"location":        "Lab-2F",
			"expectedVersion": 1,
			"profileValues": map[string]any{
				"asset_tag": "ASSET-" + strings.ToUpper(name) + "-V2",
				"rack_u":    10,
				"photo":     []string{staged.FileID},
			},
		})
		if !okUpd.OK {
			t.Fatalf("%s update_profile failed: %+v", name, okUpd)
		}

		// 4b. Independent change_device_password: wrong old password rejected, valid change invalidates old password immediately & preserves binding.
		badChg := callUnixIPC(t, sockPath, "change_device_password", map[string]any{
			"oldPassword":     "WrongOld",
			"newPassword":     "RotatedPass#2026",
			"confirmPassword": "RotatedPass#2026",
		})
		if badChg.OK {
			t.Fatalf("%s expected wrong oldPassword to be rejected", name)
		}
		okChg := callUnixIPC(t, sockPath, "change_device_password", map[string]any{
			"oldPassword":     "LocalPass#2026",
			"newPassword":     "RotatedPass#2026",
			"confirmPassword": "RotatedPass#2026",
		})
		if !okChg.OK {
			t.Fatalf("%s change_device_password failed: %+v", name, okChg)
		}
		oldPwdNowRejected := callUnixIPC(t, sockPath, "update_profile", map[string]any{
			"devicePassword":  "LocalPass#2026",
			"deviceName":      "should-fail",
			"expectedVersion": 2,
		})
		if oldPwdNowRejected.OK {
			t.Fatalf("%s expected old password to be immediately invalidated after change", name)
		}
		newPwdWorks := callUnixIPC(t, sockPath, "update_profile", map[string]any{
			"devicePassword":  "RotatedPass#2026",
			"deviceName":      "real-" + name + "-renamed-v3",
			"location":        "Lab-3F",
			"expectedVersion": 2,
			"profileValues": map[string]any{
				"asset_tag": "ASSET-" + strings.ToUpper(name) + "-V3",
				"rack_u":    12,
				"photo":     []string{staged.FileID},
			},
		})
		if !newPwdWorks.OK {
			t.Fatalf("%s expected new rotated password to succeed on update_profile: %+v", name, newPwdWorks)
		}

		// 5. Flush diagnostics queue & confirm server ack drained queue.
		flushResp := callUnixIPC(t, sockPath, "flush_diagnostics", nil)
		if !flushResp.OK {
			t.Fatalf("%s flush_diagnostics failed: %+v", name, flushResp)
		}
		diagResp := callUnixIPC(t, sockPath, "get_diagnostics", nil)
		var diag struct {
			PendingCount int `json:"pendingCount"`
		}
		_ = json.Unmarshal(diagResp.Result, &diag)
		if diag.PendingCount != 0 {
			t.Fatalf("%s expected 0 pending diagnostics after flush, got %d", name, diag.PendingCount)
		}
	}

	verifyClientBinary("go-mygo", goBin, "go", "mygo")
	verifyClientBinary("rust-cpui", rsBin, "rust", "cpui")

	// Confirm both devices and full audit history exist in AuroraOps DB.
	devices, err := enrollSvc.ListEnrolledDevices(context.Background())
	if err != nil || len(devices) != 2 {
		t.Fatalf("expected 2 enrolled devices in DB, got len=%d err=%v", len(devices), err)
	}
	for _, d := range devices {
		if d.Online {
			t.Fatalf("device %d must not be marked online without management tunnel", d.DeviceID)
		}
	}
	audits, err := enrollSvc.ListAudits(context.Background())
	if err != nil || len(audits) < 10 {
		t.Fatalf("expected comprehensive audit trail, got len=%d err=%v", len(audits), err)
	}
}
