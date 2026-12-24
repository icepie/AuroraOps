package router_test

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/binary"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"auroraops/internal/config"
	"auroraops/internal/module/appearance"
	"auroraops/internal/module/auth"
	"auroraops/internal/module/branding"
	"auroraops/internal/module/enrollment"
	"auroraops/internal/module/monitor"
	"auroraops/internal/module/ops"
	"auroraops/internal/module/system"
	"auroraops/internal/module/tunnel"
	"auroraops/internal/pkg/db"
	jwtpkg "auroraops/internal/pkg/jwt"
	"auroraops/internal/pkg/password"
	"auroraops/internal/pkg/rbac"
	"auroraops/internal/router"
	"github.com/gorilla/websocket"
	"github.com/quic-go/quic-go"
)

func writeQUICLenPrefixed(w io.Writer, b []byte) error {
	var hdr [4]byte
	binary.LittleEndian.PutUint32(hdr[:], uint32(len(b)))
	if _, err := w.Write(hdr[:]); err != nil {
		return err
	}
	_, err := w.Write(b)
	return err
}

func readQUICLenPrefixed(r io.Reader) ([]byte, error) {
	var hdr [4]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return nil, err
	}
	n := binary.LittleEndian.Uint32(hdr[:])
	buf := make([]byte, n)
	if _, err := io.ReadFull(r, buf); err != nil {
		return nil, err
	}
	return buf, nil
}

