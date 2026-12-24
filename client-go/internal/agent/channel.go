package agent

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math/rand"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"auroraops-client/internal/agentproto"
	"auroraops-client/internal/enrollclient"
	"auroraops-client/internal/state"
	"auroraops-client/internal/tamper"
	"auroraops-client/internal/telemetry"
	"github.com/gorilla/websocket"
	kcp "github.com/xtaci/kcp-go/v5"
)

var errCredentialsRevoked = errors.New("device credentials rejected by server (revoked or invalid)")

// ChannelConfig provides hooks for optional remote subsystems (terminal, files, desktop).
type ChannelConfig struct {
	Store       *state.Store
	OnConnected func()
	OnTermFrame func(ctx context.Context, send func(agentproto.Frame) error, frame agentproto.Frame)
	OnFileRPC   func(ctx context.Context, frame agentproto.Frame) agentproto.Frame
	OnDeskFrame func(ctx context.Context, send func(agentproto.Frame) error, frame agentproto.Frame)
}

type clientTransport interface {
	Kind() string
	Endpoint() string
	ReadFrame(timeout time.Duration) (agentproto.Frame, error)
	WriteFrame(frame agentproto.Frame) error
	Close() error
}

type wsClientTransport struct {
	endpoint string
	conn     *websocket.Conn
	writeMu  sync.Mutex
}

func (t *wsClientTransport) Kind() string     { return "ws" }
func (t *wsClientTransport) Endpoint() string { return t.endpoint }
func (t *wsClientTransport) ReadFrame(timeout time.Duration) (agentproto.Frame, error) {
	if timeout > 0 {
		_ = t.conn.SetReadDeadline(time.Now().Add(timeout))
	}
	var f agentproto.Frame
	err := t.conn.ReadJSON(&f)
	return f, err
}
func (t *wsClientTransport) WriteFrame(frame agentproto.Frame) error {
	t.writeMu.Lock()
	defer t.writeMu.Unlock()
	_ = t.conn.SetWriteDeadline(time.Now().Add(15 * time.Second))
	return t.conn.WriteJSON(frame)
}
func (t *wsClientTransport) Close() error {
	t.writeMu.Lock()
	defer t.writeMu.Unlock()
	return t.conn.Close()
}

type streamClientTransport struct {
	kind     string // "tcp" | "kcp"
	endpoint string
	conn     net.Conn
	writeMu  sync.Mutex
}

func (t *streamClientTransport) Kind() string     { return t.kind }
func (t *streamClientTransport) Endpoint() string { return t.endpoint }
func (t *streamClientTransport) ReadFrame(timeout time.Duration) (agentproto.Frame, error) {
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
			var f agentproto.Frame
			if err := json.Unmarshal(wf.Payload, &f); err != nil {
				return agentproto.Frame{}, err
			}
			return f, nil
		case agentproto.WireKindPing:
			_ = t.writeRaw(agentproto.WireKindPong, wf.Payload)
		case agentproto.WireKindPong:
			return agentproto.Frame{Type: agentproto.FramePong}, nil
		case agentproto.WireKindClose:
			return agentproto.Frame{}, errors.New("server closed stream transport")
		}
	}
}
func (t *streamClientTransport) writeRaw(kind byte, payload []byte) error {
	t.writeMu.Lock()
	defer t.writeMu.Unlock()
	_ = t.conn.SetWriteDeadline(time.Now().Add(15 * time.Second))
	return agentproto.WriteWireFrame(t.conn, kind, payload)
}
func (t *streamClientTransport) WriteFrame(frame agentproto.Frame) error {
	raw, err := json.Marshal(frame)
	if err != nil {
		return err
	}
	return t.writeRaw(agentproto.WireKindJSON, raw)
}
func (t *streamClientTransport) Close() error {
	_ = t.writeRaw(agentproto.WireKindClose, nil)
	return t.conn.Close()
}

