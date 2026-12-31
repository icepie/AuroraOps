package tunnel

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"auroraops/internal/pkg/agentproto"
	"auroraops/internal/sshlib"

	gossh "golang.org/x/crypto/ssh"
)

const (
	maxSSHSessionsPerDevice = 64
	maxTCPForwardsPerDevice = 256
)

// SSHDeviceTarget identifies a resolved AuroraOps device for an SSH connection.
type SSHDeviceTarget struct {
	DeviceID      uint64
	DeviceUUID    string
	Name          string
	Hostname      string
	ClientVersion string
}

// SSHResolver resolves SSH usernames to AuroraOps devices and verifies credentials.
type SSHResolver interface {
	ResolveDevice(ctx context.Context, targetSpec string) (*SSHDeviceTarget, error)
	AuthenticatePassword(ctx context.Context, adminUser string, target *SSHDeviceTarget, pass string) (actor string, ok bool)
}

type sshAuthContextKeyType struct{}

var sshAuthContextKey = sshAuthContextKeyType{}

type sshAuthRecord struct {
	verified bool
	actor    string
	target   *SSHDeviceTarget
}

type sshSession struct {
	id         string
	deviceID   uint64
	stdoutCh   chan []byte
	stderrCh   chan []byte
	exitCh     chan int
	closeCh    chan struct{}
	done       chan struct{}
	outputOnce sync.Once
	closeOnce  sync.Once
	exitSet    atomic.Bool
	exitCode   atomic.Int32
}

func newSSHSession(id string, deviceID uint64) *sshSession {
	return &sshSession{
		id:       id,
		deviceID: deviceID,
		stdoutCh: make(chan []byte, 4096),
		stderrCh: make(chan []byte, 1024),
		exitCh:   make(chan int, 1),
		closeCh:  make(chan struct{}, 1),
		done:     make(chan struct{}),
	}
}

func (s *sshSession) pushStdout(data []byte) {
	select {
	case <-s.done:
		return
	default:
	}
	defer func() { _ = recover() }()
	select {
	case s.stdoutCh <- data:
	case <-s.done:
	}
}

func (s *sshSession) pushStderr(data []byte) {
	select {
	case <-s.done:
		return
	default:
	}
	defer func() { _ = recover() }()
	select {
	case s.stderrCh <- data:
	case <-s.done:
	}
}

func (s *sshSession) setExit(code int) {
	if s.exitSet.CompareAndSwap(false, true) {
		s.exitCode.Store(int32(code))
		select {
		case s.exitCh <- code:
		default:
		}
	}
}

func (s *sshSession) waitExitCode(timeout time.Duration) int {
	if s.exitSet.Load() {
		return int(s.exitCode.Load())
	}
	select {
	case code := <-s.exitCh:
		return code
	case <-time.After(timeout):
		if s.exitSet.Load() {
			return int(s.exitCode.Load())
		}
		return 0
	}
}

func (s *sshSession) signalClose() {
	s.closeOnce.Do(func() {
		select {
		case s.closeCh <- struct{}{}:
		default:
		}
	})
}

func (s *sshSession) closeOutput() {
	s.outputOnce.Do(func() {
		close(s.stdoutCh)
		close(s.stderrCh)
	})
}

type sshAuthLimiter struct {
	mu      sync.Mutex
	entries map[string]*sshLimitEntry
}

type sshLimitEntry struct {
	fails       int
	blockedTill time.Time
	lastSeen    time.Time
}

func newSSHAuthLimiter() *sshAuthLimiter {
	return &sshAuthLimiter{entries: make(map[string]*sshLimitEntry)}
}

func (l *sshAuthLimiter) Wait(key string) time.Duration {
	now := time.Now()
	l.mu.Lock()
	defer l.mu.Unlock()
	e, ok := l.entries[key]
	if !ok {
		return 0
	}
	if now.Before(e.blockedTill) {
		return e.blockedTill.Sub(now)
	}
	return 0
}

func (l *sshAuthLimiter) Fail(key string) {
	now := time.Now()
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.entries) > 4096 {
		for k, v := range l.entries {
			if now.Sub(v.lastSeen) > 15*time.Minute {
				delete(l.entries, k)
			}
		}
	}
	e := l.entries[key]
	if e == nil {
		e = &sshLimitEntry{}
		l.entries[key] = e
	}
	e.fails++
	e.lastSeen = now
	if e.fails >= 5 {
		shift := e.fails - 5
		if shift > 6 {
			shift = 6
		}
		backoff := time.Second << shift
		if backoff > 60*time.Second {
			backoff = 60 * time.Second
		}
		e.blockedTill = now.Add(backoff)
	}
}

