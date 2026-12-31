package tunnel

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math/big"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	jwtpkg "auroraops/internal/pkg/jwt"
	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
	"github.com/quic-go/quic-go"
)

const (
	AirhandALPN = "auroraops-airhand-v1"

	// Airhand 9-byte session stream header: [session_id u64 LE][lane u8]
	airhandHeaderLen      = 9
	airhandLaneControl    = 0
	airhandLaneBulk       = 1
	airhandLaneVideoStart = 2
	airhandMaxVideoLanes  = 4 // lanes 2..5

	// Airhand 9-byte datagram header: [session_id u64 LE][kind u8]
	airhandDatagramAudio   = 0
	airhandDatagramControl = 1

	// Fallback WS mux frame types: [1B type][8B session_id u64 LE][payload]
	airhandWSOpen         = 1
	airhandWSControlText  = 2
	airhandWSMediaBinary  = 3
	airhandWSClose        = 4
	airhandWSDatagramCtrl = 5
	airhandWSDatagramAud  = 6

	airhandMaxSignalBytes  = 64 * 1024
	airhandMaxControlBytes = 2 * 1024 * 1024
	airhandMaxVideoBytes   = 8 * 1024 * 1024
	airhandMaxQueueBytes   = 16 * 1024 * 1024
)

// AirhandQUICStatus reports live runtime state of the independent UDP 4433 QUIC listener.
type AirhandQUICStatus struct {
	Running          bool   `json:"running"`
	Address          string `json:"address"`
	Fingerprint      string `json:"fingerprint"`
	ConnectedDevices int    `json:"connectedDevices"`
}

type airhandMsg struct {
	msgType int // websocket.TextMessage or websocket.BinaryMessage
	data    []byte
}

type airhandBrowserStream struct {
	id       uint64
	msgs     chan airhandMsg
	mu       sync.Mutex
	buffered int
	closed   chan struct{}
	once     sync.Once

	// For QUIC peer: persistent server->host control uni stream for this session.
	ctrlMu     sync.Mutex
	ctrlStream *quic.SendStream
}

func newAirhandBrowserStream(id uint64) *airhandBrowserStream {
	return &airhandBrowserStream{
		id:     id,
		msgs:   make(chan airhandMsg, 192),
		closed: make(chan struct{}),
	}
}

func (s *airhandBrowserStream) enqueue(msgType int, payload []byte) bool {
	s.mu.Lock()
	select {
	case <-s.closed:
		s.mu.Unlock()
		return false
	default:
	}
	if s.buffered+len(payload) > airhandMaxQueueBytes && msgType == websocket.BinaryMessage {
		// Drop oldest binary video frames on backpressure while preserving control text messages.
		var keptText []airhandMsg
		for s.buffered+len(payload) > airhandMaxQueueBytes {
			select {
			case old := <-s.msgs:
				s.buffered -= len(old.data)
				if old.msgType == websocket.TextMessage {
					keptText = append(keptText, old)
				}
			default:
				goto restored
			}
		}
	restored:
		for _, tm := range keptText {
			select {
			case s.msgs <- tm:
				s.buffered += len(tm.data)
			default:
			}
		}
	}
	cp := append([]byte(nil), payload...)
	s.buffered += len(cp)
	select {
	case s.msgs <- airhandMsg{msgType: msgType, data: cp}:
		s.mu.Unlock()
		return true
	case <-s.closed:
		s.buffered -= len(cp)
		s.mu.Unlock()
		return false
	default:
		// Queue full: drop oldest binary frame to make room for latest frame (Airhand skip-to-latest).
		if msgType == websocket.BinaryMessage {
			select {
			case old := <-s.msgs:
				s.buffered -= len(old.data)
			default:
			}
			select {
			case s.msgs <- airhandMsg{msgType: msgType, data: cp}:
				s.mu.Unlock()
				return true
			default:
			}
		}
		s.buffered -= len(cp)
		s.mu.Unlock()
		return false
	}
}

func (s *airhandBrowserStream) close() {
	s.once.Do(func() {
		close(s.closed)
		s.ctrlMu.Lock()
		if s.ctrlStream != nil {
			_ = s.ctrlStream.Close()
			s.ctrlStream = nil
		}
		s.ctrlMu.Unlock()
		s.mu.Lock()
		close(s.msgs)
		s.mu.Unlock()
	})
}

