package tunnel

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"net"
	"net/http"
	"sync"
	"time"

	"auroraops/internal/middleware"
	jwtpkg "auroraops/internal/pkg/jwt"
	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
)

type SessionKind string

const (
	SessionTerminal SessionKind = "terminal"
	SessionDesktop  SessionKind = "desktop"
)

type Session struct {
	ID        string      `json:"sessionId"`
	Kind      SessionKind `json:"kind"`
	DeviceID  uint64      `json:"deviceId"`
	CreatedAt time.Time   `json:"createdAt"`
}

// DeviceConn tracks a connected device over the TCP :8099 channel.
type DeviceConn struct {
	DeviceID    uint64
	Conn        net.Conn
	ConnectedAt time.Time
	LastSeenAt  time.Time
}

// Manager coordinates connected devices (TCP :8099) and WebSocket terminal/desktop sessions.
type Manager struct {
	mu       sync.RWMutex
	devices  map[uint64]*DeviceConn
	sessions map[string]*Session
	upgrader websocket.Upgrader
}

func NewManager() *Manager {
	return &Manager{
		devices:  make(map[uint64]*DeviceConn),
		sessions: make(map[string]*Session),
		upgrader: websocket.Upgrader{
			CheckOrigin: func(r *http.Request) bool { return true },
		},
	}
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
	_, ok := m.devices[deviceID]
	return ok
}

func (m *Manager) CreateSession(kind SessionKind, deviceID uint64) *Session {
	buf := make([]byte, 16)
	_, _ = rand.Read(buf)
	sess := &Session{
		ID:        hex.EncodeToString(buf),
		Kind:      kind,
		DeviceID:  deviceID,
		CreatedAt: time.Now(),
	}
	m.mu.Lock()
	m.sessions[sess.ID] = sess
	m.mu.Unlock()
	return sess
}

func (m *Manager) GetSession(id string) (*Session, bool) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	s, ok := m.sessions[id]
	return s, ok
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

// HandleWSWithPrincipal also revokes already-upgraded terminal/desktop sessions.
func (m *Manager) HandleWSWithPrincipal(kind SessionKind, resolve func(context.Context, *jwtpkg.Claims) (bool, error)) gin.HandlerFunc {
	return func(c *gin.Context) {
		// Copy the principal: only this connection's authorization goroutine
		// may adjust its dept field during periodic revalidation.
		claims, _ := middleware.CurrentClaims(c)
		if resolve != nil && claims == nil {
			c.JSON(http.StatusUnauthorized, gin.H{"code": 401, "message": "请先登录"})
			return
		}
		sessionID := c.Query("sessionId")
		sess, ok := m.GetSession(sessionID)
		if !ok || sess.Kind != kind {
			c.JSON(http.StatusNotFound, gin.H{"code": 404, "message": "会话不存在或已过期"})
			return
		}
		ws, err := m.upgrader.Upgrade(c.Writer, c.Request, nil)
		if err != nil {
			return
		}
		defer ws.Close()

		if resolve != nil {
			ctx, cancel := context.WithCancel(c.Request.Context())
			defer cancel()
			principal := *claims
			go func() {
				tick := time.NewTicker(5 * time.Second)
				defer tick.Stop()
				for {
					select {
					case <-ctx.Done():
						return
					case <-tick.C:
						verifyCtx, finish := context.WithTimeout(ctx, 2*time.Second)
						valid, err := resolve(verifyCtx, &principal)
						finish()
						if err != nil || !valid {
							_ = ws.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.ClosePolicyViolation, "session expired"), time.Now().Add(time.Second))
							_ = ws.Close()
							return
						}
					}
				}
			}()
		}

		_ = ws.WriteJSON(gin.H{
			"type":      "ready",
			"sessionId": sess.ID,
			"deviceId":  sess.DeviceID,
			"online":    m.IsDeviceOnline(sess.DeviceID),
		})
		for {
			msgType, payload, err := ws.ReadMessage()
			if err != nil {
				return
			}
			if msgType == websocket.PingMessage {
				_ = ws.WriteMessage(websocket.PongMessage, payload)
			}
		}
	}
}
