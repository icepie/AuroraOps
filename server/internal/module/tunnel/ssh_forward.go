package tunnel

import (
	"encoding/base64"
	"encoding/json"
	"log/slog"
	"net"
	"strconv"
	"strings"
	"sync"
	"time"

	"auroraops/internal/pkg/agentproto"
	"auroraops/internal/sshlib"

	gossh "golang.org/x/crypto/ssh"
)

type sshForward struct {
	id         string
	deviceID   uint64
	writeCh    chan []byte
	openCh     chan struct{}
	closeCh    chan struct{}
	done       chan struct{}
	openOnce   sync.Once
	closeOnce  sync.Once
	outputOnce sync.Once
	mu         sync.Mutex
	failErr    string
}

func newSSHForward(id string, deviceID uint64) *sshForward {
	return &sshForward{
		id:       id,
		deviceID: deviceID,
		writeCh:  make(chan []byte, 4096),
		openCh:   make(chan struct{}),
		closeCh:  make(chan struct{}, 1),
		done:     make(chan struct{}),
	}
}

func (f *sshForward) markOpen(errText string) {
	f.openOnce.Do(func() {
		f.mu.Lock()
		f.failErr = errText
		f.mu.Unlock()
		close(f.openCh)
	})
}

func (f *sshForward) failError() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.failErr
}

func (f *sshForward) pushData(data []byte) {
	select {
	case <-f.done:
		return
	default:
	}
	defer func() { _ = recover() }()
	select {
	case f.writeCh <- data:
	case <-f.done:
	}
}

func (f *sshForward) signalClose() {
	f.closeOnce.Do(func() {
		select {
		case f.closeCh <- struct{}{}:
		default:
		}
	})
}

func (f *sshForward) closeOutput() {
	f.outputOnce.Do(func() {
		close(f.writeCh)
	})
}

type sshReverseForward struct {
	id       string
	deviceID uint64
	bindAddr string
	bindPort uint32
	sshConn  *gossh.ServerConn
	openCh   chan struct{}
	openOnce sync.Once
	mu       sync.Mutex
	resPort  uint32
	resErr   string
	cancel   func()
}

func (r *sshReverseForward) setResult(port uint32, errText string) {
	r.openOnce.Do(func() {
		r.mu.Lock()
		r.resPort = port
		r.resErr = errText
		r.mu.Unlock()
		close(r.openCh)
	})
}

func (r *sshReverseForward) result() (uint32, string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.resPort, r.resErr
}

// localForwardChannelData matches RFC 4254 Section 7.2.
type localForwardChannelData struct {
	DestAddr   string
	DestPort   uint32
	OriginAddr string
	OriginPort uint32
}

type remoteForwardRequest struct {
	BindAddr string
	BindPort uint32
}

type remoteForwardSuccess struct {
	BindPort uint32
}

type remoteForwardCancelRequest struct {
	BindAddr string
	BindPort uint32
}

type remoteForwardChannelData struct {
	DestAddr   string
	DestPort   uint32
	OriginAddr string
	OriginPort uint32
}

// --- Local port forwarding: -L (direct-tcpip) ---