type airhandPeer interface {
	TransportName() string
	Codecs() []string
	AudioSupported() bool
	OpenSession(ctx context.Context) (*airhandBrowserStream, error)
	SendControl(stream *airhandBrowserStream, text []byte) error
	SendDatagram(stream *airhandBrowserStream, kind byte, payload []byte) error
	CloseSession(streamID uint64)
	Close()
}

// ---------- QUIC UDP 4433 Peer ----------

type airhandQUICPeer struct {
	deviceID uint64
	conn     *quic.Conn
	sig      *quic.Stream
	sigMu    sync.Mutex
	codecs   []string
	audio    bool

	mu      sync.RWMutex
	streams map[uint64]*airhandBrowserStream
	nextID  atomic.Uint64
	closed  chan struct{}
	once    sync.Once
}

func newAirhandQUICPeer(deviceID uint64, conn *quic.Conn, sig *quic.Stream, codecs []string, audio bool) *airhandQUICPeer {
	if len(codecs) == 0 {
		codecs = []string{"h264"}
	}
	return &airhandQUICPeer{
		deviceID: deviceID,
		conn:     conn,
		sig:      sig,
		codecs:   codecs,
		audio:    audio,
		streams:  make(map[uint64]*airhandBrowserStream),
		closed:   make(chan struct{}),
	}
}

func (p *airhandQUICPeer) TransportName() string { return "quic" }
func (p *airhandQUICPeer) Codecs() []string      { return append([]string(nil), p.codecs...) }
func (p *airhandQUICPeer) AudioSupported() bool  { return p.audio }

func (p *airhandQUICPeer) writeSignal(msg any) error {
	raw, err := json.Marshal(msg)
	if err != nil {
		return err
	}
	p.sigMu.Lock()
	defer p.sigMu.Unlock()
	return writeLenPrefixed(p.sig, raw)
}

func (p *airhandQUICPeer) OpenSession(ctx context.Context) (*airhandBrowserStream, error) {
	sid := p.nextID.Add(1)
	st := newAirhandBrowserStream(sid)
	p.mu.Lock()
	select {
	case <-p.closed:
		p.mu.Unlock()
		return nil, errors.New("airhand quic peer closed")
	default:
		p.streams[sid] = st
	}
	p.mu.Unlock()

	if err := p.writeSignal(map[string]any{
		"type":      "open",
		"sessionId": sid,
	}); err != nil {
		p.CloseSession(sid)
		return nil, err
	}

	// Open persistent server->host control unidirectional stream prefixed with 9-byte SessionHeader.
	uni, err := p.conn.OpenUniStreamSync(ctx)
	if err != nil {
		p.CloseSession(sid)
		return nil, fmt.Errorf("open quic control uni stream: %w", err)
	}
	var hdr [airhandHeaderLen]byte
	binary.LittleEndian.PutUint64(hdr[:8], sid)
	hdr[8] = airhandLaneControl
	if _, err := uni.Write(hdr[:]); err != nil {
		_ = uni.Close()
		p.CloseSession(sid)
		return nil, fmt.Errorf("write quic control header: %w", err)
	}
	st.ctrlMu.Lock()
	st.ctrlStream = uni
	st.ctrlMu.Unlock()
	return st, nil
}

func (p *airhandQUICPeer) SendControl(st *airhandBrowserStream, text []byte) error {
	st.ctrlMu.Lock()
	defer st.ctrlMu.Unlock()
	if st.ctrlStream == nil {
		return errors.New("quic control stream closed")
	}
	return writeLenPrefixed(st.ctrlStream, text)
}

func (p *airhandQUICPeer) SendDatagram(st *airhandBrowserStream, kind byte, payload []byte) error {
	buf := make([]byte, airhandHeaderLen+len(payload))
	binary.LittleEndian.PutUint64(buf[:8], st.id)
	buf[8] = kind
	copy(buf[airhandHeaderLen:], payload)
	return p.conn.SendDatagram(buf)
}

func (p *airhandQUICPeer) CloseSession(sid uint64) {
	p.mu.Lock()
	st := p.streams[sid]
	delete(p.streams, sid)
	p.mu.Unlock()
	if st != nil {
		st.close()
	}
	_ = p.writeSignal(map[string]any{
		"type":      "close",
		"sessionId": sid,
	})
}

func (p *airhandQUICPeer) getStream(sid uint64) *airhandBrowserStream {
	p.mu.RLock()
	st := p.streams[sid]
	p.mu.RUnlock()
	return st
}

