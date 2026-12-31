package tunnel

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"auroraops/internal/pkg/agentproto"
	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
)

type SessionKind string

const (
	SessionTerminal SessionKind = "terminal"
	SessionDesktop  SessionKind = "desktop"

	sessionMaxLifetime = 2 * time.Hour
)

type Session struct {
	ID        string      `json:"sessionId"`
	Kind      SessionKind `json:"kind"`
	DeviceID  uint64      `json:"deviceId"`
	UserID    int64       `json:"userId,omitempty"`
	CreatedAt time.Time   `json:"createdAt"`
}

// DeviceConn tracks a connected device over the TCP :8099 channel.
type DeviceConn struct {
	DeviceID    uint64
	Conn        net.Conn
	ConnectedAt time.Time
	LastSeenAt  time.Time
}

// Manager coordinates connected devices (TCP :8099 & WebSocket agent channel),
// telemetry ring buffers, and WebSocket terminal/desktop/file sessions.
type Manager struct {
	mu             sync.RWMutex
	devices        map[uint64]*DeviceConn
	agents         map[uint64]*AgentConn
	gpuTunnels     map[uint64]*gpuDesktopTunnel
	airhandQUIC    map[uint64]*airhandQUICPeer
	airhandWS      map[uint64]*airhandWSPeer
	quicRunning    bool
	quicAddr       string
	quicFingerprint string
	disconnectedAt map[uint64]time.Time
	sessions       map[string]*Session
	pendingRPC     map[string]*pendingRPC
	streams        map[string]*streamSink
	sshSessions    map[string]*sshSession
	sshForwards    map[string]*sshForward
	sshReverse     map[string]*sshReverseForward
	telemetry      *TelemetryStore
	upgrader            websocket.Upgrader
	deviceAccess        func(c *gin.Context, deviceID uint64) bool
	deviceSummaryFilter func(c *gin.Context, ids []uint64) []uint64
	onAgentMessage      func(ctx context.Context, deviceID uint64, frame agentproto.Frame)
	onAgentOnline  func(ctx context.Context, deviceID uint64)
}

func NewManager() *Manager {
	m := &Manager{
		devices:        make(map[uint64]*DeviceConn),
		agents:         make(map[uint64]*AgentConn),
		gpuTunnels:     make(map[uint64]*gpuDesktopTunnel),
		airhandQUIC:    make(map[uint64]*airhandQUICPeer),
		airhandWS:      make(map[uint64]*airhandWSPeer),
		disconnectedAt: make(map[uint64]time.Time),
		sessions:       make(map[string]*Session),
		pendingRPC:     make(map[string]*pendingRPC),
		streams:        make(map[string]*streamSink),
		sshSessions:    make(map[string]*sshSession),
		sshForwards:    make(map[string]*sshForward),
		sshReverse:     make(map[string]*sshReverseForward),
		upgrader: websocket.Upgrader{
			CheckOrigin: func(r *http.Request) bool {
				origin := strings.TrimSpace(r.Header.Get("Origin"))
				if origin == "" {
					return true
				}
				u, err := url.Parse(origin)
				if err != nil {
					return false
				}
				return strings.EqualFold(u.Host, r.Host)
			},
		},
	}
	m.telemetry = NewTelemetryStore(m)
	return m
}

func (m *Manager) Telemetry() *TelemetryStore { return m.telemetry }

func (m *Manager) SetDeviceAccessCheck(fn func(c *gin.Context, deviceID uint64) bool) {
	m.mu.Lock()
	m.deviceAccess = fn
	m.mu.Unlock()
}

func (m *Manager) SetDeviceSummaryFilter(fn func(c *gin.Context, ids []uint64) []uint64) {
	m.mu.Lock()
	m.deviceSummaryFilter = fn
	m.mu.Unlock()
}

func (m *Manager) SetAgentChatHooks(
	onOnline func(ctx context.Context, deviceID uint64),
	onMessage func(ctx context.Context, deviceID uint64, frame agentproto.Frame),
) {
	m.mu.Lock()
	m.onAgentOnline = onOnline
	m.onAgentMessage = onMessage
	m.mu.Unlock()
}

