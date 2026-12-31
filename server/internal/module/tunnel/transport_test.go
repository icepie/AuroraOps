package tunnel

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"testing"
	"time"

	"auroraops/internal/pkg/agentproto"
	kcp "github.com/xtaci/kcp-go/v5"
)

func pickFreeTCPAddr(t *testing.T) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen tcp: %v", err)
	}
	addr := ln.Addr().String()
	_ = ln.Close()
	return addr
}

func pickFreeUDPAddr(t *testing.T) string {
	t.Helper()
	pc, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen udp: %v", err)
	}
	addr := pc.LocalAddr().String()
	_ = pc.Close()
	return addr
}

func testAuthFn(_ context.Context, uuid, cred string) (uint64, error) {
	if uuid == "dev-uuid-1" && cred == "secret-cred-1" {
		return 42, nil
	}
	return 0, errors.New("invalid credentials")
}

func TestServeTCPAuthAndDisconnectTracking(t *testing.T) {
	mgr := NewManager()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	addr := pickFreeTCPAddr(t)
	go func() {
		_ = mgr.ServeTCPAuth(ctx, addr, testAuthFn, nil)
	}()
	time.Sleep(50 * time.Millisecond)

	// 1. Reject non-auth first frame
	badConn, err := net.DialTimeout("tcp", addr, 2*time.Second)
	if err != nil {
		t.Fatalf("dial tcp bad: %v", err)
	}
	badTr := &streamTransport{kind: "tcp", conn: badConn}
	if err := badTr.WriteFrame(agentproto.Frame{Type: agentproto.FramePing}); err != nil {
		t.Fatalf("write ping: %v", err)
	}
	ack, err := badTr.ReadFrame(2 * time.Second)
	if err != nil || ack.Type != agentproto.FrameAuthRes || ack.Error == "" {
		t.Fatalf("expected auth error for non-auth first frame, got frame=%+v err=%v", ack, err)
	}
	_ = badTr.Close()

	// 2. Reject invalid credentials
	wrongConn, err := net.DialTimeout("tcp", addr, 2*time.Second)
	if err != nil {
		t.Fatalf("dial tcp wrong: %v", err)
	}
	wrongTr := &streamTransport{kind: "tcp", conn: wrongConn}
	wrongPayload, _ := json.Marshal(map[string]string{"deviceUuid": "dev-uuid-1", "deviceCredential": "wrong"})
	_ = wrongTr.WriteFrame(agentproto.Frame{Type: agentproto.FrameAuth, Payload: wrongPayload})
	ack, err = wrongTr.ReadFrame(2 * time.Second)
	if err != nil || ack.Type != agentproto.FrameAuthRes || ack.Error == "" {
		t.Fatalf("expected auth error for wrong credentials, got frame=%+v err=%v", ack, err)
	}
	_ = wrongTr.Close()

	// 3. Valid credentials connect, pass RPC, and trigger explicit disconnect tracking on close
	conn, err := net.DialTimeout("tcp", addr, 2*time.Second)
	if err != nil {
		t.Fatalf("dial tcp ok: %v", err)
	}
	tr := &streamTransport{kind: "tcp", conn: conn}
	okPayload, _ := json.Marshal(map[string]string{"deviceUuid": "dev-uuid-1", "deviceCredential": "secret-cred-1"})
	if err := tr.WriteFrame(agentproto.Frame{Type: agentproto.FrameAuth, Payload: okPayload}); err != nil {
		t.Fatalf("write auth: %v", err)
	}
	ack, err = tr.ReadFrame(2 * time.Second)
	if err != nil || ack.Type != agentproto.FrameAuthRes || ack.Error != "" {
		t.Fatalf("expected successful auth ack, got frame=%+v err=%v", ack, err)
	}

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && !mgr.IsDeviceOnline(42) {
		time.Sleep(15 * time.Millisecond)
	}
	if !mgr.IsDeviceOnline(42) {
		t.Fatalf("expected device 42 online via TCP")
	}

	// Simulate client responding to an ExecCommand RPC
	doneEcho := make(chan struct{})
	go func() {
		defer close(doneEcho)
		req, err := tr.ReadFrame(2 * time.Second)
		if err != nil || req.Type != agentproto.FrameExecCommand {
			return
		}
		resPayload, _ := json.Marshal(map[string]any{"exitCode": 0, "stdout": "ok\n"})
		_ = tr.WriteFrame(agentproto.Frame{
			Type:      agentproto.FrameExecCommandRes,
			RequestID: req.RequestID,
			Payload:   resPayload,
		})
	}()

	rpcCtx, rpcCancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer rpcCancel()
	resp, err := mgr.SendRPC(rpcCtx, 42, agentproto.Frame{
		Type:    agentproto.FrameExecCommand,
		Payload: json.RawMessage(`{"command":"echo ok"}`),
	})
	if err != nil {
		t.Fatalf("SendRPC over TCP failed: %v", err)
	}
	if resp.Type != agentproto.FrameExecCommandRes {
		t.Fatalf("unexpected RPC response type: %s", resp.Type)
	}
	<-doneEcho

	// Simulate client responding to a CollectInventory RPC
	doneCollect := make(chan struct{})
	go func() {
		defer close(doneCollect)
		req, err := tr.ReadFrame(2 * time.Second)
		if err != nil || req.Type != agentproto.FrameCollectInventory {
			return
		}
		resPayload, _ := json.Marshal(map[string]any{"snapshotId": "snap-1", "completeness": "complete"})
		_ = tr.WriteFrame(agentproto.Frame{
			Type:      agentproto.FrameCollectInventoryRes,
			RequestID: req.RequestID,
			Payload:   resPayload,
		})
	}()
	rpcCtx2, rpcCancel2 := context.WithTimeout(context.Background(), 2*time.Second)
	defer rpcCancel2()
	resp2, err := mgr.SendRPC(rpcCtx2, 42, agentproto.Frame{
		Type:   agentproto.FrameCollectInventory,
		Action: "admin_refresh",
	})
	if err != nil {
		t.Fatalf("SendRPC CollectInventory over TCP failed: %v", err)
	}
	if resp2.Type != agentproto.FrameCollectInventoryRes {
		t.Fatalf("unexpected collect RPC response type: %s", resp2.Type)
	}
	<-doneCollect

	go func() {
		req, err := tr.ReadFrame(2 * time.Second)
		if err != nil || req.Type != agentproto.FrameNetworkReq {
			return
		}
		_ = tr.WriteFrame(agentproto.Frame{
			Type:      agentproto.FrameNetworkRes,
			RequestID: req.RequestID,
			Payload:   json.RawMessage(`{"interfaces":[{"name":"eno2"}]}`),
		})
	}()
	networkCtx, cancelNetwork := context.WithTimeout(ctx, 2*time.Second)
	defer cancelNetwork()
	networkRes, err := mgr.SendRPC(networkCtx, 42, agentproto.Frame{
		Type:    agentproto.FrameNetworkReq,
		Payload: json.RawMessage(`{"action":"list"}`),
	})
	if err != nil || networkRes.Type != agentproto.FrameNetworkRes {
		t.Fatalf("network RPC got %+v, %v", networkRes, err)
	}

	// Close and ensure explicit disconnect is recorded
	beforeClose := time.Now().Add(-time.Second)
	_ = tr.Close()
	deadline = time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && mgr.IsDeviceOnline(42) {
		time.Sleep(15 * time.Millisecond)
	}
	if mgr.IsDeviceOnline(42) {
		t.Fatalf("expected device 42 offline after close")
	}
	if !mgr.WasExplicitlyDisconnectedSince(42, &beforeClose) {
		t.Fatalf("expected explicit disconnect timestamp after close")
	}
}