func (l *sshAuthLimiter) Success(key string) {
	l.mu.Lock()
	delete(l.entries, key)
	l.mu.Unlock()
}

// SSHServer exposes an RDev-compatible SSH gateway (interactive PTY, exec, SFTP,
// -L local port forwarding, -R reverse port forwarding) backed by connected AuroraOps device channels.
type SSHServer struct {
	server             *ssh.Server
	mgr                *Manager
	resolver           SSHResolver
	hostKey            gossh.Signer
	authKeys           []gossh.PublicKey
	authKeysMu         sync.RWMutex
	authorizedKeysPath string
	authLimiter        *sshAuthLimiter
	fwdHandler         *sshForwardedTCPHandler
}

// SSHServerConfig configures the AuroraOps SSH gateway.
type SSHServerConfig struct {
	Addr               string
	HostKeyPath        string
	AuthorizedKeysPath string
}

// NewSSHServer constructs an RDev-compatible SSH gateway bound to Manager.
func NewSSHServer(mgr *Manager, resolver SSHResolver, cfg SSHServerConfig) (*SSHServer, error) {
	if mgr == nil {
		return nil, errors.New("tunnel manager is required")
	}
	if resolver == nil {
		return nil, errors.New("ssh resolver is required")
	}
	s := &SSHServer{
		mgr:                mgr,
		resolver:           resolver,
		authorizedKeysPath: strings.TrimSpace(cfg.AuthorizedKeysPath),
		authLimiter:        newSSHAuthLimiter(),
	}
	signer, err := s.loadOrGenerateHostKey(strings.TrimSpace(cfg.HostKeyPath))
	if err != nil {
		return nil, fmt.Errorf("ssh host key: %w", err)
	}
	s.hostKey = signer
	s.loadAuthorizedKeys(s.authorizedKeysPath)
	s.fwdHandler = &sshForwardedTCPHandler{sshSrv: s, mgr: mgr}

	sshSrv := &ssh.Server{
		Addr:                       cfg.Addr,
		Handler:                    s.handleSession,
		PublicKeyHandler:           s.handlePublicKey,
		PasswordHandler:            s.handlePassword,
		KeyboardInteractiveHandler: s.handleKeyboardInteractive,
		BannerHandler: func(ctx ssh.Context) string {
			_, targetSpec := parseSSHUser(ctx.User())
			target, err := s.resolver.ResolveDevice(context.Background(), targetSpec)
			if err != nil || target == nil || !s.mgr.HasAgentChannel(target.DeviceID) {
				return fmt.Sprintf("\r\nAuroraOps SSH: device '%s' is not connected.\r\n", targetSpec)
			}
			return ""
		},
		SubsystemHandlers: map[string]ssh.SubsystemHandler{
			"sftp": s.handleSession,
		},
		ChannelHandlers: map[string]ssh.ChannelHandler{
			"session":      ssh.DefaultSessionHandler,
			"direct-tcpip": s.handleDirectTCPIP,
		},
		RequestHandlers: map[string]ssh.RequestHandler{
			"tcpip-forward":        s.fwdHandler.HandleSSHRequest,
			"cancel-tcpip-forward": s.fwdHandler.HandleSSHRequest,
		},
		LocalPortForwardingCallback: func(ctx ssh.Context, destAddr string, destPort uint32) bool {
			rec, ok := s.authenticatedTarget(ctx)
			if !ok {
				slog.Warn("ssh fwd -L denied: unauthenticated or offline", "user", ctx.User())
				return false
			}
			slog.Info("ssh fwd -L allowed", "actor", rec.actor, "deviceId", rec.target.DeviceID, "dest", net.JoinHostPort(destAddr, strconv.FormatUint(uint64(destPort), 10)))
			return true
		},
		ReversePortForwardingCallback: func(ctx ssh.Context, bindAddr string, bindPort uint32) bool {
			rec, ok := s.authenticatedTarget(ctx)
			if !ok {
				slog.Warn("ssh fwd -R denied: unauthenticated or offline", "user", ctx.User())
				return false
			}
			slog.Info("ssh fwd -R allowed", "actor", rec.actor, "deviceId", rec.target.DeviceID, "bind", net.JoinHostPort(bindAddr, strconv.FormatUint(uint64(bindPort), 10)))
			return true
		},
	}
	sshSrv.AddHostKey(signer)
	s.server = sshSrv
	return s, nil
}

