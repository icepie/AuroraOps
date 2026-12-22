package chat

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"auroraops/internal/module/system"
	jwtpkg "auroraops/internal/pkg/jwt"
	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
)

const (
	chatWSPingPeriod = 25 * time.Second
	chatWSReadWait   = 90 * time.Second
	chatWSWriteWait  = 15 * time.Second
)

var chatWSUpgrader = websocket.Upgrader{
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
}

// WSHandler upgrades admin chat WebSocket connections with first-frame JWT authentication,
// department-scoped event delivery, 25s ping keepalive, and periodic principal checks.
func (h *Handler) WSHandler(
	parseToken func(string) (*jwtpkg.Claims, error),
	checkPrincipal func(context.Context, *jwtpkg.Claims) (bool, error),
	enforceView func(roleKey string) (bool, error),
) gin.HandlerFunc {
	return func(c *gin.Context) {
		ws, err := chatWSUpgrader.Upgrade(c.Writer, c.Request, nil)
		if err != nil {
			return
		}
		defer ws.Close()
		ws.SetReadLimit(64 << 10)

		var writeMu sync.Mutex
		writeClose := func(reason string) {
			writeMu.Lock()
			defer writeMu.Unlock()
			_ = ws.WriteControl(
				websocket.CloseMessage,
				websocket.FormatCloseMessage(websocket.ClosePolicyViolation, reason),
				time.Now().Add(time.Second),
			)
		}

		// First frame must carry JWT token.
		_ = ws.SetReadDeadline(time.Now().Add(10 * time.Second))
		_, rawAuth, err := ws.ReadMessage()
		if err != nil {
			return
		}
		var authMsg struct {
			Token string `json:"token"`
		}
		if err := json.Unmarshal(rawAuth, &authMsg); err != nil || strings.TrimSpace(authMsg.Token) == "" {
			writeClose("auth required")
			return
		}
		claims, err := parseToken(strings.TrimSpace(authMsg.Token))
		if err != nil || claims == nil {
			writeClose("invalid token")
			return
		}
		if checkPrincipal != nil {
			ok, err := checkPrincipal(c.Request.Context(), claims)
			if err != nil || !ok {
				writeClose("session revoked")
				return
			}
		}
		if enforceView != nil {
			allowed, err := enforceView(claims.RoleKey)
			if err != nil || !allowed {
				writeClose("forbidden")
				return
			}
		}

		isSuper := h.superRoleKey != "" && claims.RoleKey == h.superRoleKey
		var depts []int64
		if !isSuper && claims.DeptID > 0 {
			ids, err := system.DeviceDepartmentIDs(c.Request.Context(), h.svc.db, claims.DeptID)
			if err == nil {
				depts = ids
			}
		} else if !isSuper && claims.DeptID <= 0 {
			isSuper = true // Account without department restriction
		}

		evCh, unsub := h.svc.Subscribe(isSuper, depts)
		defer unsub()

		ws.SetPongHandler(func(string) error {
			return ws.SetReadDeadline(time.Now().Add(chatWSReadWait))
		})
		_ = ws.SetReadDeadline(time.Now().Add(chatWSReadWait))

		writeMu.Lock()
		_ = ws.SetWriteDeadline(time.Now().Add(chatWSWriteWait))
		initErr := ws.WriteJSON(gin.H{"type": "ready"})
		writeMu.Unlock()
		if initErr != nil {
			return
		}

		done := make(chan struct{})
		go func() {
			defer close(done)
			for {
				_ = ws.SetReadDeadline(time.Now().Add(chatWSReadWait))
				if _, _, err := ws.ReadMessage(); err != nil {
					return
				}
			}
		}()

		recheck := time.NewTicker(10 * time.Second)
		defer recheck.Stop()
		pingTick := time.NewTicker(chatWSPingPeriod)
		defer pingTick.Stop()
		principal := *claims

		for {
			select {
			case <-done:
				return
			case <-c.Request.Context().Done():
				return
			case <-pingTick.C:
				writeMu.Lock()
				err := ws.WriteControl(websocket.PingMessage, []byte("chat"), time.Now().Add(chatWSWriteWait))
				writeMu.Unlock()
				if err != nil {
					return
				}
			case <-recheck.C:
				if checkPrincipal != nil {
					ctx, cancel := context.WithTimeout(c.Request.Context(), 2*time.Second)
					ok, err := checkPrincipal(ctx, &principal)
					cancel()
					if err != nil || !ok {
						writeClose("session expired")
						return
					}
				}
			case ev, ok := <-evCh:
				if !ok {
					return
				}
				writeMu.Lock()
				_ = ws.SetWriteDeadline(time.Now().Add(chatWSWriteWait))
				err := ws.WriteJSON(ev)
				writeMu.Unlock()
				if err != nil {
					return
				}
			}
		}
	}
}