func (p *airhandQUICPeer) Close() {
	p.once.Do(func() {
		close(p.closed)
		p.mu.Lock()
		for sid, st := range p.streams {
			st.close()
			delete(p.streams, sid)
		}
		p.mu.Unlock()
		_ = p.conn.CloseWithError(0, "closed")
	})
}

func (p *airhandQUICPeer) serveLoops(ctx context.Context) {
	defer p.Close()

	// 1. Accept incoming unidirectional streams (Control=0, Bulk=1, Video(stream)=2..5).
	go func() {
		for {
			uni, err := p.conn.AcceptUniStream(ctx)
			if err != nil {
				p.Close()
				return
			}
			go p.handleUniStream(uni)
		}
	}()

	// 2. Receive incoming QUIC datagrams (Audio=0, Control=1).
	go func() {
		for {
			dgram, err := p.conn.ReceiveDatagram(ctx)
			if err != nil {
				p.Close()
				return
			}
			if len(dgram) <= airhandHeaderLen {
				continue
			}
			sid := binary.LittleEndian.Uint64(dgram[:8])
			kind := dgram[8]
			st := p.getStream(sid)
			if st == nil {
				continue
			}
			payload := dgram[airhandHeaderLen:]
			switch kind {
			case airhandDatagramAudio, airhandDatagramControl:
				st.enqueue(websocket.BinaryMessage, payload)
			}
		}
	}()

	// 3. Read signaling stream until EOF/error (handles host-initiated session close / keepalive).
	for {
		raw, err := readLenPrefixed(p.sig, airhandMaxSignalBytes)
		if err != nil {
			return
		}
		var sig struct {
			Type      string `json:"type"`
			SessionID uint64 `json:"sessionId"`
		}
		if json.Unmarshal(raw, &sig) == nil && sig.Type == "close" && sig.SessionID > 0 {
			p.mu.Lock()
			st := p.streams[sig.SessionID]
			delete(p.streams, sig.SessionID)
			p.mu.Unlock()
			if st != nil {
				st.close()
			}
		}
	}
}

func (p *airhandQUICPeer) handleUniStream(uni *quic.ReceiveStream) {
	var hdr [airhandHeaderLen]byte
	if _, err := io.ReadFull(uni, hdr[:]); err != nil {
		return
	}
	sid := binary.LittleEndian.Uint64(hdr[:8])
	lane := hdr[8]
	st := p.getStream(sid)
	if st == nil {
		return
	}

	switch {
	case lane == airhandLaneControl:
		// Persistent control stream: length-prefixed JSON text messages.
		for {
			payload, err := readLenPrefixed(uni, airhandMaxControlBytes)
			if err != nil {
				return
			}
			if !st.enqueue(websocket.TextMessage, payload) {
				return
			}
		}
	case lane == airhandLaneBulk:
		// Persistent bulk stream: length-prefixed binary media packets (e.g. cursor RGBA) or JSON.
		for {
			payload, err := readLenPrefixed(uni, airhandMaxControlBytes)
			if err != nil {
				return
			}
			msgType := websocket.BinaryMessage
			if len(payload) > 0 && payload[0] == '{' {
				msgType = websocket.TextMessage
			}
			if !st.enqueue(msgType, payload) {
				return
			}
		}
	case lane >= airhandLaneVideoStart && lane < airhandLaneVideoStart+airhandMaxVideoLanes:
		// Per-frame video stream (Airhand v10 model: one QUIC uni stream per video frame, zero HOL blocking).
		for {
			payload, err := readLenPrefixed(uni, airhandMaxVideoBytes)
			if err != nil {
				return
			}
			if !st.enqueue(websocket.BinaryMessage, payload) {
				return
			}
		}
	}
}

// ---------- Fallback WebSocket Airhand Peer (when UDP 4433 is blocked) ----------

type airhandWSPeer struct {
	deviceID uint64
	ws       *websocket.Conn
	codecs   []string
	audio    bool
	sendCh   chan []byte

	mu      sync.RWMutex
	streams map[uint64]*airhandBrowserStream
	nextID  atomic.Uint64
	closed  chan struct{}
	once    sync.Once
}

func newAirhandWSPeer(deviceID uint64, ws *websocket.Conn, codecs []string, audio bool) *airhandWSPeer {
	if len(codecs) == 0 {
		codecs = []string{"h264"}
	}
	return &airhandWSPeer{
		deviceID: deviceID,
		ws:       ws,
		codecs:   codecs,
		audio:    audio,
		sendCh:   make(chan []byte, 256),
		streams:  make(map[uint64]*airhandBrowserStream),
		closed:   make(chan struct{}),
	}
}

