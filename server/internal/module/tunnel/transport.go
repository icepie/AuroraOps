package tunnel

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"strings"
	"sync"
	"time"

	"auroraops/internal/pkg/agentproto"
	"github.com/gorilla/websocket"
	kcp "github.com/xtaci/kcp-go/v5"
)

// DeviceTransport abstracts WebSocket, TCP, and KCP links using the same
// multiplexed agentproto.Frame contract (modeled after RDev's DeviceTransport).
type DeviceTransport interface {
	Kind() string // "ws" | "tcp" | "kcp"
	ReadFrame(timeout time.Duration) (agentproto.Frame, error)
	WriteFrame(frame agentproto.Frame) error
	Close() error
	RemoteAddr() string
}

type wsTransport struct {
	ws      *websocket.Conn
	writeMu sync.Mutex
}

func (t *wsTransport) Kind() string { return "ws" }

func (t *wsTransport) ReadFrame(timeout time.Duration) (agentproto.Frame, error) {
	if timeout > 0 {
		_ = t.ws.SetReadDeadline(time.Now().Add(timeout))
	}
	var frame agentproto.Frame
	err := t.ws.ReadJSON(&frame)
	return frame, err
}

func (t *wsTransport) WriteFrame(frame agentproto.Frame) error {
	t.writeMu.Lock()
	defer t.writeMu.Unlock()
	_ = t.ws.SetWriteDeadline(time.Now().Add(15 * time.Second))
	return t.ws.WriteJSON(frame)
}

func (t *wsTransport) Close() error {
	t.writeMu.Lock()
	defer t.writeMu.Unlock()
	return t.ws.Close()
}

func (t *wsTransport) RemoteAddr() string {
	if t.ws == nil || t.ws.RemoteAddr() == nil {
		return ""
	}
	return t.ws.RemoteAddr().String()
}

type streamTransport struct {
	kind    string // "tcp" | "kcp"
	conn    net.Conn
	writeMu sync.Mutex
}

func (t *streamTransport) Kind() string { return t.kind }

func (t *streamTransport) ReadFrame(timeout time.Duration) (agentproto.Frame, error) {
	for {
		if timeout > 0 {
			_ = t.conn.SetReadDeadline(time.Now().Add(timeout))
		}
		wf, err := agentproto.ReadWireFrame(t.conn)
		if err != nil {
			return agentproto.Frame{}, err
		}
		switch wf.Kind {
		case agentproto.WireKindJSON:
			var frame agentproto.Frame
			if err := json.Unmarshal(wf.Payload, &frame); err != nil {
				return agentproto.Frame{}, err
			}
			return frame, nil
		case agentproto.WireKindPing:
			_ = t.writeRaw(agentproto.WireKindPong, wf.Payload)
		case agentproto.WireKindPong:
			return agentproto.Frame{Type: agentproto.FramePong}, nil
		case agentproto.WireKindClose:
			return agentproto.Frame{}, errors.New("peer closed stream transport")
		}
	}
}

func (t *streamTransport) writeRaw(kind byte, payload []byte) error {
	t.writeMu.Lock()
	defer t.writeMu.Unlock()
	_ = t.conn.SetWriteDeadline(time.Now().Add(15 * time.Second))
	return agentproto.WriteWireFrame(t.conn, kind, payload)
}

func (t *streamTransport) WriteFrame(frame agentproto.Frame) error {
	raw, err := json.Marshal(frame)
	if err != nil {
		return err
	}
	return t.writeRaw(agentproto.WireKindJSON, raw)
}

func (t *streamTransport) Close() error {
	_ = t.writeRaw(agentproto.WireKindClose, nil)
	if t.kind == "kcp" {
		// kcp-go v5 UDPSession.Close() discards queued async sender packets immediately;
		// allow a short drain window so final auth_res/close frames flush onto UDP.
		time.Sleep(150 * time.Millisecond)
	}
	return t.conn.Close()
}

func (t *streamTransport) RemoteAddr() string {
	if t.conn == nil || t.conn.RemoteAddr() == nil {
		return ""
	}
	return t.conn.RemoteAddr().String()
}

