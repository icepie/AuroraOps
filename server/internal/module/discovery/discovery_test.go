package discovery

import (
	"context"
	"encoding/json"
	"net"
	"testing"
	"time"

	"auroraops/internal/module/enrollment"
	"auroraops/internal/module/ops"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/schema"
)

func pickUDPPort(t *testing.T) int {
	t.Helper()
	pc, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 0})
	if err != nil {
		t.Fatalf("listen udp: %v", err)
	}
	port := pc.LocalAddr().(*net.UDPAddr).Port
	_ = pc.Close()
	return port
}

func TestServerResponderAndClientScanRoundtrip(t *testing.T) {
	serverPort := pickUDPPort(t)
	clientPort := pickUDPPort(t)

	svc := NewService(Config{
		ServerName: "AuroraOps-Test",
		HTTPAddr:   ":18002",
		TCPAddr:    ":8099",
		KCPAddr:    ":8098",
		ServerPort: serverPort,
		ClientPort: clientPort,
	}, nil, nil, nil)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	// 1. Start server discovery responder and verify client discover_server probe receives announce.
	go func() {
		_ = svc.ServeResponder(ctx)
	}()
	time.Sleep(50 * time.Millisecond)

	probeConn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 0})
	if err != nil {
		t.Fatalf("probe udp: %v", err)
	}
	defer probeConn.Close()
	reqRaw, _ := json.Marshal(wirePacket{Magic: ProtocolMagic, Kind: "discover_server", Nonce: "n1"})
	if _, err := probeConn.WriteToUDP(reqRaw, &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: serverPort}); err != nil {
		t.Fatalf("write probe: %v", err)
	}
	_ = probeConn.SetReadDeadline(time.Now().Add(2 * time.Second))
	buf := make([]byte, 4096)
	n, _, err := probeConn.ReadFromUDP(buf)
	if err != nil {
		t.Fatalf("read server announce: %v", err)
	}
	var announce wirePacket
	if err := json.Unmarshal(buf[:n], &announce); err != nil {
		t.Fatalf("unmarshal announce: %v", err)
	}
	if announce.Kind != "server_announce" || announce.ServerName != "AuroraOps-Test" || announce.HTTPPort != 18002 {
		t.Fatalf("unexpected server announce: %+v", announce)
	}

	// 2. Simulate a LAN client responder on clientPort and verify ScanClients discovers it.
	cliConn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4zero, Port: clientPort})
	if err != nil {
		t.Fatalf("mock client udp: %v", err)
	}
	defer cliConn.Close()
	go func() {
		b := make([]byte, 4096)
		for {
			rn, raddr, err := cliConn.ReadFromUDP(b)
			if err != nil {
				return
			}
			var p wirePacket
			if json.Unmarshal(b[:rn], &p) != nil || p.Kind != "discover_client" {
				continue
			}
			reply, _ := json.Marshal(wirePacket{
				Magic:         ProtocolMagic,
				Kind:          "client_announce",
				Nonce:         p.Nonce,
				DeviceUUID:    "uuid-lan-test-1",
				Hostname:      "kylin-lab-01",
				OSName:        "linux",
				Arch:          "arm64",
				LocalIPs:      []string{"192.168.200.178"},
				MACAddresses:  []string{"aa:bb:cc:dd:ee:01"},
				Enrolled:      false,
				ClientVersion: "0.1.0",
			})
			_, _ = cliConn.WriteToUDP(reply, raddr)
		}
	}()

	items, _, err := svc.ScanClients(ctx, 500*time.Millisecond)
	if err != nil {
		t.Fatalf("ScanClients failed: %v", err)
	}
	if len(items) != 1 || items[0].DeviceUUID != "uuid-lan-test-1" || items[0].Hostname != "kylin-lab-01" {
		t.Fatalf("expected 1 discovered LAN client, got %+v", items)
	}
}

func TestListDiscoveredMatchesEnrolledDeviceInSQLite(t *testing.T) {
	gdb, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{
		NamingStrategy: schema.NamingStrategy{TablePrefix: "hg_", SingularTable: true},
	})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if err := gdb.AutoMigrate(&ops.OpsDevice{}, &enrollment.DeviceEnrollment{}); err != nil {
		t.Fatalf("automigrate: %v", err)
	}
	dev := ops.OpsDevice{Name: "Dev-Enrolled", IP: "10.0.0.9", MacAddress: "00:11:22:33:44:55"}
	if err := gdb.Create(&dev).Error; err != nil {
		t.Fatalf("create device: %v", err)
	}
	if err := gdb.Create(&enrollment.DeviceEnrollment{
		DeviceUUID:     "uuid-enrolled-1",
		DeviceID:       dev.ID,
		BindingState:   enrollment.BindingEnrolled,
		CredentialHash: "hash",
	}).Error; err != nil {
		t.Fatalf("create enrollment: %v", err)
	}

	svc := NewService(Config{ServerName: "Test"}, gdb, nil, nil)
	svc.recordClient(wirePacket{
		Magic:        ProtocolMagic,
		Kind:         "client_announce",
		DeviceUUID:   "uuid-enrolled-1",
		Hostname:     "other-host",
		LocalIPs:     []string{"10.0.0.99"},
		MACAddresses: []string{"aa:bb:cc:dd:ee:ff"},
		Enrolled:     true,
	}, &net.UDPAddr{IP: net.ParseIP("10.0.0.99"), Port: 18098})

	items := svc.ListDiscovered(context.Background())
	if len(items) != 1 || !items[0].Registered || items[0].DeviceID != dev.ID || items[0].RegisteredName != "Dev-Enrolled" {
		t.Fatalf("expected UUID cross-reference match against DeviceEnrollment.binding_state=enrolled, got %+v", items)
	}
}