// Channel maintains the persistent authenticated control connection from the
// enrolled client to AuroraOps server, supporting TCP, KCP, and WebSocket with
// automatic endpoint failover (aligned with RDev).
type Channel struct {
	cfg          ChannelConfig
	collector    *telemetry.Collector
	connected    atomic.Bool
	transportVal atomic.Value // string: "tcp" | "kcp" | "ws" | ""
	wakeCh       chan struct{}
	activeMu     sync.Mutex
	activeTr     clientTransport
	activeCancel context.CancelFunc
}

func NewChannel(cfg ChannelConfig) *Channel {
	ch := &Channel{
		cfg:       cfg,
		collector: telemetry.NewCollector(),
		wakeCh:    make(chan struct{}, 1),
	}
	ch.transportVal.Store("")
	return ch
}

func (c *Channel) Connected() bool {
	return c.connected.Load()
}

func (c *Channel) Transport() string {
	v, _ := c.transportVal.Load().(string)
	return v
}

// SendFrame sends a JSON frame over the currently connected agent transport.
func (c *Channel) SendFrame(frame agentproto.Frame) error {
	c.activeMu.Lock()
	tr := c.activeTr
	c.activeMu.Unlock()
	if tr == nil || !c.connected.Load() {
		return errors.New("agent channel is not connected")
	}
	return tr.WriteFrame(frame)
}

func (c *Channel) setDisconnected() {
	wasConnected := c.connected.Swap(false)
	c.transportVal.Store("")
	if wasConnected && c.cfg.Store != nil {
		c.cfg.Store.NotifyStateChanged()
	}
}

// Disconnect immediately tears down any active transport session (e.g., on unregister).
func (c *Channel) Disconnect() {
	c.setDisconnected()
	c.activeMu.Lock()
	cancel := c.activeCancel
	tr := c.activeTr
	c.activeCancel = nil
	c.activeTr = nil
	c.activeMu.Unlock()
	if cancel != nil {
		cancel()
	}
	if tr != nil {
		_ = tr.Close()
	}
	c.NotifyStateChanged()
}

// NotifyStateChanged wakes the channel loop promptly after enrollment or state changes.
func (c *Channel) NotifyStateChanged() {
	select {
	case c.wakeCh <- struct{}{}:
	default:
	}
}

// Run keeps the channel connected whenever the local device state is enrolled.
func (c *Channel) Run(ctx context.Context) {
	backoff := 2 * time.Second
	for {
		if ctx.Err() != nil {
			return
		}
		st := c.cfg.Store.Snapshot()
		if !st.Enrolled || st.ServerURL == "" || st.DeviceUUID == "" || st.DeviceCredential == "" {
			c.setDisconnected()
			select {
			case <-ctx.Done():
				return
			case <-c.wakeCh:
				backoff = 2 * time.Second
			case <-time.After(5 * time.Second):
			}
			continue
		}

		err := c.connectAndServe(ctx, st)
		c.setDisconnected()
		if ctx.Err() != nil {
			return
		}
		if errors.Is(err, errCredentialsRevoked) {
			slog.Warn("agent channel credentials rejected; pausing reconnect until re-enrolled", "error", err)
			_ = c.cfg.Store.RecordError(err.Error())
			select {
			case <-ctx.Done():
				return
			case <-c.wakeCh:
				backoff = 2 * time.Second
			case <-time.After(60 * time.Second):
			}
			continue
		}
		// Add ±20% jitter to avoid thundering herd on server restart.
		jitter := time.Duration(rand.Int63n(int64(backoff/2)+1)) - backoff/4
		wait := backoff + jitter
		if wait < time.Second {
			wait = time.Second
		}
		if err != nil {
			slog.Info("agent channel disconnected, will reconnect", "error", err, "backoff", wait.Round(100*time.Millisecond))
		}
		select {
		case <-ctx.Done():
			return
		case <-c.wakeCh:
			backoff = 2 * time.Second
		case <-time.After(wait):
			backoff *= 2
			if backoff > 20*time.Second {
				backoff = 20 * time.Second
			}
		}
	}
}

func (c *Channel) buildWSURL(serverURL string) (string, error) {
	u, err := url.Parse(strings.TrimRight(strings.TrimSpace(serverURL), "/"))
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
		return "", fmt.Errorf("unsupported server scheme %q", u.Scheme)
	}
	u.Path = strings.TrimRight(u.Path, "/") + "/api/v1/client/channel/ws"
	u.RawQuery = ""
	return u.String(), nil
}

