package tunnel

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"auroraops/internal/middleware"
	jwtpkg "auroraops/internal/pkg/jwt"
	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
)

// Binary multiplexed Weylus GPU desktop tunnel frame types.
// Header layout: [1-byte type][8-byte big-endian streamID][payload].
const (
	gpuFrameOpen   byte = 1
	gpuFrameText   byte = 2
	gpuFrameBinary byte = 3
	gpuFrameClose  byte = 4

	gpuTunnelWriteWait        = 15 * time.Second
	gpuTunnelReadWait         = 90 * time.Second
	gpuTunnelPingPeriod       = 25 * time.Second
	gpuTunnelSendQueue        = 256
	gpuTunnelStreamQueueBytes = 8 << 20 // 8 MiB per browser stream
)

type gpuStreamMsg struct {
	msgType int // websocket.TextMessage or websocket.BinaryMessage
	data    []byte
}

type gpuDesktopStream struct {
	id       uint64
	mu       sync.Mutex
	msgs     chan gpuStreamMsg
	buffered int
	closed   chan struct{}
	once     sync.Once
}

func (s *gpuDesktopStream) release(n int) {
	s.mu.Lock()
	s.buffered -= n
	if s.buffered < 0 {
		s.buffered = 0
	}
	s.mu.Unlock()
}

type gpuDesktopTunnel struct {
	deviceID uint64
	ws       *websocket.Conn
	send     chan []byte
	mu       sync.Mutex
	streams  map[uint64]*gpuDesktopStream
	nextID   uint64
	closed   chan struct{}
	once     sync.Once
}

func newGPUDesktopTunnel(deviceID uint64, ws *websocket.Conn) *gpuDesktopTunnel {
	return &gpuDesktopTunnel{
		deviceID: deviceID,
		ws:       ws,
		send:     make(chan []byte, gpuTunnelSendQueue),
		streams:  make(map[uint64]*gpuDesktopStream),
		closed:   make(chan struct{}),
	}
}

func encodeGPUFrame(frameType byte, streamID uint64, payload []byte) []byte {
	buf := make([]byte, 9+len(payload))
	buf[0] = frameType
	binary.BigEndian.PutUint64(buf[1:9], streamID)
	copy(buf[9:], payload)
	return buf
}

func (t *gpuDesktopTunnel) sendFrame(frameType byte, streamID uint64, payload []byte) bool {
	pkt := encodeGPUFrame(frameType, streamID, payload)
	select {
	case <-t.closed:
		return false
	case t.send <- pkt:
		return true
	default:
		return false
	}
}

func (t *gpuDesktopTunnel) sendFrameWait(frameType byte, streamID uint64, payload []byte, wait time.Duration) bool {
	pkt := encodeGPUFrame(frameType, streamID, payload)
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case <-t.closed:
		return false
	case t.send <- pkt:
		return true
	case <-timer.C:
		return false
	}
}

func (t *gpuDesktopTunnel) openStream() (*gpuDesktopStream, error) {
	t.mu.Lock()
	select {
	case <-t.closed:
		t.mu.Unlock()
		return nil, errors.New("gpu desktop tunnel closed")
	default:
	}
	t.nextID++
	st := &gpuDesktopStream{
		id:     t.nextID,
		msgs:   make(chan gpuStreamMsg, 128),
		closed: make(chan struct{}),
	}
	t.streams[st.id] = st
	t.mu.Unlock()

	if !t.sendFrameWait(gpuFrameOpen, st.id, nil, 5*time.Second) {
		t.closeStream(st.id)
		return nil, errors.New("gpu desktop tunnel open failed")
	}
	return st, nil
}

func (t *gpuDesktopTunnel) dispatch(streamID uint64, msgType int, payload []byte) {
	t.mu.Lock()
	st := t.streams[streamID]
	t.mu.Unlock()
	if st == nil {
		return
	}
	st.mu.Lock()
	select {
	case <-st.closed:
		st.mu.Unlock()
		return
	default:
	}
	if st.buffered+len(payload) > gpuTunnelStreamQueueBytes {
		st.mu.Unlock()
		t.sendClose(streamID)
		return
	}
	cp := append([]byte(nil), payload...)
	st.buffered += len(cp)
	select {
	case st.msgs <- gpuStreamMsg{msgType: msgType, data: cp}:
		st.mu.Unlock()
	case <-st.closed:
		st.buffered -= len(cp)
		st.mu.Unlock()
	case <-t.closed:
		st.buffered -= len(cp)
		st.mu.Unlock()
	default:
		// Drop oldest binary video frames on backpressure while preserving text control frames.
		if msgType == websocket.BinaryMessage {
			var keptText []gpuStreamMsg
			dropped := false
			for {
				select {
				case old := <-st.msgs:
					st.buffered -= len(old.data)
					if old.msgType == websocket.TextMessage {
						keptText = append(keptText, old)
					} else {
						dropped = true
					}
				default:
					goto drained
				}
				if dropped {
					break
				}
			}
		drained:
			for _, tm := range keptText {
				select {
				case st.msgs <- tm:
					st.buffered += len(tm.data)
				default:
				}
			}
			select {
			case st.msgs <- gpuStreamMsg{msgType: msgType, data: cp}:
				st.mu.Unlock()
				return
			default:
			}
		}
		st.buffered -= len(cp)
		st.mu.Unlock()
		if msgType != websocket.BinaryMessage {
			t.sendClose(streamID)
		}
	}
}