// Serve runs the SSH server until ctx is cancelled.
func (s *SSHServer) Serve(ctx context.Context) error {
	ln, err := net.Listen("tcp", s.server.Addr)
	if err != nil {
		return err
	}
	return s.ServeListener(ctx, ln)
}

// ServeListener serves SSH connections on an existing net.Listener until ctx is cancelled.
func (s *SSHServer) ServeListener(ctx context.Context, ln net.Listener) error {
	if s.authorizedKeysPath != "" {
		go s.watchAuthorizedKeys(ctx, s.authorizedKeysPath)
	}
	go func() {
		<-ctx.Done()
		_ = s.server.Close()
		_ = ln.Close()
	}()
	slog.Info("AuroraOps SSH gateway listening", "addr", ln.Addr().String())
	err := s.server.Serve(ln)
	if err != nil && (errors.Is(err, ssh.ErrServerClosed) || errors.Is(err, net.ErrClosed) || ctx.Err() != nil) {
		return nil
	}
	return err
}

func parseSSHUser(raw string) (adminUser, targetSpec string) {
	raw = strings.TrimSpace(raw)
	if idx := strings.IndexByte(raw, ':'); idx > 0 {
		return strings.TrimSpace(raw[:idx]), strings.TrimSpace(raw[idx+1:])
	}
	return "", raw
}

func sshRemoteIP(addr net.Addr) string {
	if addr == nil {
		return ""
	}
	if host, _, err := net.SplitHostPort(addr.String()); err == nil {
		return host
	}
	return addr.String()
}

func (s *SSHServer) authenticatedTarget(ctx ssh.Context) (*sshAuthRecord, bool) {
	rec, _ := ctx.Value(sshAuthContextKey).(*sshAuthRecord)
	if rec == nil || !rec.verified || rec.target == nil {
		return nil, false
	}
	if !s.mgr.HasAgentChannel(rec.target.DeviceID) {
		return nil, false
	}
	return rec, true
}

func (s *SSHServer) loadOrGenerateHostKey(path string) (gossh.Signer, error) {
	if path == "" {
		key, err := rsa.GenerateKey(rand.Reader, 2048)
		if err != nil {
			return nil, err
		}
		return gossh.NewSignerFromKey(key)
	}
	if data, err := os.ReadFile(path); err == nil {
		return gossh.ParsePrivateKey(data)
	}
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		return nil, err
	}
	pemData := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)})
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return nil, err
	}
	if err := os.WriteFile(path, pemData, 0600); err != nil {
		return nil, err
	}
	slog.Info("generated SSH gateway host key", "path", path)
	return gossh.NewSignerFromKey(key)
}

func (s *SSHServer) loadAuthorizedKeys(path string) {
	if path == "" {
		return
	}
	data, err := os.ReadFile(path)
	if err != nil {
		if !os.IsNotExist(err) {
			slog.Warn("failed reading SSH authorized_keys", "path", path, "error", err)
		}
		return
	}
	var keys []gossh.PublicKey
	for len(data) > 0 {
		pubKey, _, _, rest, err := gossh.ParseAuthorizedKey(data)
		if err != nil {
			break
		}
		keys = append(keys, pubKey)
		data = rest
	}
	s.authKeysMu.Lock()
	s.authKeys = keys
	s.authKeysMu.Unlock()
	slog.Info("loaded SSH authorized_keys", "count", len(keys), "path", path)
}

func (s *SSHServer) watchAuthorizedKeys(ctx context.Context, path string) {
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.loadAuthorizedKeys(path)
		}
	}
}

func (s *SSHServer) handlePublicKey(ctx ssh.Context, key ssh.PublicKey) bool {
	_, targetSpec := parseSSHUser(ctx.User())
	target, err := s.resolver.ResolveDevice(context.Background(), targetSpec)
	if err != nil || target == nil || !s.mgr.HasAgentChannel(target.DeviceID) {
		return false
	}
	s.authKeysMu.RLock()
	defer s.authKeysMu.RUnlock()
	for _, authKey := range s.authKeys {
		if ssh.KeysEqual(key, authKey) {
			ctx.SetValue(sshAuthContextKey, &sshAuthRecord{
				verified: true,
				actor:    "pubkey:" + gossh.FingerprintSHA256(key),
				target:   target,
			})
			slog.Info("ssh auth succeeded via public key", "deviceId", target.DeviceID, "remote", ctx.RemoteAddr())
			return true
		}
	}
	return false
}