func (c *Channel) buildTLSConfig(caCertPath string) (*tls.Config, error) {
	tlsCfg := &tls.Config{
		MinVersion:         tls.VersionTLS12,
		InsecureSkipVerify: false,
	}
	if strings.TrimSpace(caCertPath) != "" {
		pemData, err := os.ReadFile(strings.TrimSpace(caCertPath))
		if err != nil {
			return nil, err
		}
		pool, err := x509.SystemCertPool()
		if err != nil || pool == nil {
			pool = x509.NewCertPool()
		}
		if !pool.AppendCertsFromPEM(pemData) {
			return nil, errors.New("invalid PEM certificate in CA bundle")
		}
		tlsCfg.RootCAs = pool
	}
	return tlsCfg, nil
}

func (c *Channel) resolveEndpoints(ctx context.Context, st state.MachineState) []string {
	var eps []string
	seen := map[string]bool{}
	add := func(ep string) {
		ep = strings.TrimSpace(ep)
		if ep == "" || seen[ep] {
			return
		}
		seen[ep] = true
		eps = append(eps, ep)
	}

	// Discover advertised TCP/KCP/WS endpoints from server-info (best-effort, 3s timeout).
	if cli, err := enrollclient.New(st.ServerURL, st.CACertPath); err == nil {
		probeCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		if info, err := cli.ProbeServer(probeCtx); err == nil && info != nil {
			for _, ep := range info.ChannelEndpoints {
				add(ep)
			}
		}
		cancel()
	}

	// Always include direct WebSocket endpoint derived from ServerURL as fallback.
	if wsURL, err := c.buildWSURL(st.ServerURL); err == nil {
		add(wsURL)
	}
	return eps
}

func (c *Channel) dialAny(ctx context.Context, st state.MachineState) (clientTransport, error) {
	endpoints := c.resolveEndpoints(ctx, st)
	if len(endpoints) == 0 {
		return nil, errors.New("no valid channel endpoints")
	}

	var lastErr error
	var wsRevokedErr error
	for _, ep := range endpoints {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		lower := strings.ToLower(ep)
		var (
			tr  clientTransport
			err error
		)
		isWS := false
		switch {
		case strings.HasPrefix(lower, "tcp://"):
			tr, err = c.dialTCP(ctx, ep, st)
		case strings.HasPrefix(lower, "kcp://"):
			tr, err = c.dialKCP(ctx, ep, st)
		case strings.HasPrefix(lower, "ws://"), strings.HasPrefix(lower, "wss://"):
			isWS = true
			tr, err = c.dialWS(ctx, ep, st)
		default:
			continue
		}
		if err == nil {
			return tr, nil
		}
		if errors.Is(err, errCredentialsRevoked) {
			if isWS {
				wsRevokedErr = err
				return nil, err
			}
			// A TCP/KCP port on the same host (e.g. a different local server behind a reverse tunnel)
			// may reject credentials even though the enrolled HTTP/WS ServerURL accepts them.
			// Keep trying remaining endpoints before deciding credentials are revoked.
			slog.Warn("stream endpoint rejected device credentials, trying fallback endpoint", "endpoint", ep, "error", err)
		}
		lastErr = err
	}
	if wsRevokedErr != nil {
		return nil, wsRevokedErr
	}
	if lastErr == nil {
		lastErr = errors.New("all channel endpoints failed")
	}
	return nil, lastErr
}

func (c *Channel) dialTCP(ctx context.Context, endpoint string, st state.MachineState) (clientTransport, error) {
	addr := strings.TrimPrefix(endpoint, "tcp://")
	dialer := &net.Dialer{Timeout: 3 * time.Second, KeepAlive: 30 * time.Second}
	conn, err := dialer.DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil, err
	}
	if tc, ok := conn.(*net.TCPConn); ok {
		_ = tc.SetNoDelay(true)
	}
	tr := &streamClientTransport{kind: "tcp", endpoint: endpoint, conn: conn}
	if err := authenticateStream(tr, st); err != nil {
		_ = tr.Close()
		return nil, err
	}
	return tr, nil
}

