package monitor

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"

	jwtpkg "auroraops/internal/pkg/jwt"
	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
)

const (
	maxMonitorSockets = 64
	maxAuthFrame      = 8 << 10
	maxMonitorFrame   = 256 << 10
	authLimit         = 5 * time.Second
	checkLimit        = 2 * time.Second
	writeLimit        = 3 * time.Second
	pingEvery         = 10 * time.Second
	pongLimit         = 30 * time.Second
)

// WebSocket binds the existing monitor read permission, never an additional
// grant. The browser sends its access token as the first small text frame,
// not in the URL, cookies, or WebSocket subprotocols.
func (h *Handler) WebSocket(
	parse func(string) (*jwtpkg.Claims, error),
	principal func(context.Context, *jwtpkg.Claims) (bool, error),
	authorize func(string) (bool, error),
) gin.HandlerFunc {
	slots := make(chan struct{}, maxMonitorSockets)
	upgrader := websocket.Upgrader{
		HandshakeTimeout: authLimit,
		ReadBufferSize:   1024,
		WriteBufferSize:  2048,
		CheckOrigin:      sameMonitorOrigin,
	}
	return func(c *gin.Context) {
		if c.Request.URL.RawQuery != "" || c.GetHeader("Sec-WebSocket-Protocol") != "" {
			c.AbortWithStatus(http.StatusBadRequest)
			return
		}
		if !sameMonitorOrigin(c.Request) {
			c.AbortWithStatus(http.StatusForbidden)
			return
		}
		if parse == nil || principal == nil || authorize == nil {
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
		if err := ws.SetReadDeadline(time.Now().Add(authLimit)); err != nil {
			return
		}
		messageType, body, err := ws.ReadMessage()
		if err != nil {
			return
		}
		token, valid := monitorToken(messageType, body)
		if !valid {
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
			valid, err := principal(check, claims)
			if err != nil || !valid || check.Err() != nil {
				return false
			}
			valid, err = authorize(claims.RoleKey)
			return err == nil && valid && check.Err() == nil
		}
		if !revalidate() {
			socketClose(ws, websocket.ClosePolicyViolation)
			return
		}
		if err := ws.SetReadDeadline(time.Now().Add(pongLimit)); err != nil {
			return
		}
		ws.SetPongHandler(func(string) error { return ws.SetReadDeadline(time.Now().Add(pongLimit)) })
		// The only allowed application message was authentication. Continue
		// reading control frames and release the slot as soon as peer disconnects.
		reads := make(chan error, 1)
		go func() {
			_, _, err := ws.NextReader()
			reads <- err
		}()
		ping := time.NewTicker(pingEvery)
		defer ping.Stop()
		data, updated := h.snapshot(false)
		for {
			if data != nil {
				if !revalidate() {
					socketClose(ws, websocket.ClosePolicyViolation)
					return
				}
				frame, err := json.Marshal(gin.H{"type": "snapshot", "data": data})
				if err != nil || len(frame) > maxMonitorFrame {
					socketClose(ws, websocket.CloseInternalServerErr)
					return
				}
				if err := ws.SetWriteDeadline(time.Now().Add(writeLimit)); err != nil {
					return
				}
				if err := ws.WriteMessage(websocket.TextMessage, frame); err != nil {
					return
				}
			}
			data = nil
			select {
			case <-ctx.Done():
				return
			case err := <-reads:
				if err == nil {
					socketClose(ws, websocket.ClosePolicyViolation)
				}
				return
			case <-updated:
				data, updated = h.snapshot(false)
			case <-ping.C:
				if !revalidate() {
					socketClose(ws, websocket.ClosePolicyViolation)
					return
				}
				if err := ws.WriteControl(websocket.PingMessage, nil, time.Now().Add(writeLimit)); err != nil {
					return
				}
			}
		}
	}
}

func socketClose(ws *websocket.Conn, code int) {
	_ = ws.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(code, ""), time.Now().Add(writeLimit))
}

func monitorToken(messageType int, body []byte) (string, bool) {
	if messageType != websocket.TextMessage {
		return "", false
	}
	var auth struct {
		Type  string `json:"type"`
		Token string `json:"token"`
	}
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&auth); err != nil || auth.Type != "authenticate" || auth.Token == "" {
		return "", false
	}
	if err := decoder.Decode(new(any)); !errors.Is(err, io.EOF) {
		return "", false
	}
	return auth.Token, true
}

func sameMonitorOrigin(r *http.Request) bool {
	values := r.Header.Values("Origin")
	if len(values) != 1 || r.Host == "" {
		return false
	}
	origin, err := url.Parse(values[0])
	if err != nil || origin.User != nil || origin.Opaque != "" || origin.Hostname() == "" ||
		origin.Path != "" || origin.ForceQuery || origin.RawQuery != "" || origin.Fragment != "" {
		return false
	}
	scheme := origin.Scheme
	host, err := url.Parse(scheme + "://" + r.Host)
	if err != nil || host.User != nil || host.Path != "" || host.RawQuery != "" || host.Fragment != "" ||
		!strings.EqualFold(host.Hostname(), origin.Hostname()) || originPort(host) != originPort(origin) {
		return false
	}
	switch scheme {
	case "http":
		if r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https" {
			return false
		}
		return isLoopbackHost(origin.Hostname())
	case "https":
		if r.TLS != nil {
			return true
		}
		// Common reverse-proxy ingress in Compose runs on a private subnet.
		// Never trust a public peer's forwarded scheme value.
		ip, _, err := net.SplitHostPort(r.RemoteAddr)
		if err != nil {
			return false
		}
		addr, err := netip.ParseAddr(ip)
		verifiedScheme := r.Header.Values("X-Forwarded-Proto")
		return err == nil && (addr.Unmap().IsPrivate() || addr.Unmap().IsLoopback()) &&
			len(verifiedScheme) == 1 && verifiedScheme[0] == "https"
	}
	return false
}

func originPort(u *url.URL) string {
	if u.Port() != "" {
		return u.Port()
	}
	if u.Scheme == "https" {
		return "443"
	}
	if u.Scheme == "http" {
		return "80"
	}
	return ""
}

func isLoopbackHost(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip, err := netip.ParseAddr(host)
	return err == nil && ip.Unmap().IsLoopback()
}