func (t *gpuDesktopTunnel) sendClose(streamID uint64) {
	if !t.sendFrame(gpuFrameClose, streamID, nil) {
		go t.sendFrameWait(gpuFrameClose, streamID, nil, 2*time.Second)
	}
	t.closeStream(streamID)
}

func (t *gpuDesktopTunnel) closeStream(streamID uint64) {
	t.mu.Lock()
	st := t.streams[streamID]
	if st != nil {
		delete(t.streams, streamID)
	}
	t.mu.Unlock()
	if st != nil {
		st.once.Do(func() {
			close(st.closed)
			st.mu.Lock()
			close(st.msgs)
			st.mu.Unlock()
		})
	}
}

func (t *gpuDesktopTunnel) close() {
	t.once.Do(func() {
		close(t.closed)
		t.mu.Lock()
		streams := make([]*gpuDesktopStream, 0, len(t.streams))
		for id, st := range t.streams {
			streams = append(streams, st)
			delete(t.streams, id)
		}
		t.mu.Unlock()
		for _, st := range streams {
			st.once.Do(func() {
				close(st.closed)
				st.mu.Lock()
				close(st.msgs)
				st.mu.Unlock()
			})
		}
		_ = t.ws.Close()
	})
}

func (t *gpuDesktopTunnel) writeLoop() {
	ticker := time.NewTicker(gpuTunnelPingPeriod)
	defer ticker.Stop()
	for {
		select {
		case pkt := <-t.send:
			_ = t.ws.SetWriteDeadline(time.Now().Add(gpuTunnelWriteWait))
			if err := t.ws.WriteMessage(websocket.BinaryMessage, pkt); err != nil {
				t.close()
				return
			}
		case <-ticker.C:
			_ = t.ws.SetWriteDeadline(time.Now().Add(gpuTunnelWriteWait))
			if err := t.ws.WriteControl(websocket.PingMessage, []byte("gpu"), time.Now().Add(gpuTunnelWriteWait)); err != nil {
				t.close()
				return
			}
		case <-t.closed:
			return
		}
	}
}

func (m *Manager) registerGPUDesktopTunnel(t *gpuDesktopTunnel) {
	m.mu.Lock()
	if m.gpuTunnels == nil {
		m.gpuTunnels = make(map[uint64]*gpuDesktopTunnel)
	}
	old := m.gpuTunnels[t.deviceID]
	m.gpuTunnels[t.deviceID] = t
	m.mu.Unlock()
	if old != nil && old != t {
		old.close()
	}
}

func (m *Manager) unregisterGPUDesktopTunnel(t *gpuDesktopTunnel) {
	m.mu.Lock()
	if m.gpuTunnels != nil && m.gpuTunnels[t.deviceID] == t {
		delete(m.gpuTunnels, t.deviceID)
	}
	m.mu.Unlock()
}

func (m *Manager) getGPUDesktopTunnel(deviceID uint64) *gpuDesktopTunnel {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.gpuTunnels == nil {
		return nil
	}
	return m.gpuTunnels[deviceID]
}

// HasGPUDesktopTunnel reports whether a device has an active embedded Weylus
// GPU desktop tunnel registered.
func (m *Manager) HasGPUDesktopTunnel(deviceID uint64) bool {
	return m.getGPUDesktopTunnel(deviceID) != nil
}

