package tunnel

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"auroraops/internal/pkg/agentproto"
	"github.com/gin-gonic/gin"
)

var (
	ErrDeviceOffline = errors.New("device agent is not connected")
	ErrRPCTimeout    = errors.New("device RPC timed out")
)

// AgentConn represents a live authenticated channel (WS, TCP, or KCP) from an enrolled device agent.
type AgentConn struct {
	DeviceID    uint64
	DeviceUUID  string
	BaseURL     string
	transport   DeviceTransport
	connectedAt time.Time
	lastSeenAt  time.Time
}

func (a *AgentConn) TransportKind() string {
	if a == nil || a.transport == nil {
		return ""
	}
	return a.transport.Kind()
}

func (a *AgentConn) Send(frame agentproto.Frame) error {
	if a == nil || a.transport == nil {
		return ErrDeviceOffline
	}
	return a.transport.WriteFrame(frame)
}

func (a *AgentConn) Close() error {
	if a == nil || a.transport == nil {
		return nil
	}
	return a.transport.Close()
}

// DeviceAuthenticator validates an enrolled device UUID + credential and returns its numeric OpsDevice ID.
type DeviceAuthenticator func(ctx context.Context, deviceUUID, credential string) (uint64, error)

// DeviceHeartbeatHook persists latest heartbeat/metadata updates into ops_device.
type DeviceHeartbeatHook func(ctx context.Context, deviceID uint64, profile *agentproto.HostProfile)

func newRequestID() string {
	var b [12]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

func (m *Manager) registerAgent(agent *AgentConn) {
	m.mu.Lock()
	if m.agents == nil {
		m.agents = make(map[uint64]*AgentConn)
	}
	if m.disconnectedAt != nil {
		delete(m.disconnectedAt, agent.DeviceID)
	}
	old := m.agents[agent.DeviceID]
	m.agents[agent.DeviceID] = agent
	m.mu.Unlock()
	if old != nil && old != agent {
		_ = old.Close()
	}
	// If any admin viewers are already subscribed to this device's telemetry, request live cadence.
	if m.telemetry != nil && m.telemetry.SubscriberCount(agent.DeviceID) > 0 {
		_ = agent.Send(agentproto.Frame{
			Type:       agentproto.FrameTelemetrySubscribe,
			IntervalMs: 2000,
		})
	}
}

func (m *Manager) unregisterAgent(agent *AgentConn) {
	m.mu.Lock()
	wasActive := false
	if m.agents != nil && m.agents[agent.DeviceID] == agent {
		delete(m.agents, agent.DeviceID)
		wasActive = true
		if m.disconnectedAt == nil {
			m.disconnectedAt = make(map[uint64]time.Time)
		}
		m.disconnectedAt[agent.DeviceID] = time.Now()
	}
	// Fail any pending RPCs for this agent immediately.
	if wasActive {
		for reqID, pending := range m.pendingRPC {
			if pending.deviceID == agent.DeviceID {
				delete(m.pendingRPC, reqID)
				close(pending.ch)
			}
		}
	}
	m.mu.Unlock()
	if wasActive {
		if m.telemetry != nil {
			m.telemetry.BroadcastOffline(agent.DeviceID)
		}
		m.notifyDeviceStreamsClosed(agent.DeviceID, "device disconnected")
		m.closeDeviceSSH(agent.DeviceID)
	}
}

// WasExplicitlyDisconnectedSince reports whether the device cleanly disconnected
// after the recorded DB heartbeat, preventing a 90s false-online grace window.
func (m *Manager) WasExplicitlyDisconnectedSince(deviceID uint64, heartbeat *time.Time) bool {
	if m == nil {
		return false
	}
	m.mu.RLock()
	ts, ok := m.disconnectedAt[deviceID]
	m.mu.RUnlock()
	if !ok {
		return false
	}
	if heartbeat == nil {
		return true
	}
	return !ts.Before(*heartbeat)
}

func (m *Manager) getAgent(deviceID uint64) *AgentConn {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.agents == nil {
		return nil
	}
	return m.agents[deviceID]
}

// HasAgentChannel reports whether a device has an active multiplexed WebSocket channel.
func (m *Manager) HasAgentChannel(deviceID uint64) bool {
	return m.getAgent(deviceID) != nil
}

// SendFrame sends a fire-and-forget frame to a connected device agent.
func (m *Manager) SendFrame(deviceID uint64, frame agentproto.Frame) error {
	agent := m.getAgent(deviceID)
	if agent == nil {
		return ErrDeviceOffline
	}
	return agent.Send(frame)
}

type pendingRPC struct {
	deviceID uint64
	ch       chan agentproto.Frame
}

// SendRPC sends a request frame to a connected device agent and waits for its correlated response.
func (m *Manager) SendRPC(ctx context.Context, deviceID uint64, req agentproto.Frame) (agentproto.Frame, error) {
	agent := m.getAgent(deviceID)
	if agent == nil {
		return agentproto.Frame{}, ErrDeviceOffline
	}
	if req.RequestID == "" {
		req.RequestID = newRequestID()
	}
	ch := make(chan agentproto.Frame, 1)
	m.mu.Lock()
	if m.pendingRPC == nil {
		m.pendingRPC = make(map[string]*pendingRPC)
	}
	m.pendingRPC[req.RequestID] = &pendingRPC{deviceID: deviceID, ch: ch}
	m.mu.Unlock()

	defer func() {
		m.mu.Lock()
		delete(m.pendingRPC, req.RequestID)
		m.mu.Unlock()
	}()

	if err := agent.Send(req); err != nil {
		return agentproto.Frame{}, err
	}

	select {
	case resp, ok := <-ch:
		if !ok {
			return agentproto.Frame{}, ErrDeviceOffline
		}
		return resp, nil
	case <-ctx.Done():
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return agentproto.Frame{}, ErrRPCTimeout
		}
		return agentproto.Frame{}, ctx.Err()
	}
}