func (m *Manager) allowDeviceAccess(c *gin.Context, deviceID uint64) bool {
	m.mu.RLock()
	fn := m.deviceAccess
	m.mu.RUnlock()
	if fn == nil {
		return true
	}
	return fn(c, deviceID)
}

func (m *Manager) RegisterDevice(deviceID uint64, conn net.Conn) {
	now := time.Now()
	m.mu.Lock()
	defer m.mu.Unlock()
	if old, ok := m.devices[deviceID]; ok && old.Conn != nil && old.Conn != conn {
		_ = old.Conn.Close()
	}
	m.devices[deviceID] = &DeviceConn{
		DeviceID:    deviceID,
		Conn:        conn,
		ConnectedAt: now,
		LastSeenAt:  now,
	}
}

func (m *Manager) UnregisterDevice(deviceID uint64, conn net.Conn) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if cur, ok := m.devices[deviceID]; ok && cur.Conn == conn {
		delete(m.devices, deviceID)
	}
}

func (m *Manager) IsDeviceOnline(deviceID uint64) bool {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if _, ok := m.agents[deviceID]; ok {
		return true
	}
	_, ok := m.devices[deviceID]
	return ok
}

func (m *Manager) CreateSession(kind SessionKind, deviceID uint64) *Session {
	return m.CreateSessionForUser(kind, deviceID, 0)
}

func (m *Manager) CreateSessionForUser(kind SessionKind, deviceID uint64, userID int64) *Session {
	buf := make([]byte, 16)
	_, _ = rand.Read(buf)
	now := time.Now()
	sess := &Session{
		ID:        hex.EncodeToString(buf),
		Kind:      kind,
		DeviceID:  deviceID,
		UserID:    userID,
		CreatedAt: now,
	}
	m.mu.Lock()
	// Prune stale sessions on creation to bound memory.
	for id, existing := range m.sessions {
		if now.Sub(existing.CreatedAt) > sessionMaxLifetime {
			delete(m.sessions, id)
		}
	}
	m.sessions[sess.ID] = sess
	m.mu.Unlock()
	return sess
}

func (m *Manager) GetSession(id string) (*Session, bool) {
	m.mu.RLock()
	s, ok := m.sessions[id]
	m.mu.RUnlock()
	if !ok || s == nil {
		return nil, false
	}
	if time.Since(s.CreatedAt) > sessionMaxLifetime {
		m.mu.Lock()
		delete(m.sessions, id)
		m.mu.Unlock()
		return nil, false
	}
	return s, true
}

// ServeTCP starts a lightweight TCP listener on addr (default :8099) for device channel connections.
func (m *Manager) ServeTCP(ctx context.Context, addr string) error {
	if addr == "" {
		return nil
	}
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	slog.Info("AuroraOps device TCP channel listening", "addr", addr)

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
			slog.Warn("TCP accept error", "error", err)
			continue
		}
		go m.handleDeviceConn(ctx, conn)
	}
}

type helloFrame struct {
	Type     string `json:"type"`
	DeviceID uint64 `json:"deviceId"`
}

func (m *Manager) handleDeviceConn(ctx context.Context, conn net.Conn) {
	defer conn.Close()
	dec := json.NewDecoder(conn)
	var deviceID uint64
	for {
		select {
		case <-ctx.Done():
			return
		default:
		}
		_ = conn.SetReadDeadline(time.Now().Add(2 * time.Minute))
		var frame helloFrame
		if err := dec.Decode(&frame); err != nil {
			if deviceID > 0 {
				m.UnregisterDevice(deviceID, conn)
			}
			return
		}
		if frame.DeviceID > 0 {
			deviceID = frame.DeviceID
			m.RegisterDevice(deviceID, conn)
		}
	}
}

// HandleWS upgrades terminal/desktop WebSocket sessions and bridges frames.
func (m *Manager) HandleWS(kind SessionKind) gin.HandlerFunc {
	return m.HandleWSWithPrincipal(kind, nil)
}
