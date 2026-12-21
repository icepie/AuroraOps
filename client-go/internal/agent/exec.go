package agent

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os/exec"
	"runtime"
	"strings"
	"time"

	"auroraops-client/internal/agentproto"
)

const maxExecOutputBytes = 64 * 1024 // 64 KiB per stream

type execCommandReq struct {
	Command    string `json:"command"`
	TimeoutSec int    `json:"timeoutSec,omitempty"`
}

type limitedBuffer struct {
	buf       bytes.Buffer
	limit     int
	truncated bool
}

func (l *limitedBuffer) Write(p []byte) (int, error) {
	origLen := len(p)
	remaining := l.limit - l.buf.Len()
	if remaining <= 0 {
		l.truncated = true
		return origLen, nil
	}
	if len(p) > remaining {
		_, _ = l.buf.Write(p[:remaining])
		l.truncated = true
		return origLen, nil
	}
	_, _ = l.buf.Write(p)
	return origLen, nil
}

func handleExecCommand(ctx context.Context, send func(agentproto.Frame) error, req agentproto.Frame) {
	fail := func(err error) {
		_ = send(agentproto.Frame{
			Type:      agentproto.FrameExecCommandRes,
			RequestID: req.RequestID,
			Error:     err.Error(),
		})
	}
	var p execCommandReq
	if err := json.Unmarshal(req.Payload, &p); err != nil {
		fail(errors.New("invalid exec payload"))
		return
	}
	command := strings.TrimSpace(p.Command)
	if command == "" {
		fail(errors.New("command is required"))
		return
	}
	timeout := 30 * time.Second
	if p.TimeoutSec > 0 && p.TimeoutSec <= 120 {
		timeout = time.Duration(p.TimeoutSec) * time.Second
	}

	cctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	var cmd *exec.Cmd
	if runtime.GOOS == "windows" {
		if ps, err := exec.LookPath("powershell.exe"); err == nil {
			cmd = exec.CommandContext(cctx, ps, "-NoProfile", "-NonInteractive", "-Command", command)
		} else {
			cmd = exec.CommandContext(cctx, "cmd.exe", "/C", command)
		}
	} else {
		shell := "/bin/sh"
		if bash, err := exec.LookPath("bash"); err == nil {
			shell = bash
		}
		cmd = exec.CommandContext(cctx, shell, "-c", command)
	}

	stdout := &limitedBuffer{limit: maxExecOutputBytes}
	stderr := &limitedBuffer{limit: maxExecOutputBytes}
	cmd.Stdout = stdout
	cmd.Stderr = stderr

	started := time.Now()
	runErr := cmd.Run()
	durationMs := time.Since(started).Milliseconds()

	exitCode := 0
	timedOut := errors.Is(cctx.Err(), context.DeadlineExceeded)
	errMsg := ""
	if runErr != nil {
		var exitErr *exec.ExitError
		if errors.As(runErr, &exitErr) {
			exitCode = exitErr.ExitCode()
		} else {
			exitCode = -1
			errMsg = runErr.Error()
		}
	}
	if timedOut {
		errMsg = "command timed out"
	}

	raw, _ := json.Marshal(map[string]any{
		"exitCode":   exitCode,
		"stdout":     stdout.buf.String(),
		"stderr":     stderr.buf.String(),
		"truncated":  stdout.truncated || stderr.truncated,
		"timedOut":   timedOut,
		"durationMs": durationMs,
	})
	_ = send(agentproto.Frame{
		Type:      agentproto.FrameExecCommandRes,
		RequestID: req.RequestID,
		Payload:   raw,
		Error:     errMsg,
	})
}