func (s *SSHServer) handleDirectTCPIP(_ *ssh.Server, _ *gossh.ServerConn, newChan gossh.NewChannel, ctx ssh.Context) {
	rec, ok := s.authenticatedTarget(ctx)
	if !ok {
		_ = newChan.Reject(gossh.ConnectionFailed, "device not connected")
		return
	}
	if !supportsNativeSSH(rec.target.ClientVersion) {
		_ = newChan.Reject(gossh.ConnectionFailed, "port forwarding requires client >= 0.2.8")
		return
	}

	var d localForwardChannelData
	if err := gossh.Unmarshal(newChan.ExtraData(), &d); err != nil {
		_ = newChan.Reject(gossh.ConnectionFailed, "bad forward data")
		return
	}

	deviceID := rec.target.DeviceID
	forwardID := newSSHRandomID()
	fwd := newSSHForward(forwardID, deviceID)
	if !s.mgr.registerSSHForward(fwd) {
		_ = newChan.Reject(gossh.ResourceShortage, "too many active forwards")
		return
	}
	defer s.mgr.unregisterSSHForward(forwardID)

	payload, _ := json.Marshal(map[string]any{
		"host": d.DestAddr,
		"port": int(d.DestPort),
	})
	if err := s.mgr.SendFrame(deviceID, agentproto.Frame{
		Type:      agentproto.FrameTCPConnect,
		SessionID: forwardID,
		Payload:   payload,
	}); err != nil {
		_ = newChan.Reject(gossh.ConnectionFailed, "failed to reach device")
		return
	}

	select {
	case <-fwd.openCh:
		if msg := fwd.failError(); msg != "" {
			_ = newChan.Reject(gossh.ConnectionFailed, msg)
			return
		}
	case <-time.After(10 * time.Second):
		_ = newChan.Reject(gossh.ConnectionFailed, "device TCP connect timeout")
		_ = s.mgr.SendFrame(deviceID, agentproto.Frame{Type: agentproto.FrameTCPClose, SessionID: forwardID})
		return
	case <-ctx.Done():
		_ = s.mgr.SendFrame(deviceID, agentproto.Frame{Type: agentproto.FrameTCPClose, SessionID: forwardID})
		return
	}

	ch, reqs, err := newChan.Accept()
	if err != nil {
		_ = s.mgr.SendFrame(deviceID, agentproto.Frame{Type: agentproto.FrameTCPClose, SessionID: forwardID})
		return
	}
	go gossh.DiscardRequests(reqs)

	var doneOnce sync.Once
	cleanup := func() { doneOnce.Do(func() { close(fwd.done) }) }

	// SSH channel -> device TCP target.
	go func() {
		buf := make([]byte, 32*1024)
		for {
			n, err := ch.Read(buf)
			if n > 0 {
				_ = s.mgr.SendFrame(deviceID, agentproto.Frame{
					Type:      agentproto.FrameTCPData,
					SessionID: forwardID,
					Data:      base64.StdEncoding.EncodeToString(buf[:n]),
				})
			}
			if err != nil {
				_ = s.mgr.SendFrame(deviceID, agentproto.Frame{Type: agentproto.FrameTCPClose, SessionID: forwardID})
				cleanup()
				return
			}
		}
	}()

	// Device TCP target -> SSH channel.
	go func() {
		for data := range fwd.writeCh {
			if _, err := ch.Write(data); err != nil {
				cleanup()
				return
			}
		}
		_ = ch.Close()
		cleanup()
	}()

	go func() {
		<-fwd.closeCh
		fwd.closeOutput()
	}()

	<-fwd.done
	fwd.signalClose()
	fwd.closeOutput()
}

// --- Reverse port forwarding: -R (tcpip-forward) ---

type sshForwardedTCPHandler struct {
	mu       sync.Mutex
	forwards map[string]string // "<deviceId>\x00<addr>" -> listenID
	sshSrv   *SSHServer
	mgr      *Manager
}

func sshReverseKey(deviceID uint64, addr string) string {
	return strconv.FormatUint(deviceID, 10) + "\x00" + addr
}