func (p *airhandWSPeer) TransportName() string { return "ws" }
func (p *airhandWSPeer) Codecs() []string      { return append([]string(nil), p.codecs...) }
func (p *airhandWSPeer) AudioSupported() bool  { return p.audio }

func (p *airhandWSPeer) sendFrame(frameType byte, sid uint64, payload []byte) error {
	buf := make([]byte, 9+len(payload))
	buf[0] = frameType
	binary.LittleEndian.PutUint64(buf[1:9], sid)
	copy(buf[9:], payload)
	select {
	case p.sendCh <- buf:
		return nil
	case <-p.closed:
		return errors.New("airhand ws peer closed")
	default:
		return errors.New("airhand ws peer send queue full")
	}
}

func (p *airhandWSPeer) OpenSession(_ context.Context) (*airhandBrowserStream, error) {
	sid := p.nextID.Add(1)
	st := newAirhandBrowserStream(sid)
	p.mu.Lock()
	select {
	case <-p.closed:
		p.mu.Unlock()
		return nil, errors.New("airhand ws peer closed")
	default:
		p.streams[sid] = st
	}
	p.mu.Unlock()
	if err := p.sendFrame(airhandWSOpen, sid, nil); err != nil {
		p.CloseSession(sid)
		return nil, err
	}
	return st, nil
}

func (p *airhandWSPeer) SendControl(st *airhandBrowserStream, text []byte) error {
	return p.sendFrame(airhandWSControlText, st.id, text)
}

func (p *airhandWSPeer) SendDatagram(st *airhandBrowserStream, kind byte, payload []byte) error {
	ft := byte(airhandWSDatagramCtrl)
	if kind == airhandDatagramAudio {
		ft = airhandWSDatagramAud
	}
	return p.sendFrame(ft, st.id, payload)
}

func (p *airhandWSPeer) CloseSession(sid uint64) {
	p.mu.Lock()
	st := p.streams[sid]
	delete(p.streams, sid)
	p.mu.Unlock()
	if st != nil {
		st.close()
	}
	_ = p.sendFrame(airhandWSClose, sid, nil)
}

func (p *airhandWSPeer) Close() {
	p.once.Do(func() {
		close(p.closed)
		p.mu.Lock()
		for sid, st := range p.streams {
			st.close()
			delete(p.streams, sid)
		}
		p.mu.Unlock()
		_ = p.ws.Close()
	})
}

func (p *airhandWSPeer) writeLoop() {
	ticker := time.NewTicker(20 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-p.closed:
			return
		case raw := <-p.sendCh:
			_ = p.ws.SetWriteDeadline(time.Now().Add(15 * time.Second))
			if err := p.ws.WriteMessage(websocket.BinaryMessage, raw); err != nil {
				p.Close()
				return
			}
		case <-ticker.C:
			_ = p.ws.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if err := p.ws.WriteMessage(websocket.PingMessage, nil); err != nil {
				p.Close()
				return
			}
		}
	}
}

func (p *airhandWSPeer) readLoop() {
	defer p.Close()
	p.ws.SetReadLimit(airhandMaxVideoBytes + 64)
	_ = p.ws.SetReadDeadline(time.Now().Add(60 * time.Second))
	p.ws.SetPongHandler(func(string) error {
		return p.ws.SetReadDeadline(time.Now().Add(60 * time.Second))
	})
	p.ws.SetPingHandler(func(appData string) error {
		_ = p.ws.SetReadDeadline(time.Now().Add(60 * time.Second))
		return p.ws.WriteControl(websocket.PongMessage, []byte(appData), time.Now().Add(10*time.Second))
	})
	for {
		mt, data, err := p.ws.ReadMessage()
		if err != nil {
			return
		}
		_ = p.ws.SetReadDeadline(time.Now().Add(60 * time.Second))
		if mt != websocket.BinaryMessage || len(data) < 9 {
			continue
		}
		ft := data[0]
		sid := binary.LittleEndian.Uint64(data[1:9])
		payload := data[9:]
		p.mu.RLock()
		st := p.streams[sid]
		p.mu.RUnlock()
		if st == nil {
			continue
		}
		switch ft {
		case airhandWSControlText:
			st.enqueue(websocket.TextMessage, payload)
		case airhandWSMediaBinary, airhandWSDatagramCtrl, airhandWSDatagramAud:
			st.enqueue(websocket.BinaryMessage, payload)
		case airhandWSClose:
			p.mu.Lock()
			delete(p.streams, sid)
			p.mu.Unlock()
			st.close()
		}
	}
}