func (m *Manager) resolveRPC(frame agentproto.Frame) bool {
	if frame.RequestID == "" {
		return false
	}
	m.mu.Lock()
	p, ok := m.pendingRPC[frame.RequestID]
	if ok {
		delete(m.pendingRPC, frame.RequestID)
	}
	m.mu.Unlock()
	if !ok {
		return false
	}
	select {
	case p.ch <- frame:
	default:
	}
	return true
}

// HandleDeviceChannelWS accepts persistent authenticated WebSocket connections from enrolled device agents.
func (m *Manager) HandleDeviceChannelWS(authFn DeviceAuthenticator, onHeartbeat DeviceHeartbeatHook) gin.HandlerFunc {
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
		ws.SetReadLimit(16 << 20) // 16 MiB max frame (desktop frames / file chunks)
		scheme := "http"
		if c.Request.TLS != nil || strings.EqualFold(c.GetHeader("X-Forwarded-Proto"), "https") {
			scheme = "https"
		}
		host := strings.TrimSpace(c.GetHeader("X-Forwarded-Host"))
		if host == "" {
			host = strings.TrimSpace(c.Request.Host)
		}
		agentBaseURL := ""
		if host != "" {
			agentBaseURL = scheme + "://" + host
		}
		m.serveAgentConnectionWithBaseURL(c.Request.Context(), deviceID, deviceUUID, &wsTransport{ws: ws}, agentBaseURL, onHeartbeat)
	}
}

// AgentBaseURL returns the HTTP(S) base URL through which the specified device connected (if known).
func (m *Manager) AgentBaseURL(deviceID uint64) string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if a := m.agents[deviceID]; a != nil {
		return a.BaseURL
	}
	return ""
}

func (m *Manager) serveAgentConnection(
	ctx context.Context,
	deviceID uint64,
	deviceUUID string,
	tr DeviceTransport,
	onHeartbeat DeviceHeartbeatHook,
) {
	m.serveAgentConnectionWithBaseURL(ctx, deviceID, deviceUUID, tr, "", onHeartbeat)
}