func (h *sshForwardedTCPHandler) HandleSSHRequest(ctx ssh.Context, _ *ssh.Server, req *gossh.Request) (bool, []byte) {
	h.mu.Lock()
	if h.forwards == nil {
		h.forwards = make(map[string]string)
	}
	h.mu.Unlock()

	rec, ok := h.sshSrv.authenticatedTarget(ctx)
	if !ok || !supportsNativeSSH(rec.target.ClientVersion) {
		return false, []byte{}
	}
	deviceID := rec.target.DeviceID

	switch req.Type {
	case "tcpip-forward":
		var payload remoteForwardRequest
		if err := gossh.Unmarshal(req.Payload, &payload); err != nil {
			return false, []byte{}
		}
		sshConn, ok := ctx.Value(ssh.ContextKeyConn).(*gossh.ServerConn)
		if !ok || sshConn == nil {
			return false, []byte{}
		}
		listenID := newSSHRandomID()
		addr := net.JoinHostPort(payload.BindAddr, strconv.Itoa(int(payload.BindPort)))
		rev := &sshReverseForward{
			id:       listenID,
			deviceID: deviceID,
			bindAddr: payload.BindAddr,
			bindPort: payload.BindPort,
			sshConn:  sshConn,
			openCh:   make(chan struct{}),
			cancel: func() {
				_ = h.mgr.SendFrame(deviceID, agentproto.Frame{
					Type:      agentproto.FrameTCPListenClose,
					SessionID: listenID,
				})
			},
		}
		h.mgr.registerSSHReverseForward(rev)

		framePayload, _ := json.Marshal(map[string]any{
			"host": payload.BindAddr,
			"port": int(payload.BindPort),
		})
		if err := h.mgr.SendFrame(deviceID, agentproto.Frame{
			Type:      agentproto.FrameTCPListen,
			SessionID: listenID,
			Payload:   framePayload,
		}); err != nil {
			h.mgr.unregisterSSHReverseForward(listenID)
			return false, []byte{}
		}

		select {
		case <-rev.openCh:
		case <-time.After(10 * time.Second):
			h.mgr.unregisterSSHReverseForward(listenID)
			_ = h.mgr.SendFrame(deviceID, agentproto.Frame{Type: agentproto.FrameTCPListenClose, SessionID: listenID})
			return false, []byte{}
		case <-ctx.Done():
			h.mgr.unregisterSSHReverseForward(listenID)
			_ = h.mgr.SendFrame(deviceID, agentproto.Frame{Type: agentproto.FrameTCPListenClose, SessionID: listenID})
			return false, []byte{}
		}

		port, errText := rev.result()
		if errText != "" {
			h.mgr.unregisterSSHReverseForward(listenID)
			slog.Warn("ssh fwd -R listen failed on device", "deviceId", deviceID, "addr", addr, "error", errText)
			return false, []byte{}
		}
		rev.bindPort = port
		boundAddr := net.JoinHostPort(payload.BindAddr, strconv.Itoa(int(port)))
		h.mu.Lock()
		h.forwards[sshReverseKey(deviceID, addr)] = listenID
		h.forwards[sshReverseKey(deviceID, boundAddr)] = listenID
		h.mu.Unlock()

		go func() {
			<-ctx.Done()
			h.cancel(deviceID, boundAddr)
		}()

		slog.Info("ssh fwd -R listening on device", "deviceId", deviceID, "addr", boundAddr, "listenId", listenID)
		return true, gossh.Marshal(&remoteForwardSuccess{BindPort: port})

	case "cancel-tcpip-forward":
		var payload remoteForwardCancelRequest
		if err := gossh.Unmarshal(req.Payload, &payload); err != nil {
			return false, []byte{}
		}
		addr := net.JoinHostPort(payload.BindAddr, strconv.Itoa(int(payload.BindPort)))
		h.cancel(deviceID, addr)
		return true, nil

	default:
		return false, nil
	}
}

func (h *sshForwardedTCPHandler) cancel(deviceID uint64, addr string) {
	prefix := strconv.FormatUint(deviceID, 10) + "\x00"
	h.mu.Lock()
	listenID := h.forwards[prefix+addr]
	if listenID != "" {
		for k, id := range h.forwards {
			if id == listenID && strings.HasPrefix(k, prefix) {
				delete(h.forwards, k)
			}
		}
	}
	h.mu.Unlock()
	if listenID == "" {
		return
	}
	if rev := h.mgr.getSSHReverseForward(listenID); rev != nil && rev.cancel != nil {
		rev.cancel()
	}
	h.mgr.unregisterSSHReverseForward(listenID)
}

// --- Manager routing hooks for SSH & TCP forward frames ---

func (m *Manager) registerSSHSession(sess *sshSession) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.sshSessions == nil {
		m.sshSessions = make(map[string]*sshSession)
	}
	count := 0
	for _, existing := range m.sshSessions {
		if existing.deviceID == sess.deviceID {
			count++
		}
	}
	if count >= maxSSHSessionsPerDevice {
		return false
	}
	m.sshSessions[sess.id] = sess
	return true
}

func (m *Manager) unregisterSSHSession(id string) {
	m.mu.Lock()
	if m.sshSessions != nil {
		delete(m.sshSessions, id)
	}
	m.mu.Unlock()
}

func (m *Manager) registerSSHForward(fwd *sshForward) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.sshForwards == nil {
		m.sshForwards = make(map[string]*sshForward)
	}
	count := 0
	for _, existing := range m.sshForwards {
		if existing.deviceID == fwd.deviceID {
			count++
		}
	}
	if count >= maxTCPForwardsPerDevice {
		return false
	}
	m.sshForwards[fwd.id] = fwd
	return true
}

