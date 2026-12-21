package agent

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"auroraops-client/internal/agentproto"
	"auroraops-client/internal/state"
	"auroraops-client/internal/telemetry"
	"github.com/gorilla/websocket"
)

// ChannelConfig provides hooks for optional remote subsystems (terminal, files, desktop).
type ChannelConfig struct {
	Store       *state.Store
	OnConnected func()
	OnTermFrame func(ctx context.Context, send func(agentproto.Frame) error, frame agentproto.Frame)
	OnFileRPC   func(ctx context.Context, frame agentproto.Frame) agentproto.Frame
	OnDeskFrame func(ctx context.Context, send func(agentproto.Frame) error, frame agentproto.Frame)
}

// Channel maintains the persistent authenticated WebSocket connection from the enrolled client
// to AuroraOps server (/api/v1/client/channel/ws).
type Channel struct {
	cfg          ChannelConfig
	collector    *telemetry.Collector
	connected    atomic.Bool
	wakeCh       chan struct{}
	activeMu     sync.Mutex
	activeConn   *websocket.Conn
	activeCancel context.CancelFunc
}

func NewChannel(cfg ChannelConfig) *Channel {
	return &Channel{
		cfg:       cfg,
		collector: telemetry.NewCollector(),
		wakeCh:    make(chan struct{}, 1),
	}
}

func (c *Channel) Connected() bool {
	return c.connected.Load()
}

// Disconnect immediately tears down any active WebSocket session (e.g., on unregister).
func (c *Channel) Disconnect() {
	c.connected.Store(false)
	c.activeMu.Lock()
	cancel := c.activeCancel
	conn := c.activeConn
	c.activeCancel = nil
	c.activeConn = nil
	c.activeMu.Unlock()
	if cancel != nil {
		cancel()
	}
	if conn != nil {
		_ = conn.Close()
	}
	c.NotifyStateChanged()
}

// NotifyStateChanged wakes the connection loop immediately (e.g., right after enrollment).
func (c *Channel) NotifyStateChanged() {
	select {
	case c.wakeCh <- struct{}{}:
	default:
	}
}

func (c *Channel) Run(ctx context.Context) {
	backoff := 2 * time.Second
	for {
		if ctx.Err() != nil {
			c.connected.Store(false)
			return
		}
		st := c.cfg.Store.Snapshot()
		if !st.Enrolled || strings.TrimSpace(st.ServerURL) == "" || strings.TrimSpace(st.DeviceCredential) == "" || st.BindingState == "revoked" {
			c.connected.Store(false)
			select {
			case <-ctx.Done():
				return
			case <-c.wakeCh:
				backoff = 2 * time.Second
			case <-time.After(5 * time.Second):
			}
			continue
		}

		wsURL, err := buildChannelWSURL(st.ServerURL)
		if err != nil {
			slog.Warn("invalid server URL for agent channel", "url", st.ServerURL, "error", err)
			select {
			case <-ctx.Done():
				return
			case <-c.wakeCh:
			case <-time.After(10 * time.Second):
			}
			continue
		}

		started := time.Now()
		err = c.connectAndServe(ctx, wsURL, st)
		c.connected.Store(false)
		if ctx.Err() != nil {
			return
		}
		if time.Since(started) > 20*time.Second {
			backoff = 2 * time.Second
		}
		if err != nil {
			slog.Info("agent channel disconnected, will reconnect", "error", err, "backoff", backoff)
		}
		select {
		case <-ctx.Done():
			return
		case <-c.wakeCh:
			backoff = 2 * time.Second
		case <-time.After(backoff):
			backoff *= 2
			if backoff > 20*time.Second {
				backoff = 20 * time.Second
			}
		}
	}
}

func buildChannelWSURL(serverURL string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(serverURL))
	if err != nil {
		return "", err
	}
	switch strings.ToLower(u.Scheme) {
	case "https":
		u.Scheme = "wss"
	case "http":
		u.Scheme = "ws"
	case "ws", "wss":
	default:
		return "", fmt.Errorf("unsupported scheme %q", u.Scheme)
	}
	u.Path = strings.TrimRight(u.Path, "/") + "/api/v1/client/channel/ws"
	u.RawQuery = ""
	u.Fragment = ""
	return u.String(), nil
}