func TestAirhandQUICEndToEndAndProtocolSwitch(t *testing.T) {
	cfg := config.Default()
	cfg.Server.Mode = "test"
	cfg.Server.StaticAdminDir = ""
	cfg.Database.Driver = "sqlite"
	cfg.Database.DSN = "file:airhand_quic_e2e?mode=memory&cache=shared"
	cfg.RBAC.ModelPath = ""

	gdb, err := db.Open(cfg.Database)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	for _, fn := range []func() error{
		func() error { return system.AutoMigrate(gdb) },
		func() error { return auth.AutoMigrateSessions(gdb) },
		func() error { return appearance.AutoMigrate(gdb) },
		func() error { return branding.AutoMigrate(gdb) },
		func() error { return ops.AutoMigrate(gdb) },
		func() error { return enrollment.AutoMigrate(gdb) },
	} {
		if err := fn(); err != nil {
			t.Fatalf("migrate: %v", err)
		}
	}

	enforcer, err := rbac.New(gdb, "", cfg.Database.TablePrefix, cfg.RBAC.SuperRoleKey)
	if err != nil {
		t.Fatalf("rbac: %v", err)
	}
	sysSvc := system.NewService(gdb, enforcer)
	tunnelMgr := tunnel.NewManager()
	jwtMgr := jwtpkg.NewManager(cfg.JWT.Secret, cfg.JWT.Issuer, cfg.JWT.ExpireHours)
	enrollSvc := enrollment.NewService(gdb, tunnelMgr, filepath.Join(t.TempDir(), "imgs"), "AuroraOps-Airhand")

	superRole := system.AdminRole{Name: "超级管理员", Key: "super", Status: system.StatusEnabled}
	if err := gdb.Create(&superRole).Error; err != nil {
		t.Fatalf("seed role: %v", err)
	}
	hash, _ := password.Hash("super123")
	if err := gdb.Create(&system.AdminMember{
		Username:     "admin",
		RealName:     "Admin",
		RoleID:       superRole.ID,
		PasswordHash: hash,
		Status:       system.StatusEnabled,
	}).Error; err != nil {
		t.Fatalf("seed admin: %v", err)
	}

	dev := ops.OpsDevice{Name: "airhand-win11", Hostname: "win11-test", Status: ops.StatusEnabled}
	if err := gdb.Create(&dev).Error; err != nil {
		t.Fatalf("create device: %v", err)
	}

	engine := router.New(router.Dependencies{
		Config:      cfg,
		JWT:         jwtMgr,
		Enforcer:    enforcer,
		AuthH:       auth.NewHandler(sysSvc, jwtMgr, auth.NewSessionStore(gdb)),
		MonitorH:    monitor.NewHandler(),
		BrandingH:   branding.NewHandler(gdb),
		AppearanceH: appearance.NewHandler(gdb),
		SysH:        system.NewHandler(sysSvc),
		OpsH:        ops.NewHandler(gdb, tunnelMgr),
		EnrollH:     enrollment.NewHandler(enrollSvc),
		Tunnel:      tunnelMgr,
	})
	adminToken := login(t, engine, "admin", "super123")

	// Start independent Airhand QUIC listener on ephemeral UDP port
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	authDevice := func(_ context.Context, uuid, cred string) (uint64, error) {
		if uuid == "dev-uuid-1" && cred == "secret-cred" {
			return dev.ID, nil
		}
		return 0, io.EOF
	}
	go func() {
		_ = tunnelMgr.ServeAirhandQUIC(ctx, "127.0.0.1:0", t.TempDir(), authDevice)
	}()

	var quicAddr string
	for i := 0; i < 50; i++ {
		st := tunnelMgr.AirhandQUICStatus()
		if st.Running && st.Address != "" {
			quicAddr = st.Address
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if quicAddr == "" {
		t.Fatal("airhand QUIC listener did not start")
	}

	// Dial QUIC as Rust host
	qConn, err := quic.DialAddr(ctx, quicAddr, &tls.Config{
		InsecureSkipVerify: true,
		NextProtos:         []string{tunnel.AirhandALPN},
	}, &quic.Config{EnableDatagrams: true})
	if err != nil {
		t.Fatalf("dial airhand quic: %v", err)
	}
	defer qConn.CloseWithError(0, "done")

	sig, err := qConn.OpenStreamSync(ctx)
	if err != nil {
		t.Fatalf("open signaling stream: %v", err)
	}
	authPayload, _ := json.Marshal(map[string]any{
		"type":       "auth",
		"deviceUuid": "dev-uuid-1",
		"credential": "secret-cred",
		"codecs":     []string{"h264", "av1"},
		"audio":      true,
		"version":    "0.2.6-rs",
	})
	if err := writeQUICLenPrefixed(sig, authPayload); err != nil {
		t.Fatalf("write auth: %v", err)
	}
	ackRaw, err := readQUICLenPrefixed(sig)
	if err != nil {
		t.Fatalf("read auth ack: %v", err)
	}
	if !strings.Contains(string(ackRaw), `"auth_ok"`) {
		t.Fatalf("unexpected auth ack: %s", string(ackRaw))
	}

	for i := 0; i < 30 && !tunnelMgr.HasAirhandQUIC(dev.ID); i++ {
		time.Sleep(10 * time.Millisecond)
	}
	if !tunnelMgr.HasAirhandQUIC(dev.ID) {
		t.Fatal("expected device registered on airhand QUIC")
	}

	srv := httptest.NewServer(engine)
	defer srv.Close()

	// 1. Test GET/POST /admin/opsDesktop/config
	getReq, _ := http.NewRequest(http.MethodGet, srv.URL+"/admin/opsDesktop/config", nil)
	getReq.Header.Set("Authorization", "Bearer "+adminToken)
	getResp, err := http.DefaultClient.Do(getReq)
	if err != nil || getResp.StatusCode != http.StatusOK {
		t.Fatalf("GET desktop config failed: %v status=%v", err, getResp)
	}
	getResp.Body.Close()

	saveBody := []byte(`{"defaultProtocol":"mjpeg","allowSessionSwitch":true,"maxFps":120,"bitrateKbps":12000,"preferredCodec":"h264"}`)
	saveReq, _ := http.NewRequest(http.MethodPost, srv.URL+"/admin/opsDesktop/config", bytes.NewReader(saveBody))
	saveReq.Header.Set("Authorization", "Bearer "+adminToken)
	saveReq.Header.Set("Content-Type", "application/json")
	saveResp, err := http.DefaultClient.Do(saveReq)
	if err != nil || saveResp.StatusCode != http.StatusOK {
		t.Fatalf("POST desktop config failed: %v", err)
	}
	saveResp.Body.Close()

	createSess := func(body string) map[string]any {
		req, _ := http.NewRequest(http.MethodPost, srv.URL+"/admin/opsDevice/desktop/create", strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+adminToken)
		req.Header.Set("Content-Type", "application/json")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("desktop create: %v", err)
		}
		defer resp.Body.Close()
		var parsed struct {
			Code int            `json:"code"`
			Data map[string]any `json:"data"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil || parsed.Code != 0 {
			t.Fatalf("decode desktop create: %v code=%d", err, parsed.Code)
		}
		return parsed.Data
	}

	d1 := createSess(`{"deviceId":` + jsonNumber(dev.ID) + `}`)
	if d1["desktopProtocol"] != "mjpeg" {
		t.Fatalf("expected global default mjpeg, got %v", d1["desktopProtocol"])
	}

	saveBody2 := []byte(`{"defaultProtocol":"airhand","allowSessionSwitch":true,"transportMode":"quic","audioEnabled":true}`)
	saveReq2, _ := http.NewRequest(http.MethodPost, srv.URL+"/admin/opsDesktop/config", bytes.NewReader(saveBody2))
	saveReq2.Header.Set("Authorization", "Bearer "+adminToken)
	saveReq2.Header.Set("Content-Type", "application/json")
	resp2, _ := http.DefaultClient.Do(saveReq2)
	resp2.Body.Close()

	d2 := createSess(`{"deviceId":` + jsonNumber(dev.ID) + `}`)
	if d2["desktopProtocol"] != "airhand" || d2["airhandTransport"] != "quic" {
		t.Fatalf("expected airhand over quic, got proto=%v transport=%v", d2["desktopProtocol"], d2["airhandTransport"])
	}

	// 4. Connect browser WS to airhandWsPath and verify end-to-end QUIC <-> WS bridge
	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + d2["airhandWsPath"].(string)
	bws, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("dial airhand-ws: %v", err)
	}
	defer bws.Close()

	if err := bws.WriteJSON(map[string]any{"type": "auth", "token": adminToken}); err != nil {
		t.Fatalf("write browser auth: %v", err)
	}

	openRaw, err := readQUICLenPrefixed(sig)
	if err != nil {
		t.Fatalf("host read open signal: %v", err)
	}
	var openMsg struct {
		Type      string `json:"type"`
		SessionID uint64 `json:"sessionId"`
	}
	if err := json.Unmarshal(openRaw, &openMsg); err != nil || openMsg.Type != "open" || openMsg.SessionID == 0 {
		t.Fatalf("unexpected open signal: %s", string(openRaw))
	}

	mt, msgBytes, err := bws.ReadMessage()
	if err != nil || mt != websocket.TextMessage || !strings.Contains(string(msgBytes), `"mode":"quic"`) || !strings.Contains(string(msgBytes), `"audio":true`) {
		t.Fatalf("expected transport quic event, got mt=%d msg=%s err=%v", mt, string(msgBytes), err)
	}

	// Host opens per-frame video uni stream (lane=2) and sends a 24-byte Airhand video packet + payload
	videoUni, err := qConn.OpenUniStreamSync(ctx)
	if err != nil {
		t.Fatalf("open host video uni stream: %v", err)
	}
	var shdr [9]byte
	binary.LittleEndian.PutUint64(shdr[:8], openMsg.SessionID)
	shdr[8] = 2 // lane video stream 0
	_, _ = videoUni.Write(shdr[:])

	mediaPkt := make([]byte, 28)
	mediaPkt[0] = 1  // kind = VIDEO
	mediaPkt[1] = 1  // keyframe
	mediaPkt[2] = 0  // codec = h264
	mediaPkt[3] = 24 // header_len
	binary.LittleEndian.PutUint32(mediaPkt[4:8], 42)
	binary.LittleEndian.PutUint16(mediaPkt[8:10], 1920)
	binary.LittleEndian.PutUint16(mediaPkt[10:12], 1080)
	copy(mediaPkt[24:], []byte{0x00, 0x00, 0x00, 0x01})
	if err := writeQUICLenPrefixed(videoUni, mediaPkt); err != nil {
		t.Fatalf("write video frame: %v", err)
	}
	_ = videoUni.Close()

	mt, gotMedia, err := bws.ReadMessage()
	if err != nil || mt != websocket.BinaryMessage || !bytes.Equal(gotMedia, mediaPkt) {
		t.Fatalf("browser video frame mismatch: mt=%d len=%d err=%v", mt, len(gotMedia), err)
	}

	// Audio uses the same 24-byte media header in a low-latency datagram.
	audioPkt := make([]byte, 27)
	audioPkt[0], audioPkt[1], audioPkt[3] = 3, 1, 24
	copy(audioPkt[24:], []byte{0xfc, 1, 2})
	audioDatagram := make([]byte, 9+len(audioPkt))
	binary.LittleEndian.PutUint64(audioDatagram[:8], openMsg.SessionID)
	audioDatagram[8] = 0
	copy(audioDatagram[9:], audioPkt)
	if err := qConn.SendDatagram(audioDatagram); err != nil {
		t.Fatalf("send audio datagram: %v", err)
	}
	_ = bws.SetReadDeadline(time.Now().Add(5 * time.Second))
	mt, gotMedia, err = bws.ReadMessage()
	if err != nil || mt != websocket.BinaryMessage || !bytes.Equal(gotMedia, audioPkt) {
		t.Fatalf("browser audio packet mismatch: mt=%d len=%d err=%v", mt, len(gotMedia), err)
	}

	// Browser sends binary Ack -> Host receives it as QUIC Datagram
	ackPkt := []byte{0xA1, 0x00, 42, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0}
	if err := bws.WriteMessage(websocket.BinaryMessage, ackPkt); err != nil {
		t.Fatalf("browser write ack: %v", err)
	}
	dgram, err := qConn.ReceiveDatagram(ctx)
	if err != nil {
		t.Fatalf("host receive ack datagram: %v", err)
	}
	if len(dgram) != 9+len(ackPkt) || binary.LittleEndian.Uint64(dgram[:8]) != openMsg.SessionID || dgram[8] != 1 {
		t.Fatalf("unexpected datagram header: %x", dgram)
	}
	if !bytes.Equal(dgram[9:], ackPkt) {
		t.Fatalf("datagram ack payload mismatch: %x", dgram[9:])
	}
}

func jsonNumber(v uint64) string {
	b, _ := json.Marshal(v)
	return string(b)
}