func (m *Manager) unregisterSSHForward(id string) {
	m.mu.Lock()
	if m.sshForwards != nil {
		delete(m.sshForwards, id)
	}
	m.mu.Unlock()
}

func (m *Manager) registerSSHReverseForward(rev *sshReverseForward) {
	m.mu.Lock()
	if m.sshReverse == nil {
		m.sshReverse = make(map[string]*sshReverseForward)
	}
	m.sshReverse[rev.id] = rev
	m.mu.Unlock()
}

func (m *Manager) getSSHReverseForward(id string) *sshReverseForward {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.sshReverse == nil {
		return nil
	}
	return m.sshReverse[id]
}

func (m *Manager) unregisterSSHReverseForward(id string) {
	m.mu.Lock()
	if m.sshReverse != nil {
		delete(m.sshReverse, id)
	}
	m.mu.Unlock()
}

func (m *Manager) closeDeviceSSH(deviceID uint64) {
	m.mu.Lock()
	var sessions []*sshSession
	for id, s := range m.sshSessions {
		if s.deviceID == deviceID {
			sessions = append(sessions, s)
			delete(m.sshSessions, id)
		}
	}
	var forwards []*sshForward
	for id, f := range m.sshForwards {
		if f.deviceID == deviceID {
			forwards = append(forwards, f)
			delete(m.sshForwards, id)
		}
	}
	var reverses []*sshReverseForward
	for id, r := range m.sshReverse {
		if r.deviceID == deviceID {
			reverses = append(reverses, r)
			delete(m.sshReverse, id)
		}
	}
	m.mu.Unlock()

	for _, s := range sessions {
		s.signalClose()
	}
	for _, f := range forwards {
		f.markOpen("device disconnected")
		f.signalClose()
	}
	for _, r := range reverses {
		r.setResult(0, "device disconnected")
	}
}

func (m *Manager) handleSSHAgentFrame(deviceID uint64, frame agentproto.Frame) {
	switch frame.Type {
	case agentproto.FrameSSHData:
		m.mu.RLock()
		sess := m.sshSessions[frame.SessionID]
		m.mu.RUnlock()
		if sess != nil && sess.deviceID == deviceID && frame.Data != "" {
			if raw, err := base64.StdEncoding.DecodeString(frame.Data); err == nil && len(raw) > 0 {
				sess.pushStdout(raw)
			}
		}
	case agentproto.FrameSSHStderr:
		m.mu.RLock()
		sess := m.sshSessions[frame.SessionID]
		m.mu.RUnlock()
		if sess != nil && sess.deviceID == deviceID && frame.Data != "" {
			if raw, err := base64.StdEncoding.DecodeString(frame.Data); err == nil && len(raw) > 0 {
				sess.pushStderr(raw)
			}
		}
	case agentproto.FrameSSHExit:
		m.mu.RLock()
		sess := m.sshSessions[frame.SessionID]
		m.mu.RUnlock()
		if sess != nil && sess.deviceID == deviceID {
			var p struct {
				ExitCode int `json:"exitCode"`
			}
			if len(frame.Payload) > 0 {
				_ = json.Unmarshal(frame.Payload, &p)
			}
			sess.setExit(p.ExitCode)
		}
	case agentproto.FrameSSHClose:
		m.mu.RLock()
		sess := m.sshSessions[frame.SessionID]
		m.mu.RUnlock()
		if sess != nil && sess.deviceID == deviceID {
			sess.signalClose()
		}
	case agentproto.FrameTCPOpen:
		m.mu.RLock()
		fwd := m.sshForwards[frame.SessionID]
		m.mu.RUnlock()
		if fwd != nil && fwd.deviceID == deviceID {
			fwd.markOpen("")
		}
	case agentproto.FrameTCPFail:
		m.mu.RLock()
		fwd := m.sshForwards[frame.SessionID]
		m.mu.RUnlock()
		if fwd != nil && fwd.deviceID == deviceID {
			msg := frame.Error
			if msg == "" {
				msg = "device TCP connect failed"
			}
			fwd.markOpen(msg)
		}
	case agentproto.FrameTCPData:
		m.mu.RLock()
		fwd := m.sshForwards[frame.SessionID]
		m.mu.RUnlock()
		if fwd != nil && fwd.deviceID == deviceID && frame.Data != "" {
			if raw, err := base64.StdEncoding.DecodeString(frame.Data); err == nil && len(raw) > 0 {
				fwd.pushData(raw)
			}
		}
	case agentproto.FrameTCPClose:
		m.mu.RLock()
		fwd := m.sshForwards[frame.SessionID]
		m.mu.RUnlock()
		if fwd != nil && fwd.deviceID == deviceID {
			fwd.signalClose()
		}
	case agentproto.FrameTCPListenOK:
		m.mu.RLock()
		rev := m.sshReverse[frame.SessionID]
		m.mu.RUnlock()
		if rev != nil && rev.deviceID == deviceID {
			var p struct {
				Port  uint32 `json:"port"`
				Error string `json:"error"`
			}
			if len(frame.Payload) > 0 {
				_ = json.Unmarshal(frame.Payload, &p)
			}
			if p.Error == "" && frame.Error != "" {
				p.Error = frame.Error
			}
			rev.setResult(p.Port, p.Error)
		}
	case agentproto.FrameTCPAccept:
		var p struct {
			ListenID   string `json:"listenId"`
			SourceAddr string `json:"sourceAddr"`
		}
		if len(frame.Payload) > 0 {
			_ = json.Unmarshal(frame.Payload, &p)
		}
		rev := m.getSSHReverseForward(p.ListenID)
		if rev == nil || rev.deviceID != deviceID || rev.sshConn == nil {
			_ = m.SendFrame(deviceID, agentproto.Frame{Type: agentproto.FrameTCPClose, SessionID: frame.SessionID})
			return
		}
		go m.bridgeReverseForward(deviceID, rev, frame.SessionID, p.SourceAddr)
	}
}

