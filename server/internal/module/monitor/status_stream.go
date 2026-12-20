package monitor

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"

	jwtpkg "auroraops/internal/pkg/jwt"
	"auroraops/internal/pkg/statuswire"
	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
)

// DeviceStatusSocket exposes one read-only visible-row subscription. Clients
// reconnect when visible rows change; there is no privileged input channel.
func DeviceStatusSocket(
	parse func(string) (*jwtpkg.Claims, error),
	principal func(context.Context, *jwtpkg.Claims) (bool, error),
	authorize func(string) (bool, error),
	snapshot func(context.Context, *jwtpkg.Claims, []uint64) ([]statuswire.Row, error),
) gin.HandlerFunc {
	slots := make(chan struct{}, 32)
	upgrader := websocket.Upgrader{HandshakeTimeout: authLimit, ReadBufferSize: 1024, WriteBufferSize: 2048, CheckOrigin: sameMonitorOrigin, Subprotocols: []string{statuswire.BinaryProtocol}}
	return func(c *gin.Context) {
		offers := c.Request.Header.Values("Sec-WebSocket-Protocol")
		if c.Request.URL.RawQuery != "" || len(offers) > 1 || (len(offers) == 1 && offers[0] != statuswire.BinaryProtocol) {
			c.AbortWithStatus(http.StatusBadRequest)
			return
		}
		if !sameMonitorOrigin(c.Request) {
			c.AbortWithStatus(http.StatusForbidden)
			return
		}
		if parse == nil || principal == nil || authorize == nil || snapshot == nil {
			c.AbortWithStatus(http.StatusServiceUnavailable)
			return
		}
		select {
		case slots <- struct{}{}:
			defer func() { <-slots }()
		default:
			c.AbortWithStatus(http.StatusServiceUnavailable)
			return
		}
		ws, err := upgrader.Upgrade(c.Writer, c.Request, nil)
		if err != nil {
			return
		}
		defer ws.Close()
		ws.SetReadLimit(maxAuthFrame)
		if ws.SetReadDeadline(time.Now().Add(authLimit)) != nil {
			return
		}
		kind, body, err := ws.ReadMessage()
		if err != nil {
			return
		}
		token, ids, ok := statusSubscription(kind, body)
		if !ok {
			socketClose(ws, websocket.ClosePolicyViolation)
			return
		}
		claims, err := parse(token)
		if err != nil || claims == nil {
			socketClose(ws, websocket.ClosePolicyViolation)
			return
		}
		ctx := c.Request.Context()
		revalidate := func() bool {
			if claims.ExpiresAt == nil || !claims.ExpiresAt.Time.After(time.Now()) {
				return false
			}
			check, cancel := context.WithTimeout(ctx, checkLimit)
			defer cancel()
			active, err := principal(check, claims)
			if err != nil || !active || check.Err() != nil {
				return false
			}
			allowed, err := authorize(claims.RoleKey)
			return err == nil && allowed && check.Err() == nil
		}
		ws.SetPongHandler(func(string) error { return ws.SetReadDeadline(time.Now().Add(pongLimit)) })
		if ws.SetReadDeadline(time.Now().Add(pongLimit)) != nil {
			return
		}
		reads := make(chan error, 1)
		go func() { _, _, err := ws.NextReader(); reads <- err }()
		poll := time.NewTicker(2 * time.Second)
		defer poll.Stop()
		ping := time.NewTicker(pingEvery)
		defer ping.Stop()
		for send := true; ; {
			if send {
				if !revalidate() {
					socketClose(ws, websocket.ClosePolicyViolation)
					return
				}
				dept := claims.DeptID
				query, cancel := context.WithTimeout(ctx, checkLimit)
				data, err := snapshot(query, claims, ids)
				timedOut := query.Err() != nil
				cancel()
				if err != nil || timedOut {
					socketClose(ws, websocket.CloseInternalServerErr)
					return
				}
				// Never send a just-queried snapshot if its scope changed mid-query.
				if !revalidate() || claims.DeptID != dept {
					socketClose(ws, websocket.ClosePolicyViolation)
					return
				}
				messageType := websocket.TextMessage
				var frame []byte
				if ws.Subprotocol() == statuswire.BinaryProtocol {
					messageType = websocket.BinaryMessage
					frame, err = statuswire.EncodeBinaryV1(data)
				} else {
					frame, err = json.Marshal(gin.H{"type": "snapshot", "data": data})
				}
				if err != nil || len(frame) > 16<<10 {
					socketClose(ws, websocket.CloseInternalServerErr)
					return
				}
				if ws.SetWriteDeadline(time.Now().Add(writeLimit)) != nil || ws.WriteMessage(messageType, frame) != nil {
					return
				}
			}
			send = false
			select {
			case <-ctx.Done():
				return
			case err := <-reads:
				if err == nil {
					socketClose(ws, websocket.ClosePolicyViolation)
				}
				return
			case <-poll.C:
				send = true
			case <-ping.C:
				if ws.WriteControl(websocket.PingMessage, nil, time.Now().Add(writeLimit)) != nil {
					return
				}
			}
		}
	}
}

func statusSubscription(kind int, body []byte) (string, []uint64, bool) {
	if kind != websocket.TextMessage {
		return "", nil, false
	}
	var v struct {
		Type  string   `json:"type"`
		Token string   `json:"token"`
		IDs   []uint64 `json:"ids"`
	}
	d := json.NewDecoder(bytes.NewReader(body))
	d.DisallowUnknownFields()
	if d.Decode(&v) != nil || v.Type != "authenticate" || v.Token == "" || len(v.IDs) < 1 || len(v.IDs) > statuswire.MaxRows ||
		!errors.Is(d.Decode(new(any)), io.EOF) {
		return "", nil, false
	}
	seen := make(map[uint64]bool, len(v.IDs))
	for _, id := range v.IDs {
		if id == 0 || seen[id] {
			return "", nil, false
		}
		seen[id] = true
	}
	return v.Token, v.IDs, true
}