func (s *SSHServer) handlePassword(ctx ssh.Context, pass string) bool {
	adminUser, targetSpec := parseSSHUser(ctx.User())
	limitKey := sshRemoteIP(ctx.RemoteAddr()) + "\x00" + ctx.User()
	if wait := s.authLimiter.Wait(limitKey); wait > 0 {
		slog.Warn("ssh auth throttled", "user", ctx.User(), "cooldown", wait.Round(time.Millisecond))
		return false
	}
	target, err := s.resolver.ResolveDevice(context.Background(), targetSpec)
	if err != nil || target == nil || !s.mgr.HasAgentChannel(target.DeviceID) {
		s.authLimiter.Fail(limitKey)
		return false
	}
	actor, ok := s.resolver.AuthenticatePassword(context.Background(), adminUser, target, pass)
	if !ok {
		s.authLimiter.Fail(limitKey)
		return false
	}
	s.authLimiter.Success(limitKey)
	ctx.SetValue(sshAuthContextKey, &sshAuthRecord{
		verified: true,
		actor:    actor,
		target:   target,
	})
	slog.Info("ssh auth succeeded via password", "actor", actor, "deviceId", target.DeviceID, "remote", ctx.RemoteAddr())
	return true
}

func (s *SSHServer) handleKeyboardInteractive(ctx ssh.Context, challenger gossh.KeyboardInteractiveChallenge) bool {
	adminUser, targetSpec := parseSSHUser(ctx.User())
	limitKey := sshRemoteIP(ctx.RemoteAddr()) + "\x00" + ctx.User()
	if wait := s.authLimiter.Wait(limitKey); wait > 0 {
		slog.Warn("ssh auth throttled", "user", ctx.User(), "cooldown", wait.Round(time.Millisecond))
		return false
	}
	target, err := s.resolver.ResolveDevice(context.Background(), targetSpec)
	if err != nil || target == nil || !s.mgr.HasAgentChannel(target.DeviceID) {
		s.authLimiter.Fail(limitKey)
		return false
	}
	answers, err := challenger("AuroraOps SSH Authentication", "", []string{"Password: "}, []bool{false})
	if err != nil || len(answers) == 0 {
		return false
	}
	actor, ok := s.resolver.AuthenticatePassword(context.Background(), adminUser, target, answers[0])
	if !ok {
		s.authLimiter.Fail(limitKey)
		return false
	}
	s.authLimiter.Success(limitKey)
	ctx.SetValue(sshAuthContextKey, &sshAuthRecord{
		verified: true,
		actor:    actor,
		target:   target,
	})
	slog.Info("ssh auth succeeded via keyboard-interactive", "actor", actor, "deviceId", target.DeviceID, "remote", ctx.RemoteAddr())
	return true
}

func newSSHRandomID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

// supportsNativeSSH reports whether the connected client version implements ssh_open / tcp_connect / tcp_listen (>= 0.2.8).
func supportsNativeSSH(clientVersion string) bool {
	v := strings.TrimPrefix(strings.TrimSpace(clientVersion), "v")
	if idx := strings.IndexAny(v, "-+"); idx >= 0 {
		v = v[:idx]
	}
	parts := strings.Split(v, ".")
	if len(parts) < 3 {
		return false
	}
	maj, err1 := strconv.Atoi(parts[0])
	min, err2 := strconv.Atoi(parts[1])
	pat, err3 := strconv.Atoi(parts[2])
	if err1 != nil || err2 != nil || err3 != nil {
		return false
	}
	if maj != 0 {
		return maj > 0
	}
	if min != 2 {
		return min > 2
	}
	return pat >= 8
}