// ---------- Manager Integration & Independent UDP 4433 Listener ----------

func (m *Manager) HasAirhandQUIC(deviceID uint64) bool {
	m.mu.RLock()
	defer m.mu.RUnlock()
	_, ok := m.airhandQUIC[deviceID]
	return ok
}

func (m *Manager) HasAirhandWS(deviceID uint64) bool {
	m.mu.RLock()
	defer m.mu.RUnlock()
	_, ok := m.airhandWS[deviceID]
	return ok
}

func (m *Manager) HasAirhandDesktopTunnel(deviceID uint64) bool {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.airhandQUIC[deviceID] != nil || m.airhandWS[deviceID] != nil
}

func (m *Manager) AirhandTransportForDevice(deviceID uint64, preferred string) string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return selectAirhandTransport(preferred, m.airhandQUIC[deviceID] != nil, m.airhandWS[deviceID] != nil)
}

func (m *Manager) AirhandQUICStatus() AirhandQUICStatus {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return AirhandQUICStatus{
		Running:          m.quicRunning,
		Address:          m.quicAddr,
		Fingerprint:      m.quicFingerprint,
		ConnectedDevices: len(m.airhandQUIC),
	}
}

func (m *Manager) getAirhandPeer(deviceID uint64, preferred string) airhandPeer {
	m.mu.RLock()
	defer m.mu.RUnlock()
	q := m.airhandQUIC[deviceID]
	w := m.airhandWS[deviceID]
	switch selectAirhandTransport(preferred, q != nil, w != nil) {
	case "quic":
		return q
	case "ws":
		return w
	}
	return nil
}

// CloseAllAirhandQUIC gracefully closes every connected Airhand QUIC host so
// clients immediately receive QUIC CONNECTION_CLOSE and reconnect quickly on restart.
func (m *Manager) CloseAllAirhandQUIC() {
	m.mu.Lock()
	peers := make([]*airhandQUICPeer, 0, len(m.airhandQUIC))
	for id, p := range m.airhandQUIC {
		peers = append(peers, p)
		delete(m.airhandQUIC, id)
	}
	m.mu.Unlock()
	for _, p := range peers {
		p.Close()
	}
}

// ServeAirhandQUIC runs the independent UDP 4433 QUIC listener for Airhand remote desktop hosts.
func (m *Manager) ServeAirhandQUIC(
	ctx context.Context,
	addr string,
	certDir string,
	authDevice func(ctx context.Context, deviceUUID, credential string) (uint64, error),
) error {
	tlsCfg, fp, err := loadOrCreateQUICTLSConfig(certDir)
	if err != nil {
		return fmt.Errorf("init airhand quic tls: %w", err)
	}
	quicCfg := &quic.Config{
		EnableDatagrams:       true,
		KeepAlivePeriod:       5 * time.Second,
		MaxIdleTimeout:        15 * time.Second,
		MaxIncomingUniStreams: 512,
		MaxIncomingStreams:    64,
	}
	ln, err := quic.ListenAddr(addr, tlsCfg, quicCfg)
	if err != nil {
		return fmt.Errorf("listen airhand quic %s: %w", addr, err)
	}
	defer func() {
		_ = ln.Close()
		m.mu.Lock()
		m.quicRunning = false
		m.mu.Unlock()
	}()

	actualAddr := ln.Addr().String()
	m.mu.Lock()
	m.quicRunning = true
	m.quicAddr = actualAddr
	m.quicFingerprint = fp
	m.mu.Unlock()

	slog.Info("AuroraOps Airhand QUIC server listening", "addr", actualAddr, "fingerprint", fp)

	go func() {
		<-ctx.Done()
		m.CloseAllAirhandQUIC()
		_ = ln.Close()
	}()

	for {
		conn, err := ln.Accept(ctx)
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			slog.Warn("airhand quic accept error", "error", err)
			continue
		}
		go m.handleAirhandQUICConn(ctx, conn, authDevice)
	}
}