func TestServeKCPAuthHandshake(t *testing.T) {
	mgr := NewManager()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	addr := pickFreeUDPAddr(t)
	go func() {
		_ = mgr.ServeKCPAuth(ctx, addr, testAuthFn, nil)
	}()
	time.Sleep(60 * time.Millisecond)

	// 1. Invalid credentials must still receive auth_res before KCP session closes
	badSess, err := kcp.DialWithOptions(addr, nil, 0, 0)
	if err != nil {
		t.Fatalf("dial kcp bad: %v", err)
	}
	badSess.SetStreamMode(true)
	badSess.SetWriteDelay(false)
	badSess.SetNoDelay(1, 10, 2, 1)
	badSess.SetWindowSize(128, 128)
	badSess.SetACKNoDelay(true)
	badTr := &streamTransport{kind: "kcp", conn: badSess}
	badPayload, _ := json.Marshal(map[string]string{"deviceUuid": "dev-uuid-1", "deviceCredential": "wrong"})
	if err := badTr.WriteFrame(agentproto.Frame{Type: agentproto.FrameAuth, Payload: badPayload}); err != nil {
		t.Fatalf("write kcp bad auth: %v", err)
	}
	badAck, err := badTr.ReadFrame(2 * time.Second)
	_ = badTr.Close()
	if err != nil || badAck.Type != agentproto.FrameAuthRes || badAck.Error == "" {
		t.Fatalf("expected KCP auth error response, got frame=%+v err=%v", badAck, err)
	}

	// 2. Valid credentials connect over KCP
	sess, err := kcp.DialWithOptions(addr, nil, 0, 0)
	if err != nil {
		t.Fatalf("dial kcp: %v", err)
	}
	sess.SetStreamMode(true)
	sess.SetNoDelay(1, 10, 2, 1)
	sess.SetWindowSize(128, 128)
	sess.SetACKNoDelay(true)
	tr := &streamTransport{kind: "kcp", conn: sess}
	defer tr.Close()

	okPayload, _ := json.Marshal(map[string]string{"deviceUuid": "dev-uuid-1", "deviceCredential": "secret-cred-1"})
	if err := tr.WriteFrame(agentproto.Frame{Type: agentproto.FrameAuth, Payload: okPayload}); err != nil {
		t.Fatalf("write kcp auth: %v", err)
	}
	ack, err := tr.ReadFrame(3 * time.Second)
	if err != nil || ack.Type != agentproto.FrameAuthRes || ack.Error != "" {
		t.Fatalf("expected successful KCP auth ack, got frame=%+v err=%v", ack, err)
	}

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && !mgr.IsDeviceOnline(42) {
		time.Sleep(15 * time.Millisecond)
	}
	if !mgr.IsDeviceOnline(42) {
		t.Fatalf("expected device 42 online via KCP")
	}
}