// HandleGPUDesktopTunnelWS accepts persistent authenticated binary WebSocket
// tunnels from Rust clients running the embedded Weylus (rdev-desktop) service.
func (m *Manager) HandleGPUDesktopTunnelWS(authFn DeviceAuthenticator) gin.HandlerFunc {
	return func(c *gin.Context) {
		if authFn == nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"code": 503, "message": "device auth unavailable"})
			return
		}
		deviceUUID := strings.TrimSpace(c.GetHeader("X-Device-UUID"))
		authHeader := strings.TrimSpace(c.GetHeader("Authorization"))
		cred := ""
		if strings.HasPrefix(strings.ToLower(authHeader), "bearer ") {
			cred = strings.TrimSpace(authHeader[7:])
		}
		if deviceUUID == "" || cred == "" {
			c.JSON(http.StatusUnauthorized, gin.H{"code": 401, "message": "missing device credentials"})
			return
		}
		deviceID, err := authFn(c.Request.Context(), deviceUUID, cred)
		if err != nil || deviceID == 0 {
			c.JSON(http.StatusUnauthorized, gin.H{"code": 401, "message": "invalid device credentials"})
			return
		}

		ws, err := m.upgrader.Upgrade(c.Writer, c.Request, nil)
		if err != nil {
			return
		}
		ws.SetReadLimit(16 << 20)
		ws.SetPongHandler(func(string) error {
			return ws.SetReadDeadline(time.Now().Add(gpuTunnelReadWait))
		})
		_ = ws.SetReadDeadline(time.Now().Add(gpuTunnelReadWait))

		tun := newGPUDesktopTunnel(deviceID, ws)
		m.registerGPUDesktopTunnel(tun)
		slog.Info("gpu desktop tunnel connected", "deviceId", deviceID, "uuid", deviceUUID)
		go tun.writeLoop()
		defer func() {
			m.unregisterGPUDesktopTunnel(tun)
			tun.close()
			slog.Info("gpu desktop tunnel disconnected", "deviceId", deviceID)
		}()

		for {
			_ = ws.SetReadDeadline(time.Now().Add(gpuTunnelReadWait))
			msgType, payload, err := ws.ReadMessage()
			if err != nil {
				return
			}
			if msgType != websocket.BinaryMessage || len(payload) < 9 {
				continue
			}
			frameType := payload[0]
			streamID := binary.BigEndian.Uint64(payload[1:9])
			body := payload[9:]
			switch frameType {
			case gpuFrameText:
				tun.dispatch(streamID, websocket.TextMessage, body)
			case gpuFrameBinary:
				tun.dispatch(streamID, websocket.BinaryMessage, body)
			case gpuFrameClose:
				tun.closeStream(streamID)
			}
		}
	}
}