func (m *Manager) handleAirhandQUICConn(
	ctx context.Context,
	conn *quic.Conn,
	authDevice func(ctx context.Context, deviceUUID, credential string) (uint64, error),
) {
	authCtx, cancel := context.WithTimeout(ctx, 12*time.Second)
	sig, err := conn.AcceptStream(authCtx)
	cancel()
	if err != nil {
		_ = conn.CloseWithError(1, "missing signaling stream")
		return
	}
	_ = sig.SetReadDeadline(time.Now().Add(10 * time.Second))
	raw, err := readLenPrefixed(sig, airhandMaxSignalBytes)
	_ = sig.SetReadDeadline(time.Time{})
	if err != nil {
		_ = conn.CloseWithError(2, "invalid auth frame")
		return
	}
	var authReq struct {
		Type       string   `json:"type"`
		DeviceUUID string   `json:"deviceUuid"`
		Credential string   `json:"credential"`
		Codecs     []string `json:"codecs"`
		Audio      bool     `json:"audio"`
		Version    string   `json:"version"`
	}
	if err := json.Unmarshal(raw, &authReq); err != nil || authReq.Type != "auth" {
		_ = writeLenPrefixed(sig, []byte(`{"type":"auth_err","error":"invalid auth payload"}`))
		_ = conn.CloseWithError(3, "invalid auth payload")
		return
	}
	deviceID, err := authDevice(ctx, strings.TrimSpace(authReq.DeviceUUID), strings.TrimSpace(authReq.Credential))
	if err != nil || deviceID == 0 {
		_ = writeLenPrefixed(sig, []byte(`{"type":"auth_err","error":"unauthorized"}`))
		_ = conn.CloseWithError(4, "unauthorized")
		return
	}
	ackRaw, _ := json.Marshal(map[string]any{
		"type":     "auth_ok",
		"deviceId": deviceID,
	})
	if err := writeLenPrefixed(sig, ackRaw); err != nil {
		_ = conn.CloseWithError(5, "write auth ack failed")
		return
	}

	peer := newAirhandQUICPeer(deviceID, conn, sig, authReq.Codecs, authReq.Audio)
	m.mu.Lock()
	old := m.airhandQUIC[deviceID]
	m.airhandQUIC[deviceID] = peer
	m.mu.Unlock()
	if old != nil {
		old.Close()
	}

	slog.Info("airhand quic host connected", "deviceId", deviceID, "remote", conn.RemoteAddr().String(), "codecs", authReq.Codecs)
	peer.serveLoops(ctx)

	m.mu.Lock()
	if m.airhandQUIC[deviceID] == peer {
		delete(m.airhandQUIC, deviceID)
	}
	m.mu.Unlock()
	slog.Info("airhand quic host disconnected", "deviceId", deviceID)
}

// HandleAirhandAgentWS accepts fallback WebSocket Airhand tunnels from devices when UDP 4433 is unreachable.
func (m *Manager) HandleAirhandAgentWS(authDevice func(ctx context.Context, deviceUUID, credential string) (uint64, error)) gin.HandlerFunc {
	return func(c *gin.Context) {
		deviceUUID := strings.TrimSpace(c.GetHeader("X-Device-UUID"))
		cred := extractBearerOrQueryToken(c)
		if deviceUUID == "" || cred == "" {
			c.AbortWithStatus(http.StatusUnauthorized)
			return
		}
		deviceID, err := authDevice(c.Request.Context(), deviceUUID, cred)
		if err != nil || deviceID == 0 {
			c.AbortWithStatus(http.StatusUnauthorized)
			return
		}
		codecs := []string{"h264"}
		if rawCodecs := strings.TrimSpace(c.GetHeader("X-Airhand-Codecs")); rawCodecs != "" {
			var parsed []string
			for _, s := range strings.Split(rawCodecs, ",") {
				if v := strings.TrimSpace(s); v != "" {
					parsed = append(parsed, v)
				}
			}
			if len(parsed) > 0 {
				codecs = parsed
			}
		}
		audio := strings.EqualFold(strings.TrimSpace(c.GetHeader("X-Airhand-Audio")), "true") ||
			strings.TrimSpace(c.GetHeader("X-Airhand-Audio")) == "1"

		ws, err := m.upgrader.Upgrade(c.Writer, c.Request, nil)
		if err != nil {
			return
		}
		peer := newAirhandWSPeer(deviceID, ws, codecs, audio)
		m.mu.Lock()
		old := m.airhandWS[deviceID]
		m.airhandWS[deviceID] = peer
		m.mu.Unlock()
		if old != nil {
			old.Close()
		}

		slog.Info("airhand ws fallback host connected", "deviceId", deviceID, "codecs", codecs)
		go peer.writeLoop()
		peer.readLoop()

		m.mu.Lock()
		if m.airhandWS[deviceID] == peer {
			delete(m.airhandWS, deviceID)
		}
		m.mu.Unlock()
		slog.Info("airhand ws fallback host disconnected", "deviceId", deviceID)
	}
}

