package tunnel

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"auroraops/internal/middleware"
	"auroraops/internal/pkg/agentproto"
	jwtpkg "auroraops/internal/pkg/jwt"
	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
)

type browserTerminalMsg struct {
	Type string `json:"type"` // "input" | "resize" | "ping"
	Data string `json:"data,omitempty"`
	Text string `json:"text,omitempty"`
	Cols int    `json:"cols,omitempty"`
	Rows int    `json:"rows,omitempty"`
}

type wsAuthFrame struct {
	Type  string `json:"type"`
	Token string `json:"token"`
}

func extractBearerOrQueryToken(c *gin.Context) string {
	authHeader := strings.TrimSpace(c.GetHeader("Authorization"))
	if strings.HasPrefix(strings.ToLower(authHeader), "bearer ") {
		return strings.TrimSpace(authHeader[7:])
	}
	if authHeader != "" {
		return authHeader
	}
	if tok := strings.TrimSpace(c.Query("authorization")); tok != "" {
		return tok
	}
	return strings.TrimSpace(c.Query("token"))
}

// HandleWSFirstFrameOrHeader upgrades terminal/desktop WebSocket sessions,
// accepting either an Authorization header / legacy query token OR a first-frame
// {"type":"auth","token":"..."} message (keeping JWTs out of browser URLs),
// enforces session owner binding and periodic principal revocation checks,
// and relays live bidirectional frames to/from the device agent channel.
func (m *Manager) HandleWSFirstFrameOrHeader(
	kind SessionKind,
	parseToken func(string) (*jwtpkg.Claims, error),
	resolve func(context.Context, *jwtpkg.Claims) (bool, error),
) gin.HandlerFunc {
	return func(c *gin.Context) {
		sessionID := c.Query("sessionId")
		sess, ok := m.GetSession(sessionID)
		if !ok || sess.Kind != kind {
			c.JSON(http.StatusNotFound, gin.H{"code": 404, "message": "会话不存在或已过期"})
			return
		}

		// Optional pre-upgrade auth (Authorization header or legacy query token for non-browser callers/tests).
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
		ws.SetReadLimit(4 << 20)

		var wsWriteMu sync.Mutex
		writeControlClose := func(reason string) {
			wsWriteMu.Lock()
			defer wsWriteMu.Unlock()
			_ = ws.WriteControl(
				websocket.CloseMessage,
				websocket.FormatCloseMessage(websocket.ClosePolicyViolation, reason),
				time.Now().Add(time.Second),
			)
		}

		// If not authenticated before upgrade, require first-frame JSON auth within 5s.
		if claims == nil && (parseToken != nil || resolve != nil) {
			_ = ws.SetReadDeadline(time.Now().Add(5 * time.Second))
			msgType, payload, err := ws.ReadMessage()
			if err != nil || msgType != websocket.TextMessage {
				writeControlClose("authentication required")
				return
			}
			_ = ws.SetReadDeadline(time.Time{})
			var authMsg wsAuthFrame
			if err := json.Unmarshal(payload, &authMsg); err != nil || authMsg.Type != "auth" || strings.TrimSpace(authMsg.Token) == "" {
				writeControlClose("invalid auth frame")
				return
			}
			if parseToken == nil {
				writeControlClose("auth parser unavailable")
				return
			}
			parsed, err := parseToken(strings.TrimSpace(authMsg.Token))
			if err != nil {
				writeControlClose("invalid token")
				return
			}
			if resolve != nil {
				valid, err := resolve(c.Request.Context(), parsed)
				if err != nil || !valid {
					writeControlClose("session expired")
					return
				}
			}
			if sess.UserID != 0 && parsed.UserID != sess.UserID {
				writeControlClose("session owner mismatch")
				return
			}
			claims = parsed
		}

		m.serveSessionWS(c, ws, &wsWriteMu, sess, kind, claims, resolve)
	}
}

// HandleWSWithPrincipal upgrades terminal/desktop WebSocket sessions, enforces session revocation,
// and relays live bidirectional frames to/from the enrolled device's WebSocket agent channel.
func (m *Manager) HandleWSWithPrincipal(kind SessionKind, resolve func(context.Context, *jwtpkg.Claims) (bool, error)) gin.HandlerFunc {
	return func(c *gin.Context) {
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
		if claims != nil && sess.UserID != 0 && claims.UserID != sess.UserID {
			c.JSON(http.StatusForbidden, gin.H{"code": 403, "message": "无权访问该控制会话"})
			return
		}
		ws, err := m.upgrader.Upgrade(c.Writer, c.Request, nil)
		if err != nil {
			return
		}
		defer ws.Close()
		ws.SetReadLimit(4 << 20)
		var wsWriteMu sync.Mutex
		m.serveSessionWS(c, ws, &wsWriteMu, sess, kind, claims, resolve)
	}
}