func buildDialer(caCertPath string) (*websocket.Dialer, error) {
	dialer := &websocket.Dialer{
		HandshakeTimeout: 12 * time.Second,
		Proxy:            http.ProxyFromEnvironment,
	}
	if strings.TrimSpace(caCertPath) != "" {
		pemBytes, err := os.ReadFile(strings.TrimSpace(caCertPath))
		if err != nil {
			return nil, fmt.Errorf("read CA cert: %w", err)
		}
		pool, err := x509.SystemCertPool()
		if err != nil || pool == nil {
			pool = x509.NewCertPool()
		}
		if !pool.AppendCertsFromPEM(pemBytes) {
			return nil, errors.New("failed to parse CA cert PEM")
		}
		dialer.TLSClientConfig = &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}
	}
	return dialer, nil
}

func (c *Channel) connectAndServe(ctx context.Context, wsURL string, st state.MachineState) error {
	dialer, err := buildDialer(st.CACertPath)
	if err != nil {
		return err
	}
	headers := http.Header{}
	headers.Set("X-Device-UUID", st.DeviceUUID)
	headers.Set("Authorization", "Bearer "+st.DeviceCredential)

	conn, resp, err := dialer.DialContext(ctx, wsURL, headers)
	if err != nil {
		if resp != nil {
			return fmt.Errorf("dial %s: status %d: %w", wsURL, resp.StatusCode, err)
		}
		return fmt.Errorf("dial %s: %w", wsURL, err)
	}
	conn.SetReadLimit(16 << 20)
	defer conn.Close()

	c.connected.Store(true)
	slog.Info("agent channel connected", "url", wsURL, "deviceId", st.DeviceID)

	var writeMu sync.Mutex
	send := func(frame agentproto.Frame) error {
		writeMu.Lock()
		defer writeMu.Unlock()
		_ = conn.SetWriteDeadline(time.Now().Add(15 * time.Second))
		return conn.WriteJSON(frame)
	}

	connCtx, cancelConn := context.WithCancel(ctx)
	c.activeMu.Lock()
	c.activeConn = conn
	c.activeCancel = cancelConn
	c.activeMu.Unlock()
	defer func() {
		c.connected.Store(false)
		c.activeMu.Lock()
		if c.activeConn == conn {
			c.activeConn = nil
			c.activeCancel = nil
		}
		c.activeMu.Unlock()
		cancelConn()
	}()

	// Send initial hardware profile and first telemetry snapshot right away.
	if prof := c.collector.Profile(); prof != nil {
		prof.ClientFlavor = "go"
		if raw, err := json.Marshal(prof); err == nil {
			_ = send(agentproto.Frame{Type: agentproto.FrameTelemetryProfile, Payload: raw})
		}
	}
	if first := c.collector.Collect(telemetry.DefaultIntervalKey, true); first != nil {
		if raw, err := json.Marshal(first); err == nil {
			_ = send(agentproto.Frame{Type: agentproto.FrameTelemetryMetrics, Payload: raw})
		}
	}
	if c.cfg.OnConnected != nil {
		go c.cfg.OnConnected()
	}

	// Dynamic telemetry cadence control (0 = idle 15s, >0 = live subscription cadence e.g. 2000ms).
	var liveIntervalMs atomic.Int64
	cadenceNotify := make(chan struct{}, 1)

	// Telemetry + Ping goroutine.
	go func() {
		pingTicker := time.NewTicker(30 * time.Second)
		defer pingTicker.Stop()

		idleInterval := 15 * time.Second
		timer := time.NewTimer(idleInterval)
		defer timer.Stop()

		resetTimer := func() {
			ms := liveIntervalMs.Load()
			dur := idleInterval
			if ms > 0 {
				dur = time.Duration(ms) * time.Millisecond
				if dur < time.Second {
					dur = time.Second
				}
			}
			if !timer.Stop() {
				select {
				case <-timer.C:
				default:
				}
			}
			timer.Reset(dur)
		}

		for {
			select {
			case <-connCtx.Done():
				return
			case <-pingTicker.C:
				if err := send(agentproto.Frame{Type: agentproto.FramePing}); err != nil {
					cancelConn()
					return
				}
			case <-cadenceNotify:
				if liveIntervalMs.Load() > 0 {
					// Send an immediate detailed sample when a viewer opens Monitor.
					if m := c.collector.Collect(telemetry.LiveIntervalKey, true); m != nil {
						if raw, err := json.Marshal(m); err == nil {
							_ = send(agentproto.Frame{Type: agentproto.FrameTelemetryMetrics, Payload: raw})
						}
					}
				}
				resetTimer()
			case <-timer.C:
				ms := liveIntervalMs.Load()
				detail := ms > 0
				key := telemetry.DefaultIntervalKey
				if detail {
					key = telemetry.LiveIntervalKey
				}
				if m := c.collector.Collect(key, detail); m != nil {
					if raw, err := json.Marshal(m); err == nil {
						if err := send(agentproto.Frame{Type: agentproto.FrameTelemetryMetrics, Payload: raw}); err != nil {
							cancelConn()
							return
						}
					}
				}
				resetTimer()
			}
		}
	}()

	// Close WebSocket promptly when context cancels.
	go func() {
		<-connCtx.Done()
		_ = conn.Close()
	}()

	// Read and dispatch loop.
	for {
		_ = conn.SetReadDeadline(time.Now().Add(90 * time.Second))
		var frame agentproto.Frame
		if err := conn.ReadJSON(&frame); err != nil {
			return err
		}
		switch frame.Type {
		case agentproto.FramePing:
			_ = send(agentproto.Frame{Type: agentproto.FramePong})
		case agentproto.FramePong:
		case agentproto.FrameTelemetrySubscribe:
			liveIntervalMs.Store(int64(frame.IntervalMs))
			select {
			case cadenceNotify <- struct{}{}:
			default:
			}
		case agentproto.FrameTelemetryInspect:
			go c.handleInspect(connCtx, send, frame)
		case agentproto.FramePowerCommand:
			go c.handlePowerCommand(send, frame)
		case agentproto.FrameTermOpen, agentproto.FrameTermInput, agentproto.FrameTermResize, agentproto.FrameTermClose:
			if c.cfg.OnTermFrame != nil {
				c.cfg.OnTermFrame(connCtx, send, frame)
			}
		case agentproto.FrameFileReq:
			go func(req agentproto.Frame) {
				if c.cfg.OnFileRPC == nil {
					_ = send(agentproto.Frame{
						Type:      agentproto.FrameFileRes,
						RequestID: req.RequestID,
						Error:     "file service not enabled",
					})
					return
				}
				res := c.cfg.OnFileRPC(connCtx, req)
				res.Type = agentproto.FrameFileRes
				res.RequestID = req.RequestID
				_ = send(res)
			}(frame)
		case agentproto.FrameDesktopOpen, agentproto.FrameDesktopConfig, agentproto.FrameDesktopInput, agentproto.FrameDesktopClipboard, agentproto.FrameDesktopClose:
			if c.cfg.OnDeskFrame != nil {
				c.cfg.OnDeskFrame(connCtx, send, frame)
			}
		}
	}
}

