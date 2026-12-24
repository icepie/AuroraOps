package discovery

import (
	"context"
	"encoding/json"
	"net"
	"testing"
	"time"
)

func TestSendNetworkConfigUDPRoundtripAndHMAC(t *testing.T) {
	cliConn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 0})
	if err != nil {
		t.Fatalf("listen mock client udp: %v", err)
	}
	defer cliConn.Close()
	cliPort := cliConn.LocalAddr().(*net.UDPAddr).Port

	credHash := "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	wantUUID := "uuid-net-test-1"
	wantMAC := "aa:bb:cc:dd:ee:ff"

	done := make(chan error, 1)
	go func() {
		_ = cliConn.SetReadDeadline(time.Now().Add(3 * time.Second))
		buf := make([]byte, 4096)
		n, raddr, err := cliConn.ReadFromUDP(buf)
		if err != nil {
			done <- err
			return
		}
		var req wirePacket
		if err := json.Unmarshal(buf[:n], &req); err != nil {
			done <- err
			return
		}
		if req.Kind != "net_config" || req.NetConfig == nil {
			done <- nil
			return
		}
		expected := SignNetworkConfigHMAC(credHash, req.Nonce, req.Timestamp, wantUUID, wantMAC, *req.NetConfig)
		ok := req.HMAC == expected && req.DeviceUUID == wantUUID && req.TargetMAC == wantMAC
		ack := wirePacket{
			Magic:      ProtocolMagic,
			Kind:       "net_config_ack",
			Nonce:      req.Nonce,
			DeviceUUID: wantUUID,
			OK:         ok,
			Message:    "mock applied",
		}
		raw, _ := json.Marshal(ack)
		_, err = cliConn.WriteToUDP(raw, raddr)
		done <- err
	}()

	svc := NewService(Config{ClientPort: cliPort}, nil, nil, nil)
	res, err := svc.SendNetworkConfigUDP(
		context.Background(),
		wantUUID,
		"AA-BB-CC-DD-EE-FF",
		credHash,
		"127.0.0.1",
		cliPort,
		NetworkConfigPayload{
			Iface:       "eth0",
			Mode:        "static",
			IP:          "192.168.1.50",
			Prefix:      24,
			Gateway:     "192.168.1.1",
			DNS:         []string{"223.5.5.5"},
			RollbackSec: 60,
		},
		2*time.Second,
	)
	if err != nil {
		t.Fatalf("SendNetworkConfigUDP failed: %v", err)
	}
	if err := <-done; err != nil {
		t.Fatalf("mock client error: %v", err)
	}
	if !res.Acked || !res.OK {
		t.Fatalf("expected acked ok=true, got %+v", res)
	}
}