func (m *Manager) serveAgentConnectionWithBaseURL(
	ctx context.Context,
	deviceID uint64,
	deviceUUID string,
	tr DeviceTransport,
	baseURL string,
	onHeartbeat DeviceHeartbeatHook,
) {
	now := time.Now()
	agent := &AgentConn{
		DeviceID:    deviceID,
		DeviceUUID:  deviceUUID,
		BaseURL:     baseURL,
		transport:   tr,
		connectedAt: now,
		lastSeenAt:  now,
	}
	m.registerAgent(agent)
	defer func() {
		m.unregisterAgent(agent)
		_ = agent.Close()
	}()

	if onHeartbeat != nil {
		onHeartbeat(ctx, deviceID, nil)
	}
	m.mu.RLock()
	onOnline := m.onAgentOnline
	m.mu.RUnlock()
	if onOnline != nil {
		go onOnline(context.Background(), deviceID)
	}
	slog.Info("device agent channel connected", "deviceId", deviceID, "uuid", deviceUUID, "transport", tr.Kind(), "remote", tr.RemoteAddr())

	lastDBTouch := now
	for {
		frame, err := tr.ReadFrame(90 * time.Second)
		if err != nil {
			slog.Info("device agent channel disconnected", "deviceId", deviceID, "transport", tr.Kind(), "error", err)
			return
		}
		now = time.Now()
		agent.lastSeenAt = now

		switch frame.Type {
		case agentproto.FramePing:
			_ = agent.Send(agentproto.Frame{Type: agentproto.FramePong})
			if onHeartbeat != nil && now.Sub(lastDBTouch) >= 20*time.Second {
				lastDBTouch = now
				onHeartbeat(context.Background(), deviceID, nil)
			}
		case agentproto.FramePong:
			// keepalive ack
		case agentproto.FrameTelemetryProfile:
			var prof agentproto.HostProfile
			if len(frame.Payload) > 0 && json.Unmarshal(frame.Payload, &prof) == nil {
				if m.telemetry != nil {
					m.telemetry.UpdateProfile(deviceID, &prof)
				}
				if onHeartbeat != nil {
					lastDBTouch = now
					onHeartbeat(context.Background(), deviceID, &prof)
				}
			}
		case agentproto.FrameTelemetryMetrics:
			var met agentproto.HostMetrics
			if len(frame.Payload) > 0 && json.Unmarshal(frame.Payload, &met) == nil {
				if m.telemetry != nil {
					m.telemetry.UpdateMetrics(deviceID, &met)
				}
				if onHeartbeat != nil && now.Sub(lastDBTouch) >= 15*time.Second {
					lastDBTouch = now
					onHeartbeat(context.Background(), deviceID, nil)
				}
			}
		case agentproto.FrameTelemetryInspectRes, agentproto.FramePowerCommandRes, agentproto.FrameFileRes, agentproto.FrameExecCommandRes, agentproto.FrameCollectInventoryRes, agentproto.FrameSetWallpaperRes, agentproto.FrameGetWallpaperRes, agentproto.FrameClientUninstallRes, agentproto.FrameCuaRes, agentproto.FrameNetworkRes, agentproto.FramePlatformRes:
			m.resolveRPC(frame)
		case agentproto.FrameTermOutput, agentproto.FrameTermExit, agentproto.FrameDesktopFrame, agentproto.FrameDesktopClosed, agentproto.FrameDesktopClipboard:
			m.routeStreamFrame(frame)
		case agentproto.FrameSSHData, agentproto.FrameSSHStderr, agentproto.FrameSSHExit, agentproto.FrameSSHClose,
			agentproto.FrameTCPOpen, agentproto.FrameTCPFail, agentproto.FrameTCPData, agentproto.FrameTCPClose,
			agentproto.FrameTCPListenOK, agentproto.FrameTCPAccept:
			m.handleSSHAgentFrame(deviceID, frame)
		case agentproto.FrameChatSend, agentproto.FrameChatAck, agentproto.FrameSupportRequest, agentproto.FrameSupportCancel, agentproto.FrameTamperAlert, agentproto.FramePeripheralPolicyAck, agentproto.FramePeripheralEvent:
			m.mu.RLock()
			handler := m.onAgentMessage
			m.mu.RUnlock()
			if handler != nil {
				go handler(context.Background(), deviceID, frame)
			}
		case agentproto.FrameClientUpdateRes:
			slog.Info("device client update status", "deviceId", deviceID, "payload", string(frame.Payload))
		}
	}
}

// Stream forwarding hooks for terminal & desktop WebSocket sessions.
type streamSink struct {
	deviceID uint64
	kind     SessionKind
	ch       chan agentproto.Frame
}

func (m *Manager) registerStreamSink(sessionID string, deviceID uint64, kind SessionKind) chan agentproto.Frame {
	ch := make(chan agentproto.Frame, 64)
	m.mu.Lock()
	if m.streams == nil {
		m.streams = make(map[string]*streamSink)
	}
	m.streams[sessionID] = &streamSink{deviceID: deviceID, kind: kind, ch: ch}
	m.mu.Unlock()
	return ch
}

func (m *Manager) unregisterStreamSink(sessionID string) {
	m.mu.Lock()
	if m.streams != nil {
		delete(m.streams, sessionID)
	}
	m.mu.Unlock()
}

func (m *Manager) routeStreamFrame(frame agentproto.Frame) {
	if frame.SessionID == "" {
		return
	}
	m.mu.RLock()
	sink := m.streams[frame.SessionID]
	m.mu.RUnlock()
	if sink == nil {
		return
	}
	select {
	case sink.ch <- frame:
	default:
		// Drop oldest desktop/terminal frame if browser is too slow to avoid blocking the agent read loop.
		if frame.Type == agentproto.FrameDesktopFrame {
			select {
			case <-sink.ch:
			default:
			}
			select {
			case sink.ch <- frame:
			default:
			}
		}
	}
}

func (m *Manager) notifyDeviceStreamsClosed(deviceID uint64, reason string) {
	m.mu.RLock()
	var targets []*streamSink
	var ids []string
	for sid, sink := range m.streams {
		if sink.deviceID == deviceID {
			targets = append(targets, sink)
			ids = append(ids, sid)
		}
	}
	m.mu.RUnlock()
	for i, sink := range targets {
		closeType := agentproto.FrameTermExit
		if sink.kind == SessionDesktop {
			closeType = agentproto.FrameDesktopClosed
		}
		select {
		case sink.ch <- agentproto.Frame{
			Type:      closeType,
			SessionID: ids[i],
			Error:     reason,
		}:
		default:
		}
	}
}