func (c *Channel) handleInspect(ctx context.Context, send func(agentproto.Frame) error, req agentproto.Frame) {
	res := &agentproto.HostInspectResult{Action: req.Action}
	switch req.Action {
	case "profile":
		prof := c.collector.Profile()
		if prof != nil {
			prof.ClientFlavor = "go"
		}
		res.Profile = prof
	case "processes":
		pr := c.collector.CollectProcesses(ctx, 200)
		res.Processes = pr.Processes
		res.Icons = pr.Icons
		res.TotalCount = pr.TotalCount
		res.Restricted = pr.Restricted
	case "process_detail":
		detail, icons, err := c.collector.ProcessDetail(ctx, req.PID)
		if err != nil {
			res.Error = err.Error()
		} else {
			res.ProcessDetail = detail
			res.Icons = icons
		}
	default:
		res.Error = "unsupported inspect action"
	}
	raw, err := json.Marshal(res)
	if err != nil {
		_ = send(agentproto.Frame{
			Type:      agentproto.FrameTelemetryInspectRes,
			RequestID: req.RequestID,
			Error:     err.Error(),
		})
		return
	}
	_ = send(agentproto.Frame{
		Type:      agentproto.FrameTelemetryInspectRes,
		RequestID: req.RequestID,
		Payload:   raw,
	})
}

func (c *Channel) handlePowerCommand(send func(agentproto.Frame) error, req agentproto.Frame) {
	if err := schedulePowerAction(req.Action); err != nil {
		_ = send(agentproto.Frame{
			Type:      agentproto.FramePowerCommandRes,
			RequestID: req.RequestID,
			Error:     err.Error(),
		})
		return
	}
	_ = send(agentproto.Frame{
		Type:      agentproto.FramePowerCommandRes,
		RequestID: req.RequestID,
	})
}