// HandleAirhandDesktopWS bridges an authenticated admin browser WebSocket to the device's Airhand peer
// (QUIC UDP 4433 preferred, automatic WS fallback).
func (m *Manager) HandleAirhandDesktopWS(
	parseToken func(string) (*jwtpkg.Claims, error),
	checkPrincipal func(ctx context.Context, claims *jwtpkg.Claims) (bool, error),
	allowAudio func(context.Context) bool,
) gin.HandlerFunc {
	return func(c *gin.Context) {
		sessionID := strings.TrimSpace(c.Query("sessionId"))
		transportPref := strings.TrimSpace(c.Query("transport"))
		sess, ok := m.GetSession(sessionID)
		if !ok || sess.Kind != SessionDesktop {
			c.AbortWithStatus(http.StatusNotFound)
			return
		}

		ws, err := m.upgrader.Upgrade(c.Writer, c.Request, nil)
		if err != nil {
			return
		}
		defer ws.Close()

		// Authenticate via header/query or first-frame JWT auth (matching HandleGPUDesktopWS).
		claims, err := m.authenticateDesktopWS(c, ws, parseToken, checkPrincipal)
		if err != nil || claims == nil {
			_ = ws.WriteMessage(websocket.CloseMessage, websocket.FormatCloseMessage(4401, "unauthorized"))
			return
		}
		c.Set("claims", claims)
		if !m.allowDeviceAccess(c, sess.DeviceID) {
			_ = ws.WriteMessage(websocket.CloseMessage, websocket.FormatCloseMessage(4403, "forbidden"))
			return
		}

		peer := m.getAirhandPeer(sess.DeviceID, transportPref)
		if peer == nil {
			_ = ws.WriteJSON(map[string]any{
				"type":    "error",
				"message": "目标设备未建立 Airhand 桌面通道",
			})
			return
		}

		openCtx, cancelOpen := context.WithTimeout(c.Request.Context(), 10*time.Second)
		st, err := peer.OpenSession(openCtx)
		cancelOpen()
		if err != nil {
			_ = ws.WriteJSON(map[string]any{
				"type":    "error",
				"message": "打开 Airhand 会话失败: " + err.Error(),
			})
			return
		}
		defer peer.CloseSession(st.id)

		audioAllowed := peer.AudioSupported() && allowAudio != nil && allowAudio(c.Request.Context())

		// Inform browser immediately of active transport ("quic" vs "ws") and host capabilities.
		_ = ws.WriteJSON(map[string]any{
			"type":      "transport",
			"mode":      peer.TransportName(),
			"codecs":    peer.Codecs(),
			"audio":     audioAllowed,
			"sessionId": st.id,
		})

		done := make(chan struct{})
		// Host -> Browser writer loop
		go func() {
			defer close(done)
			for msg := range st.msgs {
				st.mu.Lock()
				st.buffered -= len(msg.data)
				if st.buffered < 0 {
					st.buffered = 0
				}
				st.mu.Unlock()
				if !audioAllowed && msg.msgType == websocket.BinaryMessage && len(msg.data) > 0 && msg.data[0] == 3 {
					continue
				}
				_ = ws.SetWriteDeadline(time.Now().Add(15 * time.Second))
				if err := ws.WriteMessage(msg.msgType, msg.data); err != nil {
					return
				}
			}
		}()

		// Browser -> Host reader loop
		ws.SetReadLimit(airhandMaxControlBytes)
		for {
			mt, data, err := ws.ReadMessage()
			if err != nil {
				break
			}
			switch mt {
			case websocket.TextMessage:
				if !audioAllowed {
					var control struct {
						Type string `json:"type"`
					}
					if json.Unmarshal(data, &control) == nil && strings.EqualFold(control.Type, "audio") {
						continue
					}
				}
				if err := peer.SendControl(st, data); err != nil {
					return
				}
			case websocket.BinaryMessage:
				if len(data) == 0 {
					continue
				}
				if err := peer.SendDatagram(st, airhandDatagramControl, data); err != nil {
					// If datagram fails transiently, do not tear down the whole session.
					continue
				}
			}
		}
		peer.CloseSession(st.id)
		<-done
	}
}