func (m *Manager) bridgeReverseForward(deviceID uint64, rev *sshReverseForward, forwardID, sourceAddr string) {
	originHost, originPortStr, err := net.SplitHostPort(sourceAddr)
	var originPort uint32
	if err == nil {
		if p, perr := strconv.Atoi(originPortStr); perr == nil && p > 0 {
			originPort = uint32(p)
		}
	} else {
		originHost = "127.0.0.1"
	}

	fwd := newSSHForward(forwardID, deviceID)
	if !m.registerSSHForward(fwd) {
		_ = m.SendFrame(deviceID, agentproto.Frame{Type: agentproto.FrameTCPClose, SessionID: forwardID})
		return
	}
	defer m.unregisterSSHForward(forwardID)

	chData := gossh.Marshal(&remoteForwardChannelData{
		DestAddr:   rev.bindAddr,
		DestPort:   rev.bindPort,
		OriginAddr: originHost,
		OriginPort: originPort,
	})
	ch, reqs, err := rev.sshConn.OpenChannel("forwarded-tcpip", chData)
	if err != nil {
		_ = m.SendFrame(deviceID, agentproto.Frame{Type: agentproto.FrameTCPClose, SessionID: forwardID})
		return
	}
	go gossh.DiscardRequests(reqs)

	var doneOnce sync.Once
	cleanup := func() { doneOnce.Do(func() { close(fwd.done) }) }

	// SSH forwarded-tcpip -> device accepted TCP socket.
	go func() {
		buf := make([]byte, 32*1024)
		for {
			n, err := ch.Read(buf)
			if n > 0 {
				_ = m.SendFrame(deviceID, agentproto.Frame{
					Type:      agentproto.FrameTCPData,
					SessionID: forwardID,
					Data:      base64.StdEncoding.EncodeToString(buf[:n]),
				})
			}
			if err != nil {
				_ = m.SendFrame(deviceID, agentproto.Frame{Type: agentproto.FrameTCPClose, SessionID: forwardID})
				cleanup()
				return
			}
		}
	}()

	// Device accepted TCP socket -> SSH forwarded-tcpip.
	go func() {
		for data := range fwd.writeCh {
			if _, err := ch.Write(data); err != nil {
				cleanup()
				return
			}
		}
		_ = ch.Close()
		cleanup()
	}()

	go func() {
		<-fwd.closeCh
		fwd.closeOutput()
	}()

	<-fwd.done
	fwd.signalClose()
	fwd.closeOutput()
}