// HandleGPUDesktopWS upgrades browser WebSocket connections for Weylus GPU
// remote desktop sessions, enforcing first-frame JWT authentication, session
// owner binding, and periodic principal checks before proxying Weylus text and
// binary fMP4 frames transparently to the device's embedded rdev-desktop service.
func (m *Manager) HandleGPUDesktopWS(
	parseToken func(string) (*jwtpkg.Claims, error),
	resolve func(context.Context, *jwtpkg.Claims) (bool, error),
) gin.HandlerFunc {
	return func(c *gin.Context) {
		sessionID := c.Query("sessionId")
		sess, ok := m.GetSession(sessionID)
		if !ok || sess.Kind != SessionDesktop {
			c.JSON(http.StatusNotFound, gin.H{"code": 404, "message": "会话不存在或已过期"})
			return
		}

		var claims *jwtpkg.Claims
		if existing, has := middleware.CurrentClaims(c); has && existing != nil {
			claims = existing
		} else if parseToken != nil {
			if rawTok := extractBearerOrQueryToken(c); rawTok != "" {
				parsed, err := parseToken(rawTok)
				if err != nil {
					c.JSON(http.StatusUnauthorized, gin.H{"code": 401, "message": "登录状态已失效，请重新登录"})
					return
				}
				if resolve != nil {
					valid, err := resolve(c.Request.Context(), parsed)
					if err != nil || !valid {
						c.JSON(http.StatusUnauthorized, gin.H{"code": 401, "message": "登录状态已失效，请重新登录"})
						return
					}
				}
				if sess.UserID != 0 && parsed.UserID != sess.UserID {
					c.JSON(http.StatusForbidden, gin.H{"code": 403, "message": "无权访问该控制会话"})
					return
				}
				claims = parsed
			}
		}

		ws, err := m.upgrader.Upgrade(c.Writer, c.Request, nil)
		if err != nil {
			return
		}
		defer ws.Close()
		ws.SetReadLimit(16 << 20)

		var wsWriteMu sync.Mutex
		writeControlClose := func(code int, reason string) {
			wsWriteMu.Lock()
			defer wsWriteMu.Unlock()
			_ = ws.WriteControl(
				websocket.CloseMessage,
				websocket.FormatCloseMessage(code, reason),
				time.Now().Add(time.Second),
			)
		}

		// Authenticate via first-frame JSON when no pre-upgrade token was supplied.
		if claims == nil && (parseToken != nil || resolve != nil) {
			_ = ws.SetReadDeadline(time.Now().Add(5 * time.Second))
			msgType, payload, err := ws.ReadMessage()
			if err != nil || msgType != websocket.TextMessage {
				writeControlClose(websocket.ClosePolicyViolation, "authentication required")
				return
			}
			_ = ws.SetReadDeadline(time.Time{})
			var authMsg wsAuthFrame
			if err := json.Unmarshal(payload, &authMsg); err != nil || authMsg.Type != "auth" || strings.TrimSpace(authMsg.Token) == "" {
				writeControlClose(websocket.ClosePolicyViolation, "invalid auth frame")
				return
			}
			if parseToken == nil {
				writeControlClose(websocket.ClosePolicyViolation, "auth parser unavailable")
				return
			}
			parsed, err := parseToken(strings.TrimSpace(authMsg.Token))
			if err != nil {
				writeControlClose(websocket.ClosePolicyViolation, "invalid token")
				return
			}
			if resolve != nil {
				valid, err := resolve(c.Request.Context(), parsed)
				if err != nil || !valid {
					writeControlClose(websocket.ClosePolicyViolation, "session expired")
					return
				}
			}
			if sess.UserID != 0 && parsed.UserID != sess.UserID {
				writeControlClose(websocket.ClosePolicyViolation, "session owner mismatch")
				return
			}
			claims = parsed
		}

		tun := m.getGPUDesktopTunnel(sess.DeviceID)
		if tun == nil {
			writeControlClose(websocket.CloseTryAgainLater, "gpu desktop tunnel offline")
			return
		}
		stream, err := tun.openStream()
		if err != nil {
			writeControlClose(websocket.CloseTryAgainLater, err.Error())
			return
		}
		defer tun.sendClose(stream.id)

		lifeRemaining := time.Until(sess.CreatedAt.Add(sessionMaxLifetime))
		if lifeRemaining <= 0 {
			writeControlClose(websocket.ClosePolicyViolation, "session lifetime exceeded")
			return
		}

		ws.SetPongHandler(func(string) error {
			return ws.SetReadDeadline(time.Now().Add(gpuTunnelReadWait))
		})
		_ = ws.SetReadDeadline(time.Now().Add(gpuTunnelReadWait))

		ctx, cancel := context.WithCancel(c.Request.Context())
		defer cancel()

		go func() {
			recheck := time.NewTicker(5 * time.Second)
			defer recheck.Stop()
			pingTick := time.NewTicker(gpuTunnelPingPeriod)
			defer pingTick.Stop()
			lifeTimer := time.NewTimer(lifeRemaining)
			defer lifeTimer.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-lifeTimer.C:
					writeControlClose(websocket.ClosePolicyViolation, "session lifetime exceeded")
					_ = ws.Close()
					cancel()
					return
				case <-pingTick.C:
					wsWriteMu.Lock()
					err := ws.WriteControl(websocket.PingMessage, []byte("keepalive"), time.Now().Add(gpuTunnelWriteWait))
					wsWriteMu.Unlock()
					if err != nil {
						_ = ws.Close()
						cancel()
						return
					}
				case <-recheck.C:
					if resolve != nil && claims != nil {
						principal := *claims
						verifyCtx, finish := context.WithTimeout(ctx, 2*time.Second)
						valid, err := resolve(verifyCtx, &principal)
						finish()
						if err != nil || !valid {
							writeControlClose(websocket.ClosePolicyViolation, "session expired")
							_ = ws.Close()
							cancel()
							return
						}
					}
				}
			}
		}()

		// Forward device Weylus frames -> browser WebSocket.
		go func() {
			defer cancel()
			for {
				select {
				case <-ctx.Done():
					return
				case msg, ok := <-stream.msgs:
					if !ok {
						writeControlClose(websocket.CloseNormalClosure, "desktop closed")
						_ = ws.Close()
						return
					}
					stream.release(len(msg.data))
					wsWriteMu.Lock()
					_ = ws.SetWriteDeadline(time.Now().Add(15 * time.Second))
					err := ws.WriteMessage(msg.msgType, msg.data)
					wsWriteMu.Unlock()
					if err != nil {
						return
					}
				}
			}
		}()

		// Forward browser Weylus messages -> device tunnel.
		for {
			_ = ws.SetReadDeadline(time.Now().Add(gpuTunnelReadWait))
			msgType, payload, err := ws.ReadMessage()
			if err != nil {
				return
			}
			if msgType == websocket.PingMessage {
				wsWriteMu.Lock()
				_ = ws.WriteMessage(websocket.PongMessage, payload)
				wsWriteMu.Unlock()
				continue
			}
			ft := gpuFrameText
			if msgType == websocket.BinaryMessage {
				ft = gpuFrameBinary
			}
			if !tun.sendFrameWait(ft, stream.id, payload, 10*time.Second) {
				return
			}
		}
	}
}