func (m *Manager) authenticateDesktopWS(
	c *gin.Context,
	ws *websocket.Conn,
	parseToken func(string) (*jwtpkg.Claims, error),
	checkPrincipal func(ctx context.Context, claims *jwtpkg.Claims) (bool, error),
) (*jwtpkg.Claims, error) {
	token := extractBearerOrQueryToken(c)
	if token == "" {
		_ = ws.SetReadDeadline(time.Now().Add(10 * time.Second))
		mt, raw, err := ws.ReadMessage()
		_ = ws.SetReadDeadline(time.Time{})
		if err != nil || mt != websocket.TextMessage {
			return nil, errors.New("missing auth frame")
		}
		var authMsg struct {
			Type  string `json:"type"`
			Token string `json:"token"`
		}
		if err := json.Unmarshal(raw, &authMsg); err != nil || strings.TrimSpace(authMsg.Token) == "" {
			return nil, errors.New("invalid auth frame")
		}
		token = strings.TrimSpace(authMsg.Token)
	}
	claims, err := parseToken(token)
	if err != nil || claims == nil {
		return nil, errors.New("invalid token")
	}
	if checkPrincipal != nil {
		ok, err := checkPrincipal(c.Request.Context(), claims)
		if err != nil || !ok {
			return nil, errors.New("principal inactive")
		}
	}
	return claims, nil
}

func writeLenPrefixed(w io.Writer, payload []byte) error {
	var hdr [4]byte
	binary.LittleEndian.PutUint32(hdr[:], uint32(len(payload)))
	if _, err := w.Write(hdr[:]); err != nil {
		return err
	}
	if len(payload) == 0 {
		return nil
	}
	_, err := w.Write(payload)
	return err
}

func readLenPrefixed(r io.Reader, maxLen int) ([]byte, error) {
	var hdr [4]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return nil, err
	}
	n := int(binary.LittleEndian.Uint32(hdr[:]))
	if n < 0 || n > maxLen {
		return nil, fmt.Errorf("frame too large: %d > %d", n, maxLen)
	}
	if n == 0 {
		return nil, nil
	}
	buf := make([]byte, n)
	if _, err := io.ReadFull(r, buf); err != nil {
		return nil, err
	}
	return buf, nil
}

func loadOrCreateQUICTLSConfig(certDir string) (*tls.Config, string, error) {
	var certPEM, keyPEM []byte
	var certPath, keyPath string
	if strings.TrimSpace(certDir) != "" {
		if err := os.MkdirAll(certDir, 0o700); err == nil {
			certPath = filepath.Join(certDir, "cert.pem")
			keyPath = filepath.Join(certDir, "key.pem")
			cBytes, cErr := os.ReadFile(certPath)
			kBytes, kErr := os.ReadFile(keyPath)
			if cErr == nil && kErr == nil {
				certPEM = cBytes
				keyPEM = kBytes
			}
		}
	}

	if len(certPEM) == 0 || len(keyPEM) == 0 {
		priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
		if err != nil {
			return nil, "", err
		}
		serial, _ := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
		tmpl := x509.Certificate{
			SerialNumber: serial,
			Subject: pkix.Name{
				CommonName:   "AuroraOps Airhand QUIC",
				Organization: []string{"AuroraOps"},
			},
			NotBefore:             time.Now().Add(-time.Hour),
			NotAfter:              time.Now().Add(10 * 365 * 24 * time.Hour),
			KeyUsage:              x509.KeyUsageKeyEncipherment | x509.KeyUsageDigitalSignature,
			ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
			BasicConstraintsValid: true,
			DNSNames:              []string{"localhost", "auroraops"},
			IPAddresses:           []net.IP{net.ParseIP("127.0.0.1"), net.ParseIP("::1")},
		}
		der, err := x509.CreateCertificate(rand.Reader, &tmpl, &tmpl, &priv.PublicKey, priv)
		if err != nil {
			return nil, "", err
		}
		keyDER, err := x509.MarshalECPrivateKey(priv)
		if err != nil {
			return nil, "", err
		}
		certPEM = pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
		keyPEM = pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER})
		if certPath != "" && keyPath != "" {
			_ = os.WriteFile(certPath, certPEM, 0o600)
			_ = os.WriteFile(keyPath, keyPEM, 0o600)
		}
	}

	tlsCert, err := tls.X509KeyPair(certPEM, keyPEM)
	if err != nil {
		return nil, "", err
	}
	var fp string
	if len(tlsCert.Certificate) > 0 {
		sum := sha256.Sum256(tlsCert.Certificate[0])
		fp = hex.EncodeToString(sum[:])
	}
	return &tls.Config{
		Certificates: []tls.Certificate{tlsCert},
		NextProtos:   []string{AirhandALPN},
		MinVersion:   tls.VersionTLS13,
	}, fp, nil
}