func (m *Manager) serveSessionWS(
	c *gin.Context,
	ws *websocket.Conn,
	wsWriteMu *sync.Mutex,
	sess *Session,
	kind SessionKind,
	claims *jwtpkg.Claims,
	resolve func(context.Context, *jwtpkg.Claims) (bool, error),
) {
		writeJSON := func(v interface{}) error {
			wsWriteMu.Lock()
			defer wsWriteMu.Unlock()
			_ = ws.SetWriteDeadline(time.Now().Add(15 * time.Second))
			return ws.WriteJSON(v)
		}
		writeControlClose := func(reason string) {
			wsWriteMu.Lock()
			defer wsWriteMu.Unlock()
			_ = ws.WriteControl(
				websocket.CloseMessage,
				websocket.FormatCloseMessage(websocket.ClosePolicyViolation, reason),
				time.Now().Add(time.Second),
			)
		}

		lifeRemaining := time.Until(sess.CreatedAt.Add(sessionMaxLifetime))
		if lifeRemaining <= 0 {
			writeControlClose("session lifetime exceeded")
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
					writeControlClose("session lifetime exceeded")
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
							writeControlClose("session expired")
							_ = ws.Close()
							cancel()
							return
						}
					}
				}
			}
		}()

		online := m.IsDeviceOnline(sess.DeviceID)
		hasAgent := m.HasAgentChannel(sess.DeviceID)
		_ = writeJSON(gin.H{
			"type":      "ready",
			"sessionId": sess.ID,
			"deviceId":  sess.DeviceID,
			"online":    online,
		})

		if !hasAgent {
			// Keep connection alive for legacy callers / tests until closed.
			for {
				msgType, payload, err := ws.ReadMessage()
				if err != nil {
					return
				}
				if msgType == websocket.PingMessage {
					wsWriteMu.Lock()
					_ = ws.WriteMessage(websocket.PongMessage, payload)
					wsWriteMu.Unlock()
				}
			}
		}

		sinkCh := m.registerStreamSink(sess.ID, sess.DeviceID, kind)
		defer m.unregisterStreamSink(sess.ID)
		preferBinaryDesktop := kind == SessionDesktop && c.Query("binary") == "1"

		if kind == SessionTerminal {
			cols, _ := strconv.Atoi(c.DefaultQuery("cols", "80"))
			rows, _ := strconv.Atoi(c.DefaultQuery("rows", "24"))
			if cols <= 0 {
				cols = 80
			}
			if rows <= 0 {
				rows = 24
			}
			if err := m.SendFrame(sess.DeviceID, agentproto.Frame{
				Type:      agentproto.FrameTermOpen,
				SessionID: sess.ID,
				Cols:      cols,
				Rows:      rows,
			}); err != nil {
				_ = writeJSON(gin.H{"type": "exit", "error": err.Error()})
				return
			}
			defer func() {
				_ = m.SendFrame(sess.DeviceID, agentproto.Frame{
					Type:      agentproto.FrameTermClose,
					SessionID: sess.ID,
				})
			}()
		} else if kind == SessionDesktop {
			fps, _ := strconv.Atoi(c.DefaultQuery("fps", "12"))
			quality, _ := strconv.Atoi(c.DefaultQuery("quality", "70"))
			maxWidth, _ := strconv.Atoi(c.DefaultQuery("maxWidth", "0"))
			maxHeight, _ := strconv.Atoi(c.DefaultQuery("maxHeight", "0"))
			source := strings.TrimSpace(c.Query("source"))
			inputBackend := strings.TrimSpace(c.Query("inputBackend"))
			thumb := c.Query("thumbnail") == "1"
			preventSleep := c.Query("preventSleep") == "1" || strings.EqualFold(c.Query("preventSleep"), "true")
			lockOnDisconnect := c.Query("lockOnDisconnect") == "1" || strings.EqualFold(c.Query("lockOnDisconnect"), "true")
			if fps <= 0 || fps > 60 {
				fps = 12
			}
			if quality < 10 || quality > 95 {
				quality = 70
			}
			if maxWidth < 0 || maxWidth > 7680 {
				maxWidth = 1440
			}
			if maxHeight < 0 || maxHeight > 4320 {
				maxHeight = 0
			}
			openPayload, _ := json.Marshal(map[string]interface{}{
				"fps":              fps,
				"quality":          quality,
				"maxWidth":         maxWidth,
				"maxHeight":        maxHeight,
				"source":           source,
				"inputBackend":     inputBackend,
				"thumbnail":        thumb,
				"preventSleep":     preventSleep,
				"lockOnDisconnect": lockOnDisconnect,
			})
			if err := m.SendFrame(sess.DeviceID, agentproto.Frame{
				Type:      agentproto.FrameDesktopOpen,
				SessionID: sess.ID,
				Payload:   openPayload,
			}); err != nil {
				_ = writeJSON(gin.H{"type": "closed", "error": err.Error()})
				return
			}
			defer func() {
				_ = m.SendFrame(sess.DeviceID, agentproto.Frame{
					Type:      agentproto.FrameDesktopClose,
					SessionID: sess.ID,
				})
			}()
		}

		// Forward device -> browser frames.
		go func() {
			defer cancel()
			for {
				select {
				case <-ctx.Done():
					return
				case frame := <-sinkCh:
					switch frame.Type {
					case agentproto.FrameTermOutput:
						if err := writeJSON(gin.H{"type": "output", "data": frame.Data}); err != nil {
							return
						}
					case agentproto.FrameTermExit:
						_ = writeJSON(gin.H{"type": "exit", "error": frame.Error})
						return
					case agentproto.FrameDesktopFrame:
						if preferBinaryDesktop {
							jpegBytes, decErr := base64.StdEncoding.DecodeString(frame.Data)
							if decErr == nil {
								metaBytes := frame.Payload
								if len(metaBytes) == 0 {
									metaBytes = []byte("{}")
								}
								pkt := make([]byte, 4+len(metaBytes)+len(jpegBytes))
								binary.BigEndian.PutUint32(pkt[:4], uint32(len(metaBytes)))
								copy(pkt[4:4+len(metaBytes)], metaBytes)
								copy(pkt[4+len(metaBytes):], jpegBytes)
								wsWriteMu.Lock()
								_ = ws.SetWriteDeadline(time.Now().Add(15 * time.Second))
								err := ws.WriteMessage(websocket.BinaryMessage, pkt)
								wsWriteMu.Unlock()
								if err != nil {
									return
								}
								continue
							}
						}
						if err := writeJSON(gin.H{
							"type": "frame",
							"meta": frame.Payload,
							"data": frame.Data,
						}); err != nil {
							return
						}
					case agentproto.FrameDesktopClipboard:
						if err := writeJSON(gin.H{
							"type":    "clipboard",
							"payload": frame.Payload,
						}); err != nil {
							return
						}
					case agentproto.FrameDesktopAudio:
						if err := writeJSON(gin.H{
							"type": "audio",
							"meta": frame.Payload,
							"data": frame.Data,
						}); err != nil {
							return
						}
					case agentproto.FrameDesktopCursor:
						if err := writeJSON(gin.H{
							"type": "cursor",
							"meta": frame.Payload,
							"data": frame.Data,
						}); err != nil {
							return
						}
					case agentproto.FrameDesktopClosed:
						_ = writeJSON(gin.H{"type": "closed", "error": frame.Error})
						return
					}
				}
			}
		}()

		// Forward browser -> device frames.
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

			if kind == SessionTerminal {
				if msgType == websocket.BinaryMessage {
					_ = m.SendFrame(sess.DeviceID, agentproto.Frame{
						Type:      agentproto.FrameTermInput,
						SessionID: sess.ID,
						Data:      base64.StdEncoding.EncodeToString(payload),
					})
					continue
				}
				var msg browserTerminalMsg
				if json.Unmarshal(payload, &msg) == nil && msg.Type != "" {
					switch msg.Type {
					case "input":
						dataB64 := msg.Data
						if dataB64 == "" && msg.Text != "" {
							dataB64 = base64.StdEncoding.EncodeToString([]byte(msg.Text))
						}
						if dataB64 != "" {
							_ = m.SendFrame(sess.DeviceID, agentproto.Frame{
								Type:      agentproto.FrameTermInput,
								SessionID: sess.ID,
								Data:      dataB64,
							})
						}
					case "resize":
						if msg.Cols > 0 && msg.Rows > 0 {
							_ = m.SendFrame(sess.DeviceID, agentproto.Frame{
								Type:      agentproto.FrameTermResize,
								SessionID: sess.ID,
								Cols:      msg.Cols,
								Rows:      msg.Rows,
							})
						}
					case "ping":
						_ = writeJSON(gin.H{"type": "pong"})
					}
				}
			} else if kind == SessionDesktop {
				var header struct {
					Type string `json:"type"`
				}
				_ = json.Unmarshal(payload, &header)
				frameType := agentproto.FrameDesktopInput
				switch header.Type {
				case "config":
					frameType = agentproto.FrameDesktopConfig
				case "clipboard":
					frameType = agentproto.FrameDesktopClipboard
				case "audio_ctrl":
					frameType = agentproto.FrameDesktopAudioCtrl
				case "ping":
					_ = writeJSON(gin.H{"type": "pong"})
					continue
				}
				_ = m.SendFrame(sess.DeviceID, agentproto.Frame{
					Type:      frameType,
					SessionID: sess.ID,
					Payload:   json.RawMessage(payload),
				})
			}
		}
}
