package tunnel

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"auroraops/internal/middleware"
	jwtpkg "auroraops/internal/pkg/jwt"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
)

func (m *Manager) TelemetrySnapshotHandler(c *gin.Context) {
	id, err := strconv.ParseUint(strings.TrimSpace(c.Query("id")), 10, 64)
	if err != nil || id == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的设备ID")
		return
	}
	if !m.allowDeviceAccess(c, id) {
		return
	}
	snap := m.telemetry.Snapshot(id, m.IsDeviceOnline(id))
	response.OK(c, snap)
}

func (m *Manager) TelemetrySummaryHandler(c *gin.Context) {
	var ids []uint64
	if raw := strings.TrimSpace(c.Query("ids")); raw != "" {
		for _, part := range strings.Split(raw, ",") {
			if n, err := strconv.ParseUint(strings.TrimSpace(part), 10, 64); err == nil && n > 0 {
				ids = append(ids, n)
			}
		}
	}
	m.mu.RLock()
	filterFn := m.deviceSummaryFilter
	m.mu.RUnlock()
	if filterFn != nil {
		ids = filterFn(c, ids)
	}
	summaries := m.telemetry.Summaries(ids)
	// Stringify keys for clean JSON map lookup in JS/TS.
	out := make(map[string]interface{}, len(summaries))
	for id, sum := range summaries {
		out[strconv.FormatUint(id, 10)] = sum
	}
	response.OK(c, gin.H{"metrics": out})
}

func (m *Manager) TelemetryInspectHandler(action string) gin.HandlerFunc {
	return func(c *gin.Context) {
		id, err := strconv.ParseUint(strings.TrimSpace(c.Query("id")), 10, 64)
		if err != nil || id == 0 {
			response.Fail(c, response.CodeBadRequest, "无效的设备ID")
			return
		}
		if !m.allowDeviceAccess(c, id) {
			return
		}
		var pid int32
		if rawPID := strings.TrimSpace(c.Query("pid")); rawPID != "" {
			if n, err := strconv.ParseInt(rawPID, 10, 32); err == nil && n > 0 {
				pid = int32(n)
			}
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 12*time.Second)
		defer cancel()
		res, err := m.InspectTelemetry(ctx, id, action, pid)
		if err != nil {
			if errors.Is(err, ErrDeviceOffline) {
				response.Fail(c, response.CodeBadRequest, "设备当前未在线")
				return
			}
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
		response.OK(c, res)
	}
}

// TelemetryWSHandler authenticates in the first WebSocket frame (never URL token) and streams live telemetry events.
func (m *Manager) TelemetryWSHandler(
	parseToken func(string) (*jwtpkg.Claims, error),
	checkPrincipal func(context.Context, *jwtpkg.Claims) (bool, error),
	enforceView func(roleKey string) (bool, error),
) gin.HandlerFunc {
	return func(c *gin.Context) {
		id, err := strconv.ParseUint(strings.TrimSpace(c.Query("id")), 10, 64)
		if err != nil || id == 0 {
			c.JSON(http.StatusBadRequest, gin.H{"code": 400, "message": "无效的设备ID"})
			return
		}
		ws, err := m.upgrader.Upgrade(c.Writer, c.Request, nil)
		if err != nil {
			return
		}
		defer ws.Close()
		ws.SetReadLimit(64 << 10)

		// First frame must carry JWT authentication token.
		_ = ws.SetReadDeadline(time.Now().Add(10 * time.Second))
		_, rawAuth, err := ws.ReadMessage()
		if err != nil {
			return
		}
		var authMsg struct {
			Token string `json:"token"`
		}
		if err := json.Unmarshal(rawAuth, &authMsg); err != nil || strings.TrimSpace(authMsg.Token) == "" {
			_ = ws.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.ClosePolicyViolation, "auth required"), time.Now().Add(time.Second))
			return
		}
		claims, err := parseToken(strings.TrimSpace(authMsg.Token))
		if err != nil || claims == nil {
			_ = ws.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.ClosePolicyViolation, "invalid token"), time.Now().Add(time.Second))
			return
		}
		if checkPrincipal != nil {
			ok, err := checkPrincipal(c.Request.Context(), claims)
			if err != nil || !ok {
				_ = ws.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.ClosePolicyViolation, "session revoked"), time.Now().Add(time.Second))
				return
			}
		}
		if enforceView != nil {
			allowed, err := enforceView(claims.RoleKey)
			if err != nil || !allowed {
				_ = ws.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.ClosePolicyViolation, "forbidden"), time.Now().Add(time.Second))
				return
			}
		}
		middleware.SetClaims(c, claims)
		m.mu.RLock()
		accessFn := m.deviceAccess
		m.mu.RUnlock()
		if accessFn != nil && !accessFn(c, id) {
			_ = ws.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.ClosePolicyViolation, "forbidden"), time.Now().Add(time.Second))
			return
		}
		_ = ws.SetReadDeadline(time.Time{})

		evCh, unsub := m.telemetry.Subscribe(id)
		defer unsub()

		// Send immediate initial snapshot over WS.
		snap := m.telemetry.Snapshot(id, m.IsDeviceOnline(id))
		_ = ws.SetWriteDeadline(time.Now().Add(10 * time.Second))
		if err := ws.WriteJSON(gin.H{"type": "snapshot", "snapshot": snap}); err != nil {
			return
		}

		// Drain client read loop to detect close / pings.
		done := make(chan struct{})
		go func() {
			defer close(done)
			for {
				if _, _, err := ws.ReadMessage(); err != nil {
					return
				}
			}
		}()

		recheck := time.NewTicker(10 * time.Second)
		defer recheck.Stop()
		principal := *claims

		for {
			select {
			case <-done:
				return
			case <-c.Request.Context().Done():
				return
			case <-recheck.C:
				if checkPrincipal != nil {
					ctx, cancel := context.WithTimeout(c.Request.Context(), 2*time.Second)
					ok, err := checkPrincipal(ctx, &principal)
					cancel()
					if err != nil || !ok {
						_ = ws.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.ClosePolicyViolation, "session expired"), time.Now().Add(time.Second))
						return
					}
				}
			case ev := <-evCh:
				_ = ws.SetWriteDeadline(time.Now().Add(10 * time.Second))
				if err := ws.WriteJSON(ev); err != nil {
					return
				}
			}
		}
	}
}