func (s *SSHServer) handleSession(sess ssh.Session) {
	defer func() {
		if r := recover(); r != nil {
			slog.Error("panic in ssh handleSession", "recover", r)
			_ = sess.Exit(1)
		}
	}()
	rec, ok := s.authenticatedTarget(sess.Context())
	if !ok {
		_, _ = fmt.Fprintf(sess, "auroraops: device '%s' is not connected\n", sess.User())
		_ = sess.Exit(1)
		return
	}
	deviceID := rec.target.DeviceID
	subsystem := sess.Subsystem()
	ptyReq, winCh, isPty := sess.Pty()
	wantPty := isPty && subsystem == ""
	command := sess.RawCommand()

	// Graceful fallback for older (< 0.2.8) clients that only support term_open / exec_command.
	if !supportsNativeSSH(rec.target.ClientVersion) {
		s.handleLegacySession(sess, deviceID, subsystem, command, wantPty, ptyReq, winCh)
		return
	}

	sessionID := newSSHRandomID()
	proxySess := newSSHSession(sessionID, deviceID)
	if !s.mgr.registerSSHSession(proxySess) {
		_, _ = fmt.Fprintf(sess, "auroraops: too many active SSH sessions on device\n")
		_ = sess.Exit(1)
		return
	}
	defer s.mgr.unregisterSSHSession(sessionID)

	openPayload, _ := json.Marshal(map[string]any{
		"command":   command,
		"subsystem": subsystem,
		"pty":       wantPty,
		"term":      ptyReq.Term,
		"cols":      ptyReq.Window.Width,
		"rows":      ptyReq.Window.Height,
		"env":       sess.Environ(),
	})
	if err := s.mgr.SendFrame(deviceID, agentproto.Frame{
		Type:      agentproto.FrameSSHOpen,
		SessionID: sessionID,
		Cols:      ptyReq.Window.Width,
		Rows:      ptyReq.Window.Height,
		Payload:   openPayload,
	}); err != nil {
		_, _ = fmt.Fprintf(sess, "auroraops: failed to reach device: %v\n", err)
		_ = sess.Exit(1)
		return
	}

	var doneOnce sync.Once
	cleanup := func() { doneOnce.Do(func() { close(proxySess.done) }) }

	// Window resize forwarding.
	if wantPty && winCh != nil {
		go func() {
			for {
				select {
				case <-proxySess.done:
					return
				case win, ok := <-winCh:
					if !ok {
						return
					}
					_ = s.mgr.SendFrame(deviceID, agentproto.Frame{
						Type:      agentproto.FrameSSHResize,
						SessionID: sessionID,
						Cols:      win.Width,
						Rows:      win.Height,
					})
				}
			}
		}()
	}

	// SSH client stdin -> device agent.
	go func() {
		buf := make([]byte, 32*1024)
		for {
			n, err := sess.Read(buf)
			if n > 0 {
				_ = s.mgr.SendFrame(deviceID, agentproto.Frame{
					Type:      agentproto.FrameSSHData,
					SessionID: sessionID,
					Data:      base64.StdEncoding.EncodeToString(buf[:n]),
				})
			}
			if err != nil {
				if errors.Is(err, io.EOF) {
					_ = s.mgr.SendFrame(deviceID, agentproto.Frame{
						Type:      agentproto.FrameSSHStdinClose,
						SessionID: sessionID,
					})
				} else {
					_ = s.mgr.SendFrame(deviceID, agentproto.Frame{
						Type:      agentproto.FrameSSHClose,
						SessionID: sessionID,
					})
					cleanup()
				}
				return
			}
		}
	}()

	var outputWg sync.WaitGroup
	// Device stdout -> SSH client.
	outputWg.Add(1)
	go func() {
		defer outputWg.Done()
		for data := range proxySess.stdoutCh {
			if _, err := sess.Write(data); err != nil {
				cleanup()
				return
			}
		}
	}()
	// Device stderr -> SSH client.
	outputWg.Add(1)
	go func() {
		defer outputWg.Done()
		stderr := sess.Stderr()
		for data := range proxySess.stderrCh {
			if stderr != nil {
				if _, err := stderr.Write(data); err != nil {
					return
				}
			}
		}
	}()

	go func() {
		outputWg.Wait()
		_ = sess.Exit(proxySess.waitExitCode(500 * time.Millisecond))
		cleanup()
	}()

	go func() {
		<-proxySess.closeCh
		proxySess.closeOutput()
	}()

	<-proxySess.done
	proxySess.signalClose()
	proxySess.closeOutput()
	_ = s.mgr.SendFrame(deviceID, agentproto.Frame{
		Type:      agentproto.FrameSSHClose,
		SessionID: sessionID,
	})
}