func (c *Channel) dialKCP(ctx context.Context, endpoint string, st state.MachineState) (clientTransport, error) {
	addr := strings.TrimPrefix(endpoint, "kcp://")
	type kcpRes struct {
		sess *kcp.UDPSession
		err  error
	}
	ch := make(chan kcpRes, 1)
	go func() {
		sess, err := kcp.DialWithOptions(addr, nil, 0, 0)
		ch <- kcpRes{sess: sess, err: err}
	}()
	dialCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	var sess *kcp.UDPSession
	select {
	case <-dialCtx.Done():
		return nil, dialCtx.Err()
	case r := <-ch:
		if r.err != nil {
			return nil, r.err
		}
		sess = r.sess
	}
	sess.SetStreamMode(true)
	sess.SetWriteDelay(false)
	sess.SetNoDelay(1, 10, 2, 1)
	sess.SetWindowSize(128, 128)
	sess.SetACKNoDelay(true)

	tr := &streamClientTransport{kind: "kcp", endpoint: endpoint, conn: sess}
	if err := authenticateStream(tr, st); err != nil {
		_ = tr.Close()
		return nil, err
	}
	return tr, nil
}

func authenticateStream(tr *streamClientTransport, st state.MachineState) error {
	payload, _ := json.Marshal(map[string]string{
		"deviceUuid":       st.DeviceUUID,
		"deviceCredential": st.DeviceCredential,
	})
	if err := tr.WriteFrame(agentproto.Frame{
		Type:    agentproto.FrameAuth,
		Payload: payload,
	}); err != nil {
		return err
	}
	ack, err := tr.ReadFrame(4 * time.Second)
	if err != nil {
		return err
	}
	if ack.Type != agentproto.FrameAuthRes {
		return fmt.Errorf("unexpected handshake frame %q", ack.Type)
	}
	if ack.Error != "" {
		if strings.Contains(strings.ToLower(ack.Error), "invalid device credentials") {
			return fmt.Errorf("%w: %s", errCredentialsRevoked, ack.Error)
		}
		return errors.New(ack.Error)
	}
	return nil
}

func (c *Channel) dialWS(ctx context.Context, wsURL string, st state.MachineState) (clientTransport, error) {
	tlsCfg, err := c.buildTLSConfig(st.CACertPath)
	if err != nil {
		return nil, err
	}
	dialer := websocket.Dialer{
		HandshakeTimeout: 8 * time.Second,
		TLSClientConfig:  tlsCfg,
	}
	headers := http.Header{}
	headers.Set("X-Device-UUID", st.DeviceUUID)
	headers.Set("Authorization", "Bearer "+st.DeviceCredential)

	conn, resp, err := dialer.DialContext(ctx, wsURL, headers)
	if err != nil {
		if resp != nil && (resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden) {
			return nil, fmt.Errorf("%w (HTTP %d)", errCredentialsRevoked, resp.StatusCode)
		}
		return nil, err
	}
	conn.SetReadLimit(16 << 20)
	return &wsClientTransport{endpoint: wsURL, conn: conn}, nil
}

