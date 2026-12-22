package ipc

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"strings"
	"sync"
	"time"
)

const (
	ProtocolVersion = 1
	MaxFrameBytes   = 1 << 20 // 1 MiB IPC frame limit
)

const (
	MethodGetCapabilities      = "get_capabilities"
	MethodGetStatus            = "get_status"
	MethodGetDiagnostics       = "get_diagnostics"
	MethodListNearbyServers    = "list_nearby_servers"
	MethodProbeServer          = "probe_server"
	MethodFetchSchema          = "fetch_schema"
	MethodStageImage           = "stage_image"
	MethodEnroll               = "enroll"
	MethodFetchProfile         = "fetch_profile"
	MethodUpdateProfile        = "update_profile"
	MethodChangeDevicePassword = "change_device_password"
	MethodUnregister           = "unregister"
	MethodFlushDiagnostics     = "flush_diagnostics"
	MethodReportInventory      = "report_inventory"
	MethodChatHistory          = "chat_history"
	MethodChatSend             = "chat_send"
	MethodChatUpload           = "chat_upload"
	MethodChatDownload         = "chat_download"
	MethodChatAck              = "chat_ack"
	MethodChatClearLocal       = "chat_clear_local"
	MethodSupportRequest       = "support_request"
	MethodSupportCancel        = "support_cancel"
)

type CallerIdentity struct {
	UID      int
	GID      int
	PID      int
	IsWriter bool
}

type Request struct {
	Version int             `json:"version"`
	ID      string          `json:"id"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type Response struct {
	Version int             `json:"version"`
	ID      string          `json:"id"`
	OK      bool            `json:"ok"`
	Error   string          `json:"error,omitempty"`
	Code    string          `json:"code,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
}

type Capabilities struct {
	ProtocolVersion int      `json:"protocolVersion"`
	Core            string   `json:"core"`
	GUI             string   `json:"gui"`
	Version         string   `json:"version"`
	Transport       string   `json:"transport"`
	ReadMethods     []string `json:"readMethods"`
	WriteMethods    []string `json:"writeMethods"`
}

func IsWriteMethod(method string) bool {
	switch method {
	case MethodGetCapabilities, MethodGetStatus, MethodGetDiagnostics, MethodListNearbyServers:
		return false
	default:
		return true
	}
}

type HandlerFunc func(ctx context.Context, caller CallerIdentity, req Request) Response

type Server struct {
	addr     string
	listener net.Listener
	handler  HandlerFunc
	policy   AccessPolicy
}

type AccessPolicy struct {
	AllowedReadUIDs    []int // empty => same UID as service or root
	AllowedWriteUIDs   []int // empty => same UID as service or root
	RequireSameUID     bool
	WindowsOperatorSID string // scoped named user for the SCM pipe; ignored on Unix
}

func NewServer(addr string, policy AccessPolicy, handler HandlerFunc) *Server {
	return &Server{
		addr:    addr,
		policy:  policy,
		handler: handler,
	}
}

func (s *Server) Serve(ctx context.Context) error {
	return s.ServeReady(ctx, nil)
}

// ServeReady reports readiness only after the IPC endpoint is bound.
func (s *Server) ServeReady(ctx context.Context, ready func()) error {
	ln, err := listenLocal(s.addr, s.policy)
	if err != nil {
		return err
	}
	s.listener = ln
	ctx, cancel := context.WithCancel(ctx)
	var workers sync.WaitGroup
	defer func() {
		cancel()
		_ = ln.Close()
		workers.Wait()
		cleanupLocalAddr(s.addr)
	}()

	stopListener := context.AfterFunc(ctx, func() { _ = ln.Close() })
	defer stopListener()
	if ready != nil {
		ready()
	}

	slots := make(chan struct{}, 16)
	for {
		conn, err := ln.Accept()
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return fmt.Errorf("accept local IPC: %w", err)
		}
		select {
		case slots <- struct{}{}:
		case <-ctx.Done():
			_ = conn.Close()
			return nil
		}
		workers.Go(func() {
			defer func() { <-slots }()
			stopConn := context.AfterFunc(ctx, func() { _ = conn.Close() })
			defer stopConn()
			s.handleConn(ctx, conn)
		})
	}
}