type streamAuthPayload struct {
	DeviceUUID       string `json:"deviceUuid"`
	DeviceCredential string `json:"deviceCredential"`
}

// ServeTCPAuth starts an authenticated RDev-style framed TCP device channel listener.
func (m *Manager) ServeTCPAuth(ctx context.Context, addr string, authFn DeviceAuthenticator, onHeartbeat DeviceHeartbeatHook) error {
	if authFn == nil {
		return errors.New("device authenticator is required for TCP channel")
	}
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	slog.Info("AuroraOps authenticated TCP device channel listening", "addr", addr)
	go func() {
		<-ctx.Done()
		_ = ln.Close()
	}()
	for {
		conn, err := ln.Accept()
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return err
		}
		if tc, ok := conn.(*net.TCPConn); ok {
			_ = tc.SetNoDelay(true)
			_ = tc.SetKeepAlive(true)
			_ = tc.SetKeepAlivePeriod(30 * time.Second)
		}
		go m.handleAuthenticatedStream(ctx, &streamTransport{kind: "tcp", conn: conn}, authFn, onHeartbeat)
	}
}

// ServeKCPAuth starts an authenticated RDev-style KCP/UDP device channel listener.
func (m *Manager) ServeKCPAuth(ctx context.Context, addr string, authFn DeviceAuthenticator, onHeartbeat DeviceHeartbeatHook) error {
	if authFn == nil {
		return errors.New("device authenticator is required for KCP channel")
	}
	ln, err := kcp.ListenWithOptions(addr, nil, 0, 0)
	if err != nil {
		return err
	}
	slog.Info("AuroraOps authenticated KCP device channel listening", "addr", addr)
	go func() {
		<-ctx.Done()
		_ = ln.Close()
	}()
	for {
		sess, err := ln.AcceptKCP()
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return err
		}
		// Match RDev low-latency KCP tuning
		sess.SetStreamMode(true)
		sess.SetWriteDelay(false)
		sess.SetNoDelay(1, 10, 2, 1)
		sess.SetWindowSize(128, 128)
		sess.SetACKNoDelay(true)
		go m.handleAuthenticatedStream(ctx, &streamTransport{kind: "kcp", conn: sess}, authFn, onHeartbeat)
	}
}

func (m *Manager) handleAuthenticatedStream(
	ctx context.Context,
	tr DeviceTransport,
	authFn DeviceAuthenticator,
	onHeartbeat DeviceHeartbeatHook,
) {
	defer tr.Close()

	frame, err := tr.ReadFrame(10 * time.Second)
	if err != nil {
		return
	}
	if frame.Type != agentproto.FrameAuth {
		_ = tr.WriteFrame(agentproto.Frame{Type: agentproto.FrameAuthRes, Error: "first frame must be auth"})
		return
	}
	var cred streamAuthPayload
	if err := json.Unmarshal(frame.Payload, &cred); err != nil {
		_ = tr.WriteFrame(agentproto.Frame{Type: agentproto.FrameAuthRes, Error: "invalid auth payload"})
		return
	}
	cred.DeviceUUID = strings.TrimSpace(cred.DeviceUUID)
	cred.DeviceCredential = strings.TrimSpace(cred.DeviceCredential)
	if cred.DeviceUUID == "" || cred.DeviceCredential == "" {
		_ = tr.WriteFrame(agentproto.Frame{Type: agentproto.FrameAuthRes, Error: "missing device credentials"})
		return
	}
	authCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	deviceID, err := authFn(authCtx, cred.DeviceUUID, cred.DeviceCredential)
	cancel()
	if err != nil || deviceID == 0 {
		_ = tr.WriteFrame(agentproto.Frame{Type: agentproto.FrameAuthRes, Error: "invalid device credentials"})
		return
	}

	ackPayload, _ := json.Marshal(map[string]any{
		"ok":        true,
		"deviceId":  deviceID,
		"transport": tr.Kind(),
	})
	if err := tr.WriteFrame(agentproto.Frame{
		Type:    agentproto.FrameAuthRes,
		Payload: ackPayload,
	}); err != nil {
		return
	}

	m.serveAgentConnection(ctx, deviceID, cred.DeviceUUID, tr, onHeartbeat)
}