func (s *SSHServer) handleLegacySession(
	sess ssh.Session,
	deviceID uint64,
	subsystem string,
	command string,
	wantPty bool,
	ptyReq ssh.Pty,
	winCh <-chan ssh.Window,
) {
	if subsystem != "" {
		_, _ = fmt.Fprintf(sess.Stderr(), "auroraops: subsystem '%s' requires client >= 0.2.8\n", subsystem)
		_ = sess.Exit(1)
		return
	}
	if command != "" {
		payload, _ := json.Marshal(map[string]any{
			"command":    command,
			"timeoutSec": 120,
		})
		resp, err := s.mgr.SendRPC(sess.Context(), deviceID, agentproto.Frame{
			Type:    agentproto.FrameExecCommand,
			Payload: payload,
		})
		if err != nil {
			_, _ = fmt.Fprintf(sess.Stderr(), "auroraops: exec failed: %v\n", err)
			_ = sess.Exit(1)
			return
		}
		if resp.Error != "" {
			_, _ = fmt.Fprintf(sess.Stderr(), "%s\n", resp.Error)
			_ = sess.Exit(1)
			return
		}
		var out struct {
			ExitCode int    `json:"exitCode"`
			Stdout   string `json:"stdout"`
			Stderr   string `json:"stderr"`
		}
		if len(resp.Payload) > 0 {
			_ = json.Unmarshal(resp.Payload, &out)
		}
		if out.Stdout != "" {
			_, _ = io.WriteString(sess, out.Stdout)
		}
		if out.Stderr != "" {
			_, _ = io.WriteString(sess.Stderr(), out.Stderr)
		}
		_ = sess.Exit(out.ExitCode)
		return
	}

	// Interactive PTY fallback over existing term_open / term_input / term_output frames.
	cols := ptyReq.Window.Width
	rows := ptyReq.Window.Height
	if cols <= 0 {
		cols = 80
	}
	if rows <= 0 {
		rows = 24
	}
	sessionID := newSSHRandomID()
	sinkCh := s.mgr.registerStreamSink(sessionID, deviceID, SessionTerminal)
	defer s.mgr.unregisterStreamSink(sessionID)

	if err := s.mgr.SendFrame(deviceID, agentproto.Frame{
		Type:      agentproto.FrameTermOpen,
		SessionID: sessionID,
		Cols:      cols,
		Rows:      rows,
	}); err != nil {
		_, _ = fmt.Fprintf(sess, "auroraops: failed to open terminal: %v\n", err)
		_ = sess.Exit(1)
		return
	}

	done := make(chan struct{})
	var doneOnce sync.Once
	finish := func() { doneOnce.Do(func() { close(done) }) }

	if wantPty && winCh != nil {
		go func() {
			for {
				select {
				case <-done:
					return
				case win, ok := <-winCh:
					if !ok {
						return
					}
					_ = s.mgr.SendFrame(deviceID, agentproto.Frame{
						Type:      agentproto.FrameTermResize,
						SessionID: sessionID,
						Cols:      win.Width,
						Rows:      win.Height,
					})
				}
			}
		}()
	}

	go func() {
		buf := make([]byte, 8192)
		for {
			n, err := sess.Read(buf)
			if n > 0 {
				_ = s.mgr.SendFrame(deviceID, agentproto.Frame{
					Type:      agentproto.FrameTermInput,
					SessionID: sessionID,
					Data:      base64.StdEncoding.EncodeToString(buf[:n]),
				})
			}
			if err != nil {
				finish()
				return
			}
		}
	}()

	for {
		select {
		case <-done:
			_ = s.mgr.SendFrame(deviceID, agentproto.Frame{Type: agentproto.FrameTermClose, SessionID: sessionID})
			_ = sess.Exit(0)
			return
		case frame, ok := <-sinkCh:
			if !ok {
				_ = sess.Exit(0)
				return
			}
			switch frame.Type {
			case agentproto.FrameTermOutput:
				if frame.Data != "" {
					if raw, err := base64.StdEncoding.DecodeString(frame.Data); err == nil && len(raw) > 0 {
						if _, err := sess.Write(raw); err != nil {
							finish()
						}
					}
				}
			case agentproto.FrameTermExit:
				_ = sess.Exit(0)
				return
			}
		}
	}
}