func (s *Server) handleConn(ctx context.Context, conn net.Conn) {
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(30 * time.Second))

	caller, err := inspectPeer(conn, s.policy)
	if err != nil {
		writeResponse(conn, Response{
			Version: ProtocolVersion,
			OK:      false,
			Code:    "unauthorized_peer",
			Error:   err.Error(),
		})
		return
	}

	reader := bufio.NewReader(io.LimitReader(conn, MaxFrameBytes))
	line, err := reader.ReadBytes('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return
	}
	line = []byte(strings.TrimSpace(string(line)))
	if len(line) == 0 {
		return
	}

	var req Request
	if err := json.Unmarshal(line, &req); err != nil {
		writeResponse(conn, Response{
			Version: ProtocolVersion,
			OK:      false,
			Code:    "invalid_request",
			Error:   "malformed IPC request JSON",
		})
		return
	}
	if req.Version != ProtocolVersion {
		writeResponse(conn, Response{
			Version: ProtocolVersion,
			ID:      req.ID,
			OK:      false,
			Code:    "unsupported_version",
			Error:   fmt.Sprintf("unsupported IPC version %d (expected %d)", req.Version, ProtocolVersion),
		})
		return
	}
	if IsWriteMethod(req.Method) && !caller.IsWriter {
		writeResponse(conn, Response{
			Version: ProtocolVersion,
			ID:      req.ID,
			OK:      false,
			Code:    "forbidden_caller",
			Error:   "caller identity is not authorized for write operations",
		})
		return
	}

	resp := s.handler(ctx, caller, req)
	resp.Version = ProtocolVersion
	resp.ID = req.ID
	writeResponse(conn, resp)
}

func writeResponse(conn net.Conn, resp Response) {
	b, err := json.Marshal(resp)
	if err != nil {
		return
	}
	b = append(b, '\n')
	_, _ = conn.Write(b)
}

type Client struct {
	addr string
}

func NewClient(addr string) *Client {
	return &Client{addr: addr}
}

func (c *Client) Call(ctx context.Context, method string, params any, out any) error {
	conn, err := dialLocal(ctx, c.addr)
	if err != nil {
		return err
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(20 * time.Second))

	var rawParams json.RawMessage
	if params != nil {
		b, err := json.Marshal(params)
		if err != nil {
			return err
		}
		rawParams = b
	}
	req := Request{
		Version: ProtocolVersion,
		ID:      fmt.Sprintf("req-%d", time.Now().UnixNano()),
		Method:  method,
		Params:  rawParams,
	}
	b, err := json.Marshal(req)
	if err != nil {
		return err
	}
	b = append(b, '\n')
	if _, err := conn.Write(b); err != nil {
		return err
	}

	reader := bufio.NewReader(io.LimitReader(conn, MaxFrameBytes))
	line, err := reader.ReadBytes('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return err
	}
	var resp Response
	if err := json.Unmarshal([]byte(strings.TrimSpace(string(line))), &resp); err != nil {
		return fmt.Errorf("decode IPC response: %w", err)
	}
	if resp.Version != ProtocolVersion {
		return fmt.Errorf("IPC version mismatch: got %d want %d", resp.Version, ProtocolVersion)
	}
	if !resp.OK {
		if resp.Code != "" {
			return fmt.Errorf("%s: %s", resp.Code, resp.Error)
		}
		return errors.New(resp.Error)
	}
	if out != nil && len(resp.Result) > 0 {
		if err := json.Unmarshal(resp.Result, out); err != nil {
			return fmt.Errorf("decode IPC result: %w", err)
		}
	}
	return nil
}

func OKResult(v any) Response {
	b, _ := json.Marshal(v)
	return Response{
		Version: ProtocolVersion,
		OK:      true,
		Result:  b,
	}
}

func ErrResponse(code, msg string) Response {
	return Response{
		Version: ProtocolVersion,
		OK:      false,
		Code:    code,
		Error:   msg,
	}
}
