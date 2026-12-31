package tunnel

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net"
	"strings"
	"sync"
	"testing"
	"time"

	"auroraops/internal/pkg/agentproto"

	gossh "golang.org/x/crypto/ssh"
)

type fakeSSHTransport struct {
	mu      sync.Mutex
	sent    chan agentproto.Frame
	closed  bool
	closeCh chan struct{}
}

func newFakeSSHTransport() *fakeSSHTransport {
	return &fakeSSHTransport{
		sent:    make(chan agentproto.Frame, 256),
		closeCh: make(chan struct{}),
	}
}

func (f *fakeSSHTransport) Kind() string       { return "test" }
func (f *fakeSSHTransport) RemoteAddr() string { return "127.0.0.1:9999" }
func (f *fakeSSHTransport) ReadFrame(time.Duration) (agentproto.Frame, error) {
	<-f.closeCh
	return agentproto.Frame{}, io.EOF
}
func (f *fakeSSHTransport) WriteFrame(frame agentproto.Frame) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.closed {
		return io.EOF
	}
	f.sent <- frame
	return nil
}
func (f *fakeSSHTransport) Close() error {
	f.mu.Lock()
	if !f.closed {
		f.closed = true
		close(f.closeCh)
	}
	f.mu.Unlock()
	return nil
}

type fakeSSHResolver struct {
	target *SSHDeviceTarget
	pass   string
}

func (r *fakeSSHResolver) ResolveDevice(_ context.Context, spec string) (*SSHDeviceTarget, error) {
	if spec == r.target.Hostname || spec == "1" {
		return r.target, nil
	}
	return nil, io.EOF
}

func (r *fakeSSHResolver) AuthenticatePassword(_ context.Context, adminUser string, target *SSHDeviceTarget, pass string) (string, bool) {
	if target == nil || pass != r.pass {
		return "", false
	}
	if adminUser != "" {
		return "admin:" + adminUser, true
	}
	return "device:" + target.DeviceUUID, true
}

func TestSSHServerExecAndLocalForward(t *testing.T) {
	mgr := NewManager()
	tr := newFakeSSHTransport()
	agent := &AgentConn{DeviceID: 1, DeviceUUID: "uuid-1", transport: tr}
	mgr.registerAgent(agent)
	defer mgr.unregisterAgent(agent)

	resolver := &fakeSSHResolver{
		target: &SSHDeviceTarget{
			DeviceID:      1,
			DeviceUUID:    "uuid-1",
			Name:          "Kylin-pc",
			Hostname:      "Kylin-pc",
			ClientVersion: "0.2.8",
		},
		pass: "secret-pass",
	}
	srv, err := NewSSHServer(mgr, resolver, SSHServerConfig{Addr: "127.0.0.1:0"})
	if err != nil {
		t.Fatalf("NewSSHServer: %v", err)
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = srv.ServeListener(ctx, ln) }()

	// Simulate device-side agent loop handling ssh_open and tcp_connect.
	go func() {
		for {
			select {
			case <-ctx.Done():
				return
			case f := <-tr.sent:
				switch f.Type {
				case agentproto.FrameSSHOpen:
					mgr.handleSSHAgentFrame(1, agentproto.Frame{
						Type:      agentproto.FrameSSHData,
						SessionID: f.SessionID,
						Data:      base64.StdEncoding.EncodeToString([]byte("hello-stdout\n")),
					})
					mgr.handleSSHAgentFrame(1, agentproto.Frame{
						Type:      agentproto.FrameSSHStderr,
						SessionID: f.SessionID,
						Data:      base64.StdEncoding.EncodeToString([]byte("hello-stderr\n")),
					})
					exitPayload, _ := json.Marshal(map[string]int{"exitCode": 0})
					mgr.handleSSHAgentFrame(1, agentproto.Frame{
						Type:      agentproto.FrameSSHExit,
						SessionID: f.SessionID,
						Payload:   exitPayload,
					})
					mgr.handleSSHAgentFrame(1, agentproto.Frame{
						Type:      agentproto.FrameSSHClose,
						SessionID: f.SessionID,
					})
				case agentproto.FrameTCPConnect:
					mgr.handleSSHAgentFrame(1, agentproto.Frame{
						Type:      agentproto.FrameTCPOpen,
						SessionID: f.SessionID,
					})
				case agentproto.FrameTCPData:
					// Echo back uppercase payload over forwarded TCP tunnel.
					raw, _ := base64.StdEncoding.DecodeString(f.Data)
					mgr.handleSSHAgentFrame(1, agentproto.Frame{
						Type:      agentproto.FrameTCPData,
						SessionID: f.SessionID,
						Data:      base64.StdEncoding.EncodeToString([]byte(strings.ToUpper(string(raw)))),
					})
					mgr.handleSSHAgentFrame(1, agentproto.Frame{
						Type:      agentproto.FrameTCPClose,
						SessionID: f.SessionID,
					})
				}
			}
		}
	}()

	// 1. Bad password must be rejected.
	badCfg := &gossh.ClientConfig{
		User:            "admin:Kylin-pc",
		Auth:            []gossh.AuthMethod{gossh.Password("wrong")},
		HostKeyCallback: gossh.InsecureIgnoreHostKey(),
		Timeout:         3 * time.Second,
	}
	if c, err := gossh.Dial("tcp", ln.Addr().String(), badCfg); err == nil {
		_ = c.Close()
		t.Fatalf("expected bad password to fail")
	}

	// 2. Good password succeeds and runs exec with stdout + stderr.
	goodCfg := &gossh.ClientConfig{
		User:            "admin:Kylin-pc",
		Auth:            []gossh.AuthMethod{gossh.Password("secret-pass")},
		HostKeyCallback: gossh.InsecureIgnoreHostKey(),
		Timeout:         3 * time.Second,
	}
	client, err := gossh.Dial("tcp", ln.Addr().String(), goodCfg)
	if err != nil {
		t.Fatalf("ssh dial: %v", err)
	}
	defer client.Close()

	sess, err := client.NewSession()
	if err != nil {
		t.Fatalf("NewSession: %v", err)
	}
	var stdout, stderr bytes.Buffer
	sess.Stdout = &stdout
	sess.Stderr = &stderr
	if err := sess.Run("uname -a"); err != nil {
		t.Fatalf("exec Run: %v", err)
	}
	_ = sess.Close()
	if stdout.String() != "hello-stdout\n" || stderr.String() != "hello-stderr\n" {
		t.Fatalf("unexpected outputs: stdout=%q stderr=%q", stdout.String(), stderr.String())
	}

	// 3. Local -L (direct-tcpip) forward roundtrip.
	conn, err := client.Dial("tcp", "127.0.0.1:8080")
	if err != nil {
		t.Fatalf("direct-tcpip dial: %v", err)
	}
	defer conn.Close()
	if _, err := conn.Write([]byte("ping")); err != nil {
		t.Fatalf("write: %v", err)
	}
	got, err := io.ReadAll(conn)
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if string(got) != "PING" {
		t.Fatalf("expected PING, got %q", string(got))
	}
}

func TestSupportsNativeSSH(t *testing.T) {
	cases := map[string]bool{
		"0.2.7":       false,
		"v0.2.7":      false,
		"0.2.8":       true,
		"v0.2.8-rc1":  true,
		"0.3.0":       true,
		"1.0.0":       true,
		"":            false,
	}
	for v, want := range cases {
		if got := supportsNativeSSH(v); got != want {
			t.Errorf("supportsNativeSSH(%q) = %v, want %v", v, got, want)
		}
	}
}
