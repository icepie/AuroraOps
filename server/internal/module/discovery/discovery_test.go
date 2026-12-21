package discovery

import (
	"context"
	"encoding/json"
	"net"
	"testing"
	"time"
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
