package agent

import (
	"context"
	"encoding/base64"
	"io"
	"log/slog"
	"sync"

	"auroraops-client/internal/agentproto"
	"auroraops-client/internal/ptyutil"
)

// TerminalManager owns active PTY sessions started over the agent WebSocket channel.
type TerminalManager struct {
	mu       sync.Mutex
	sessions map[string]*ptyutil.Process
}

func NewTerminalManager() *TerminalManager {
	return &TerminalManager{
		sessions: make(map[string]*ptyutil.Process),
	}
}

func (tm *TerminalManager) HandleFrame(ctx context.Context, send func(agentproto.Frame) error, frame agentproto.Frame) {
	switch frame.Type {
	case agentproto.FrameTermOpen:
		go tm.openSession(ctx, send, frame)
	case agentproto.FrameTermInput:
		tm.writeInput(frame.SessionID, frame.Data)
	case agentproto.FrameTermResize:
		tm.resize(frame.SessionID, frame.Rows, frame.Cols)
	case agentproto.FrameTermClose:
		tm.closeSession(frame.SessionID)
	}
}

func (tm *TerminalManager) CloseAll() {
	tm.mu.Lock()
	all := make([]*ptyutil.Process, 0, len(tm.sessions))
	for id, proc := range tm.sessions {
		all = append(all, proc)
		delete(tm.sessions, id)
	}
	tm.mu.Unlock()
	for _, proc := range all {
		_ = proc.Close()
	}
}

func (tm *TerminalManager) openSession(ctx context.Context, send func(agentproto.Frame) error, frame agentproto.Frame) {
	sid := frame.SessionID
	if sid == "" {
		return
	}
	rows := uint16(frame.Rows)
	cols := uint16(frame.Cols)
	if rows == 0 {
		rows = 24
	}
	if cols == 0 {
		cols = 80
	}

	proc, err := ptyutil.Start(&ptyutil.Config{
		Term: "xterm-256color",
		Rows: rows,
		Cols: cols,
	})
	if err != nil {
		slog.Warn("failed to start PTY session", "sessionId", sid, "error", err)
		_ = send(agentproto.Frame{
			Type:      agentproto.FrameTermExit,
			SessionID: sid,
			Error:     "failed to start terminal: " + err.Error(),
		})
		return
	}

	tm.mu.Lock()
	if old, exists := tm.sessions[sid]; exists {
		_ = old.Close()
	}
	tm.sessions[sid] = proc
	tm.mu.Unlock()

	// Ensure PTY shuts down when the agent channel disconnects.
	done := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			tm.closeSession(sid)
		case <-done:
		}
	}()

	buf := make([]byte, 16*1024)
	for {
		n, rerr := proc.Read(buf)
		if n > 0 {
			encoded := base64.StdEncoding.EncodeToString(buf[:n])
			if serr := send(agentproto.Frame{
				Type:      agentproto.FrameTermOutput,
				SessionID: sid,
				Data:      encoded,
			}); serr != nil {
				break
			}
		}
		if rerr != nil {
			if rerr != io.EOF {
				slog.Debug("PTY read ended", "sessionId", sid, "error", rerr)
			}
			break
		}
	}

	close(done)
	tm.closeSession(sid)
	_ = send(agentproto.Frame{
		Type:      agentproto.FrameTermExit,
		SessionID: sid,
	})
}

func (tm *TerminalManager) writeInput(sid, b64 string) {
	if sid == "" || b64 == "" {
		return
	}
	data, err := base64.StdEncoding.DecodeString(b64)
	if err != nil || len(data) == 0 {
		return
	}
	tm.mu.Lock()
	proc := tm.sessions[sid]
	tm.mu.Unlock()
	if proc != nil {
		_, _ = proc.Write(data)
	}
}

func (tm *TerminalManager) resize(sid string, rows, cols int) {
	if sid == "" || rows <= 0 || cols <= 0 {
		return
	}
	tm.mu.Lock()
	proc := tm.sessions[sid]
	tm.mu.Unlock()
	if proc != nil {
		_ = proc.Resize(uint16(rows), uint16(cols))
	}
}

func (tm *TerminalManager) closeSession(sid string) {
	tm.mu.Lock()
	proc := tm.sessions[sid]
	delete(tm.sessions, sid)
	tm.mu.Unlock()
	if proc != nil {
		_ = proc.Close()
	}
}