func (c *Channel) connectAndServe(ctx context.Context, st state.MachineState) error {
	tr, err := c.dialAny(ctx, st)
	if err != nil {
		return err
	}

	c.transportVal.Store(tr.Kind())
	c.connected.Store(true)
	c.cfg.Store.NotifyStateChanged()
	slog.Info("agent channel connected", "transport", tr.Kind(), "endpoint", tr.Endpoint(), "deviceId", st.DeviceID)

	send := func(frame agentproto.Frame) error {
		return tr.WriteFrame(frame)
	}

	connCtx, cancelConn := context.WithCancel(ctx)
	c.activeMu.Lock()
	c.activeTr = tr
	c.activeCancel = cancelConn
	c.activeMu.Unlock()
	defer func() {
		c.setDisconnected()
		c.activeMu.Lock()
		if c.activeTr == tr {
			c.activeTr = nil
			c.activeCancel = nil
		}
		c.activeMu.Unlock()
		cancelConn()
		_ = tr.Close()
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
			if !timer.Stop() {
				select {
				case <-timer.C:
				default:
				}
			}
			ms := liveIntervalMs.Load()
			if ms > 0 {
				if ms < 500 {
					ms = 500
				}
				timer.Reset(time.Duration(ms) * time.Millisecond)
			} else {
				timer.Reset(idleInterval)
			}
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
					if m := c.collector.Collect(telemetry.LiveIntervalKey, false); m != nil {
						if raw, err := json.Marshal(m); err == nil {
							_ = send(agentproto.Frame{Type: agentproto.FrameTelemetryMetrics, Payload: raw})
						}
					}
				}
				resetTimer()
			case <-timer.C:
				key := telemetry.DefaultIntervalKey
				if liveIntervalMs.Load() > 0 {
					key = telemetry.LiveIntervalKey
				}
				if m := c.collector.Collect(key, false); m != nil {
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

	// Close transport promptly when context cancels.
	go func() {
		<-connCtx.Done()
		_ = tr.Close()
	}()

	// Read and dispatch loop.
	for {
		frame, err := tr.ReadFrame(90 * time.Second)
		if err != nil {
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
		case agentproto.FrameExecCommand:
			go handleExecCommand(connCtx, send, frame)
		case agentproto.FrameSetWallpaper:
			go c.handleSetWallpaper(connCtx, send, frame)
		case agentproto.FrameGetWallpaper:
			go c.handleGetWallpaper(connCtx, send, frame)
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
		case agentproto.FrameDesktopOpen, agentproto.FrameDesktopConfig, agentproto.FrameDesktopInput, agentproto.FrameDesktopClipboard, agentproto.FrameDesktopAudioCtrl, agentproto.FrameDesktopClose:
			if c.cfg.OnDeskFrame != nil {
				c.cfg.OnDeskFrame(connCtx, send, frame)
			}
		case agentproto.FrameChatPush:
			if c.cfg.Store != nil && len(frame.Payload) > 0 {
				var msg state.ChatMessage
				if err := json.Unmarshal(frame.Payload, &msg); err == nil && msg.ID > 0 {
					incUnread := msg.Direction == "s2c"
					if err := c.cfg.Store.AppendChatMessage(msg, incUnread); err == nil && incUnread {
						ackPayload, _ := json.Marshal(map[string]any{
							"messageId": msg.ID,
							"state":     "delivered",
						})
						_ = send(agentproto.Frame{
							Type:    agentproto.FrameChatAck,
							Payload: ackPayload,
						})
					}
				}
			}
		case agentproto.FrameSupportStatus:
			if c.cfg.Store != nil && len(frame.Payload) > 0 {
				var st struct {
					MessageID    uint64 `json:"messageId"`
					Status       string `json:"status"`
					HandlerName  string `json:"handlerName"`
					RejectReason string `json:"rejectReason"`
				}
				if err := json.Unmarshal(frame.Payload, &st); err == nil {
					_ = c.cfg.Store.UpdateSupportStatus(st.MessageID, st.Status, st.HandlerName, st.RejectReason)
				}
			}
		case agentproto.FrameChatCleared:
			if c.cfg.Store != nil {
				_ = c.cfg.Store.ClearLocalChat()
			}
		case agentproto.FrameClientUpdate:
			if len(frame.Payload) > 0 {
				go c.handleClientUpdate(send, frame.Payload)
			}
		case agentproto.FrameTamperPolicy:
			var pol tamper.Policy
			if len(frame.Payload) > 0 && json.Unmarshal(frame.Payload, &pol) == nil {
				dir := tamper.DefaultStateDir()
				_ = tamper.SavePolicy(dir, pol)
				if pol.Enabled && pol.ImmutableFiles {
					tamper.ApplyAllImmutable(dir)
				} else {
					tamper.ReleaseAllImmutable(dir)
				}
			}
		case agentproto.FrameTamperLease:
			var lease tamper.Lease
			if len(frame.Payload) > 0 && json.Unmarshal(frame.Payload, &lease) == nil {
				dir := tamper.DefaultStateDir()
				_ = tamper.WriteLease(dir, lease)
				tamper.ReleaseAllImmutable(dir)
			}
		case agentproto.FrameClientUninstall:
			go func(req agentproto.Frame) {
				var p struct {
					UninstallLease tamper.Lease `json:"uninstallLease"`
					PurgeData      bool         `json:"purgeData"`
				}
				if err := json.Unmarshal(req.Payload, &p); err != nil || p.UninstallLease.ExpiresAt <= time.Now().Unix() {
					_ = send(agentproto.Frame{
						Type:      agentproto.FrameClientUninstallRes,
						RequestID: req.RequestID,
						Error:     "invalid or expired uninstall lease",
					})
					return
				}
				dir := tamper.DefaultStateDir()
				_ = tamper.WriteLease(dir, p.UninstallLease)
				ack, _ := json.Marshal(map[string]any{"accepted": true, "status": "scheduled"})
				_ = send(agentproto.Frame{
					Type:      agentproto.FrameClientUninstallRes,
					RequestID: req.RequestID,
					Payload:   ack,
				})
				_ = tamper.LaunchDetachedSelfUninstall(dir, p.PurgeData)
			}(frame)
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
	res := agentproto.Frame{
		Type:      agentproto.FramePowerCommandRes,
		RequestID: req.RequestID,
		Action:    req.Action,
	}
	if err := schedulePowerAction(req.Action); err != nil {
		res.Error = err.Error()
	} else {
		res.Payload = json.RawMessage(`{"accepted":true}`)
	}
	_ = send(res)
}

func (c *Channel) handleClientUpdate(send func(agentproto.Frame) error, payload json.RawMessage) {
	var p struct {
		ReleaseID    string `json:"releaseId"`
		Version      string `json:"version"`
		Filename     string `json:"filename"`
		SHA256       string `json:"sha256"`
		DownloadPath string `json:"downloadPath"`
	}
	if err := json.Unmarshal(payload, &p); err != nil || strings.TrimSpace(p.DownloadPath) == "" {
		return
	}
	vl := strings.ToLower(strings.TrimSpace(p.Version))
	fl := strings.ToLower(strings.TrimSpace(p.Filename))
	if strings.Contains(vl, "-rs") || strings.Contains(fl, "-rs") {
		raw, _ := json.Marshal(map[string]any{
			"releaseId": p.ReleaseID,
			"version":   p.Version,
			"status":    "failed",
			"message":   "flavor mismatch: cannot apply Rust client package to Go client",
		})
		_ = send(agentproto.Frame{Type: agentproto.FrameClientUpdateRes, Payload: raw})
		return
	}
	report := func(status, msg string) {
		raw, _ := json.Marshal(map[string]any{
			"releaseId": p.ReleaseID,
			"version":   p.Version,
			"status":    status,
			"message":   msg,
		})
		_ = send(agentproto.Frame{
			Type:    agentproto.FrameClientUpdateRes,
			Payload: raw,
		})
	}
	st := c.cfg.Store.Snapshot()
	if strings.TrimSpace(st.ServerURL) == "" {
		report("failed", "missing serverUrl")
		return
	}
	cli, err := enrollclient.New(st.ServerURL, st.CACertPath)
	if err != nil {
		report("failed", err.Error())
		return
	}
	report("downloading", "正在下载更新包")
	exePath, err := os.Executable()
	if err != nil {
		report("failed", err.Error())
		return
	}
	ts := time.Now().Format("20060102150405")
	staged := filepath.Join(filepath.Dir(exePath), fmt.Sprintf("auroraops-client.new.%s", ts))
	backup := filepath.Join(filepath.Dir(exePath), fmt.Sprintf("auroraops-client.old.%s", ts))

	var data []byte
	for attempt := 1; attempt <= 3; attempt++ {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		data, err = cli.DownloadReleaseToFile(ctx, p.DownloadPath, staged)
		cancel()
		if err == nil {
			break
		}
		_ = os.Remove(staged)
		if attempt < 3 {
			time.Sleep(time.Duration(attempt) * 2 * time.Second)
		}
	}
	if err != nil {
		report("failed", err.Error())
		return
	}
	if exp := strings.ToLower(strings.TrimSpace(p.SHA256)); exp != "" {
		sum := sha256.Sum256(data)
		actual := hex.EncodeToString(sum[:])
		if actual != exp {
			_ = os.Remove(staged)
			report("failed", fmt.Sprintf("sha256 mismatch: %s != %s", actual, exp))
			return
		}
	}

	lowerName := strings.ToLower(strings.TrimSpace(p.Filename))
	if runtime.GOOS == "linux" && (strings.HasSuffix(lowerName, ".deb") || strings.HasSuffix(lowerName, ".rpm")) {
		pkgPath := staged + filepath.Ext(lowerName)
		_ = os.Rename(staged, pkgPath)
		defer os.Remove(pkgPath)
		var installCmd *exec.Cmd
		if strings.HasSuffix(lowerName, ".deb") {
			installCmd = exec.Command("dpkg", "-i", pkgPath)
		} else {
			installCmd = exec.Command("rpm", "-Uvh", "--replacepkgs", pkgPath)
		}
		if out, ierr := installCmd.CombinedOutput(); ierr != nil {
			report("failed", fmt.Sprintf("package install failed: %v (%s)", ierr, strings.TrimSpace(string(out))))
			return
		}
		report("applying", "系统安装包已完成升级，正在重启客户端")
		time.Sleep(400 * time.Millisecond)
		if os.Getenv("INVOCATION_ID") == "" {
			_ = exec.Command(exePath, os.Args[1:]...).Start()
		}
		os.Exit(0)
		return
	}

	if strings.HasSuffix(lowerName, ".tar.gz") || strings.HasSuffix(lowerName, ".tgz") || (len(data) >= 2 && data[0] == 0x1f && data[1] == 0x8b) {
		binBytes, exErr := extractClientBinaryFromTarGz(data)
		if exErr != nil {
			_ = os.Remove(staged)
			report("failed", exErr.Error())
			return
		}
		if werr := os.WriteFile(staged, binBytes, 0o755); werr != nil {
			_ = os.Remove(staged)
			report("failed", werr.Error())
			return
		}
	} else if runtime.GOOS != "windows" {
		_ = os.Chmod(staged, 0o755)
	}

	if err := os.Rename(exePath, backup); err != nil {
		_ = os.Remove(staged)
		report("failed", err.Error())
		return
	}
	if err := os.Rename(staged, exePath); err != nil {
		_ = os.Rename(backup, exePath)
		report("failed", err.Error())
		return
	}
	report("applying", "更新包已校验并替换，正在重启客户端")
	time.Sleep(400 * time.Millisecond)

	if runtime.GOOS == "windows" {
		_ = exec.Command("powershell", "-NoProfile", "-WindowStyle", "Hidden", "-Command",
			"Start-Sleep -Seconds 2; Stop-Process -Name auroraops-client -Force -ErrorAction SilentlyContinue; Start-ScheduledTask -TaskName AuroraOpsGoService -ErrorAction SilentlyContinue; Start-ScheduledTask -TaskName AuroraOpsGoGUI -ErrorAction SilentlyContinue").Start()
		return
	}
	if os.Getenv("INVOCATION_ID") == "" {
		cmd := exec.Command(exePath, os.Args[1:]...)
		_ = cmd.Start()
	}
	os.Exit(0)
}

func extractClientBinaryFromTarGz(archive []byte) ([]byte, error) {
	gz, err := gzip.NewReader(bytes.NewReader(archive))
	if err != nil {
		return nil, fmt.Errorf("gzip open failed: %w", err)
	}
	defer gz.Close()
	tr := tar.NewReader(gz)
	for {
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("tar read failed: %w", err)
		}
		if hdr.Typeflag != tar.TypeReg {
			continue
		}
		base := filepath.Base(hdr.Name)
		if base == "auroraops-client" || base == "auroraops-client.exe" || strings.HasPrefix(base, "auroraops-client") {
			return io.ReadAll(io.LimitReader(tr, 256<<20))
		}
	}
	return nil, errors.New("no auroraops-client executable found in tar.gz archive")
}
