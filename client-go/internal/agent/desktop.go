package agent

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/jpeg"
	"log/slog"
	"sync"
	"time"

	"auroraops-client/internal/agentproto"
	"auroraops-client/internal/desktop"
	xdraw "golang.org/x/image/draw"
)

type desktopOpenOpts struct {
	FPS          int    `json:"fps"`
	Quality      int    `json:"quality"`
	MaxWidth     int    `json:"maxWidth"`
	MaxHeight    int    `json:"maxHeight"`
	Source       string `json:"source"`
	InputBackend string `json:"inputBackend"`
	Thumbnail    bool   `json:"thumbnail"`
}

type desktopSession struct {
	cancel context.CancelFunc
	input  desktop.Input
	inMu   sync.Mutex
}

// DesktopManager owns active screen-capture and remote-input sessions.
type DesktopManager struct {
	mu       sync.Mutex
	sessions map[string]*desktopSession
}

func NewDesktopManager() *DesktopManager {
	return &DesktopManager{
		sessions: make(map[string]*desktopSession),
	}
}

func (dm *DesktopManager) HandleFrame(ctx context.Context, send func(agentproto.Frame) error, frame agentproto.Frame) {
	switch frame.Type {
	case agentproto.FrameDesktopOpen:
		go dm.openSession(ctx, send, frame)
	case agentproto.FrameDesktopInput:
		dm.applyInput(frame.SessionID, frame.Payload)
	case agentproto.FrameDesktopClose:
		dm.closeSession(frame.SessionID)
	}
}

func (dm *DesktopManager) openSession(ctx context.Context, send func(agentproto.Frame) error, frame agentproto.Frame) {
	sid := frame.SessionID
	if sid == "" {
		return
	}
	opts := desktopOpenOpts{FPS: 12, Quality: 70, MaxWidth: 0, MaxHeight: 0}
	if len(frame.Payload) > 0 {
		_ = json.Unmarshal(frame.Payload, &opts)
	}
	if opts.FPS <= 0 || opts.FPS > 60 {
		opts.FPS = 12
	}
	if opts.Quality < 10 || opts.Quality > 95 {
		opts.Quality = 70
	}
	if opts.MaxWidth < 0 || opts.MaxWidth > 7680 {
		opts.MaxWidth = 1440
	}
	if opts.MaxHeight < 0 || opts.MaxHeight > 4320 {
		opts.MaxHeight = 0
	}

	sources := desktop.Sources()
	activeSource := opts.Source
	capturer, err := desktop.OpenCapturer(activeSource)
	if err != nil && activeSource != "" {
		slog.Warn("requested desktop source unavailable, falling back to default", "sessionId", sid, "source", activeSource, "error", err)
		activeSource = ""
		capturer, err = desktop.OpenCapturer("")
	}
	if err != nil {
		slog.Warn("desktop capture unavailable", "sessionId", sid, "error", err)
		_ = send(agentproto.Frame{
			Type:      agentproto.FrameDesktopClosed,
			SessionID: sid,
			Error:     "无法打开桌面采集: " + err.Error(),
		})
		return
	}
	defer capturer.Close()

	var input desktop.Input
	inputBackendName := ""
	if !opts.Thumbnail {
		if in, inErr := desktop.OpenInput(opts.InputBackend); inErr == nil {
			in.SetBounds(capturer.Bounds())
			input = in
			inputBackendName = in.Backend()
		} else {
			slog.Info("desktop input unavailable, view-only session", "sessionId", sid, "error", inErr)
		}
	}

	sessCtx, cancel := context.WithCancel(ctx)
	sess := &desktopSession{cancel: cancel, input: input}

	dm.mu.Lock()
	if old, ok := dm.sessions[sid]; ok {
		old.cancel()
	}
	dm.sessions[sid] = sess
	dm.mu.Unlock()

	defer func() {
		dm.closeSession(sid)
		if input != nil {
			_ = input.Close()
		}
	}()

	interval := time.Second / time.Duration(opts.FPS)
	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	var jpegBuf bytes.Buffer
	var scaled *image.RGBA
	sentSources := false

	emitFrame := func() bool {
		img, err := capturer.Capture()
		if err != nil || img == nil {
			return true
		}
		srcBounds := img.Bounds()
		srcW, srcH := srcBounds.Dx(), srcBounds.Dy()
		if srcW <= 0 || srcH <= 0 {
			return true
		}

		outImg := img
		outW, outH := srcW, srcH
		scale := 1.0
		if opts.MaxWidth > 0 && srcW > opts.MaxWidth {
			if s := float64(opts.MaxWidth) / float64(srcW); s < scale {
				scale = s
			}
		}
		if opts.MaxHeight > 0 && srcH > opts.MaxHeight {
			if s := float64(opts.MaxHeight) / float64(srcH); s < scale {
				scale = s
			}
		}
		if scale < 0.999 {
			outW = int(float64(srcW) * scale)
			outH = int(float64(srcH) * scale)
			if outW < 1 {
				outW = 1
			}
			if outH < 1 {
				outH = 1
			}
			if scaled == nil || scaled.Bounds().Dx() != outW || scaled.Bounds().Dy() != outH {
				scaled = image.NewRGBA(image.Rect(0, 0, outW, outH))
			}
			xdraw.ApproxBiLinear.Scale(scaled, scaled.Bounds(), img, srcBounds, xdraw.Src, nil)
			outImg = scaled
		}

		jpegBuf.Reset()
		if err := jpeg.Encode(&jpegBuf, outImg, &jpeg.Options{Quality: opts.Quality}); err != nil {
			return true
		}
		metaMap := map[string]interface{}{
			"width":        outW,
			"height":       outH,
			"sourceWidth":  srcW,
			"sourceHeight": srcH,
			"format":       "jpeg",
			"viewOnly":     input == nil,
			"inputBackend": inputBackendName,
			"source":       activeSource,
			"ts":           time.Now().UnixMilli(),
		}
		if !sentSources {
			metaMap["sources"] = sources
			sentSources = true
		}
		meta, _ := json.Marshal(metaMap)
		if err := send(agentproto.Frame{
			Type:      agentproto.FrameDesktopFrame,
			SessionID: sid,
			Payload:   meta,
			Data:      base64.StdEncoding.EncodeToString(jpegBuf.Bytes()),
		}); err != nil {
			return false
		}
		return true
	}

	// Send first frame immediately so the viewport paints without waiting a tick.
	if !emitFrame() {
		return
	}

	for {
		select {
		case <-sessCtx.Done():
			return
		case <-ticker.C:
			if !emitFrame() {
				return
			}
		}
	}
}

func (dm *DesktopManager) applyInput(sid string, payload json.RawMessage) {
	if sid == "" || len(payload) == 0 {
		return
	}
	dm.mu.Lock()
	sess := dm.sessions[sid]
	dm.mu.Unlock()
	if sess == nil {
		return
	}
	var ev desktop.InputEvent
	if err := json.Unmarshal(payload, &ev); err != nil || ev.Type == "" {
		return
	}
	sess.inMu.Lock()
	defer sess.inMu.Unlock()
	if sess.input != nil {
		_ = sess.input.Apply(ev)
	}
}

func (dm *DesktopManager) closeSession(sid string) {
	dm.mu.Lock()
	sess := dm.sessions[sid]
	delete(dm.sessions, sid)
	dm.mu.Unlock()
	if sess != nil {
		sess.cancel()
	}
}
