package agent

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"hash/fnv"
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
	FPS              int    `json:"fps"`
	Quality          int    `json:"quality"`
	MaxWidth         int    `json:"maxWidth"`
	MaxHeight        int    `json:"maxHeight"`
	Source           string `json:"source"`
	InputBackend     string `json:"inputBackend"`
	Thumbnail        bool   `json:"thumbnail"`
	PreventSleep     bool   `json:"preventSleep"`
	LockOnDisconnect bool   `json:"lockOnDisconnect"`
}

type desktopConfigPatch struct {
	RequestID        *uint32 `json:"requestId,omitempty"`
	FPS              *int    `json:"fps,omitempty"`
	Quality          *int    `json:"quality,omitempty"`
	MaxWidth         *int    `json:"maxWidth,omitempty"`
	MaxHeight        *int    `json:"maxHeight,omitempty"`
	Source           *string `json:"source,omitempty"`
	PreventSleep     *bool   `json:"preventSleep,omitempty"`
	LockOnDisconnect *bool   `json:"lockOnDisconnect,omitempty"`
}

// isNewerDesktopRequestID checks whether next should supersede prev using
// 32-bit wrap-around semantics. RequestID == 0 is treated as unsequenced
// (legacy caller) and is always accepted.
func isNewerDesktopRequestID(prev, next uint32) bool {
	if next == 0 {
		return true
	}
	if prev == 0 {
		return true
	}
	return next != prev && (next-prev) < 0x80000000
}

type desktopPatchResult struct {
	Applied             bool
	FPSChanged          bool
	PausedChanged       bool
	PreventSleepChanged bool
}

func applyDesktopConfigPatch(opts *desktopOpenOpts, paused *bool, lastRequestID *uint32, patch desktopConfigPatch) desktopPatchResult {
	if patch.RequestID != nil && *patch.RequestID != 0 {
		if !isNewerDesktopRequestID(*lastRequestID, *patch.RequestID) {
			return desktopPatchResult{}
		}
		*lastRequestID = *patch.RequestID
	}
	res := desktopPatchResult{Applied: true}
	if patch.FPS != nil {
		if *patch.FPS == 0 {
			if !*paused {
				*paused = true
				res.PausedChanged = true
			}
		} else if *patch.FPS >= 1 && *patch.FPS <= 60 {
			if *paused {
				*paused = false
				res.PausedChanged = true
			}
			if *patch.FPS != opts.FPS {
				opts.FPS = *patch.FPS
				res.FPSChanged = true
			}
		}
	}
	if patch.Quality != nil && *patch.Quality >= 10 && *patch.Quality <= 95 {
		opts.Quality = *patch.Quality
	}
	if patch.MaxWidth != nil && *patch.MaxWidth >= 0 && *patch.MaxWidth <= 7680 {
		opts.MaxWidth = *patch.MaxWidth
	}
	if patch.MaxHeight != nil && *patch.MaxHeight >= 0 && *patch.MaxHeight <= 4320 {
		opts.MaxHeight = *patch.MaxHeight
	}
	if patch.PreventSleep != nil && *patch.PreventSleep != opts.PreventSleep {
		opts.PreventSleep = *patch.PreventSleep
		res.PreventSleepChanged = true
	}
	if patch.LockOnDisconnect != nil {
		opts.LockOnDisconnect = *patch.LockOnDisconnect
	}
	return res
}

type desktopClipboardMsg struct {
	Action  string   `json:"action"` // "write" | "read" | "file_offer" | "file_pull"
	Text    string   `json:"text,omitempty"`
	OfferID string   `json:"offerId,omitempty"`
	Name    string   `json:"name,omitempty"`
	Paths   []string `json:"paths,omitempty"`
}

type desktopSession struct {
	cancel    context.CancelFunc
	configCh  chan desktopConfigPatch
	input     desktop.Input
	inMu      sync.Mutex
	boundsMin image.Point
}

// DesktopManager owns active screen-capture, audio loopback, clipboard guard,
// and remote-input sessions.
type DesktopManager struct {
	mu        sync.Mutex
	sessions  map[string]*desktopSession
	clipboard *ClipboardGuard
	audio     *AudioLoopbackManager
}

func NewDesktopManager() *DesktopManager {
	return &DesktopManager{
		sessions:  make(map[string]*desktopSession),
		clipboard: NewClipboardGuard(),
		audio:     NewAudioLoopbackManager(),
	}
}

func (dm *DesktopManager) HandleFrame(ctx context.Context, send func(agentproto.Frame) error, frame agentproto.Frame) {
	switch frame.Type {
	case agentproto.FrameDesktopOpen:
		go dm.openSession(ctx, send, frame)
	case agentproto.FrameDesktopConfig:
		dm.reconfigureSession(frame.SessionID, frame.Payload)
	case agentproto.FrameDesktopInput:
		dm.applyInput(frame.SessionID, frame.Payload)
	case agentproto.FrameDesktopClipboard:
		go dm.handleClipboard(ctx, send, frame)
	case agentproto.FrameDesktopAudioCtrl:
		dm.audio.HandleControl(ctx, send, frame.SessionID, frame.Payload)
	case agentproto.FrameDesktopClose:
		dm.closeSession(frame.SessionID)
	}
}

func clampDesktopOpts(opts *desktopOpenOpts) {
	if opts.FPS <= 0 || opts.FPS > 60 {
		opts.FPS = 12
	}
	if opts.Quality < 10 || opts.Quality > 95 {
		opts.Quality = 78
	}
	if opts.MaxWidth < 0 || opts.MaxWidth > 7680 {
		opts.MaxWidth = 1920
	}
	if opts.MaxHeight < 0 || opts.MaxHeight > 4320 {
		opts.MaxHeight = 0
	}
}

func (dm *DesktopManager) openSession(ctx context.Context, send func(agentproto.Frame) error, frame agentproto.Frame) {
	sid := frame.SessionID
	if sid == "" {
		return
	}
	opts := desktopOpenOpts{FPS: 12, Quality: 78, MaxWidth: 0, MaxHeight: 0}
	if len(frame.Payload) > 0 {
		_ = json.Unmarshal(frame.Payload, &opts)
	}
	clampDesktopOpts(&opts)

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
	defer func() {
		if capturer != nil {
			_ = capturer.Close()
		}
	}()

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
	sess := &desktopSession{
		cancel:    cancel,
		configCh:  make(chan desktopConfigPatch, 8),
		input:     input,
		boundsMin: capturer.Bounds().Min,
	}

	dm.mu.Lock()
	if old, ok := dm.sessions[sid]; ok {
		old.cancel()
	}
	dm.sessions[sid] = sess
	dm.mu.Unlock()

	var powerLease *desktop.PowerInhibitLease
	if opts.PreventSleep && !opts.Thumbnail {
		powerLease = desktop.AcquirePowerInhibit("AuroraOps remote desktop session")
	}

	defer func() {
		if powerLease != nil {
			powerLease.Release()
		}
		if opts.LockOnDisconnect && !opts.Thumbnail {
			_ = desktop.LockWorkstation()
		}
		dm.closeSession(sid)
		sess.inMu.Lock()
		if sess.input != nil {
			_ = sess.input.Close()
			sess.input = nil
		}
		sess.inMu.Unlock()
	}()

	ticker := time.NewTicker(time.Second / time.Duration(opts.FPS))
	defer ticker.Stop()

	var jpegBuf bytes.Buffer
	var scaled *image.RGBA
	sentSources := false
	var lastFrameHash uint64
	var lastEmitAt time.Time

	emitFrame := func(force bool) bool {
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
			xdraw.BiLinear.Scale(scaled, scaled.Bounds(), img, srcBounds, xdraw.Src, nil)
			outImg = scaled
		}

		jpegBuf.Reset()
		if err := jpeg.Encode(&jpegBuf, outImg, &jpeg.Options{Quality: opts.Quality}); err != nil {
			return true
		}
		rawBytes := jpegBuf.Bytes()
		h := fnv.New64a()
		_, _ = h.Write(rawBytes)
		sum := h.Sum64()
		now := time.Now()
		if !force && sum == lastFrameHash && now.Sub(lastEmitAt) < 2*time.Second {
			return true
		}
		lastFrameHash = sum
		lastEmitAt = now

		capBounds := capturer.Bounds()
		metaMap := map[string]interface{}{
			"width":        outW,
			"height":       outH,
			"sourceWidth":  srcW,
			"sourceHeight": srcH,
			"boundsX":      capBounds.Min.X,
			"boundsY":      capBounds.Min.Y,
			"format":       "jpeg",
			"viewOnly":     input == nil,
			"inputBackend": inputBackendName,
			"source":       activeSource,
			"ts":           now.UnixMilli(),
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
			Data:      base64.StdEncoding.EncodeToString(rawBytes),
		}); err != nil {
			return false
		}
		return true
	}

	// Send first frame immediately so the viewport paints without waiting a tick.
	if !emitFrame(true) {
		return
	}

	paused := false
	var lastRequestID uint32

	for {
		select {
		case <-sessCtx.Done():
			return
		case patch := <-sess.configCh:
			res := applyDesktopConfigPatch(&opts, &paused, &lastRequestID, patch)
			if !res.Applied {
				continue
			}
			if res.PreventSleepChanged && !opts.Thumbnail {
				if opts.PreventSleep {
					if powerLease == nil || !powerLease.Active() {
						powerLease = desktop.AcquirePowerInhibit("AuroraOps remote desktop session")
					}
				} else if powerLease != nil {
					powerLease.Release()
					powerLease = nil
				}
			}
			sourceChanged := false
			if patch.Source != nil && *patch.Source != activeSource {
				nextSource := *patch.Source
				if nextCap, openErr := desktop.OpenCapturer(nextSource); openErr == nil {
					_ = capturer.Close()
					capturer = nextCap
					activeSource = nextSource
					sourceChanged = true
					newBounds := capturer.Bounds()
					sess.inMu.Lock()
					sess.boundsMin = newBounds.Min
					if sess.input != nil {
						sess.input.SetBounds(newBounds)
					}
					sess.inMu.Unlock()
				} else {
					slog.Warn("live desktop source switch failed", "sessionId", sid, "source", nextSource, "error", openErr)
				}
			}
			if paused {
				ticker.Stop()
				continue
			}
			if res.FPSChanged || res.PausedChanged {
				ticker.Reset(time.Second / time.Duration(opts.FPS))
			}
			if sourceChanged {
				sources = desktop.Sources()
				sentSources = false
			}
			// Emit updated frame immediately so visual feedback is instant.
			if !emitFrame(true) {
				return
			}
		case <-ticker.C:
			if paused {
				continue
			}
			if !emitFrame(false) {
				return
			}
		}
	}
}

func (dm *DesktopManager) reconfigureSession(sid string, payload json.RawMessage) {
	if sid == "" || len(payload) == 0 {
		return
	}
	var patch desktopConfigPatch
	if err := json.Unmarshal(payload, &patch); err != nil {
		return
	}
	dm.mu.Lock()
	sess := dm.sessions[sid]
	dm.mu.Unlock()
	if sess == nil {
		return
	}
	select {
	case sess.configCh <- patch:
	default:
		// Drop stale pending patch and enqueue latest
		select {
		case <-sess.configCh:
		default:
		}
		select {
		case sess.configCh <- patch:
		default:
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
		if ev.Type == "mouse_move" || ev.Type == "mouse_down" || ev.Type == "mouse_up" || ev.Type == "wheel" {
			ev.X += sess.boundsMin.X
			ev.Y += sess.boundsMin.Y
		}
		_ = sess.input.Apply(ev)
	}
}

func (dm *DesktopManager) handleClipboard(ctx context.Context, send func(agentproto.Frame) error, frame agentproto.Frame) {
	if frame.SessionID == "" || len(frame.Payload) == 0 {
		return
	}
	var req desktopClipboardMsg
	if err := json.Unmarshal(frame.Payload, &req); err != nil {
		return
	}
	switch req.Action {
	case "write":
		if err := writeHostClipboard(ctx, req.Text); err != nil {
			res, _ := json.Marshal(map[string]any{"action": "write", "ok": false, "error": err.Error()})
			_ = send(agentproto.Frame{Type: agentproto.FrameDesktopClipboard, SessionID: frame.SessionID, Payload: res})
			return
		}
		if dm.clipboard != nil {
			dm.clipboard.RecordRemoteWrite(req.Text, time.Now())
		}
		res, _ := json.Marshal(map[string]any{"action": "write", "ok": true})
		_ = send(agentproto.Frame{Type: agentproto.FrameDesktopClipboard, SessionID: frame.SessionID, Payload: res})
	case "read":
		txt, err := readHostClipboard(ctx)
		if err != nil {
			res, _ := json.Marshal(map[string]any{"action": "read", "ok": false, "error": err.Error()})
			_ = send(agentproto.Frame{Type: agentproto.FrameDesktopClipboard, SessionID: frame.SessionID, Payload: res})
			return
		}
		if dm.clipboard != nil && dm.clipboard.ShouldSuppressEcho(txt, time.Now()) {
			res, _ := json.Marshal(map[string]any{"action": "read", "ok": true, "suppressed": true})
			_ = send(agentproto.Frame{Type: agentproto.FrameDesktopClipboard, SessionID: frame.SessionID, Payload: res})
			return
		}
		res, _ := json.Marshal(map[string]any{"action": "read", "ok": true, "text": txt})
		_ = send(agentproto.Frame{Type: agentproto.FrameDesktopClipboard, SessionID: frame.SessionID, Payload: res})
	case "file_offer":
		if dm.clipboard == nil {
			return
		}
		offerID, entries := dm.clipboard.RegisterFileOffer(req.Paths, time.Now())
		res, _ := json.Marshal(map[string]any{"action": "file_offer", "ok": offerID != "", "offerId": offerID, "files": entries})
		_ = send(agentproto.Frame{Type: agentproto.FrameDesktopClipboard, SessionID: frame.SessionID, Payload: res})
	case "file_pull":
		if dm.clipboard == nil {
			return
		}
		data, err := dm.clipboard.PullOfferedFile(req.OfferID, req.Name, time.Now())
		if err != nil {
			res, _ := json.Marshal(map[string]any{"action": "file_pull", "ok": false, "offerId": req.OfferID, "name": req.Name, "error": err.Error()})
			_ = send(agentproto.Frame{Type: agentproto.FrameDesktopClipboard, SessionID: frame.SessionID, Payload: res})
			return
		}
		res, _ := json.Marshal(map[string]any{"action": "file_pull", "ok": true, "offerId": req.OfferID, "name": req.Name, "size": len(data)})
		_ = send(agentproto.Frame{
			Type:      agentproto.FrameDesktopClipboard,
			SessionID: frame.SessionID,
			Payload:   res,
			Data:      base64.StdEncoding.EncodeToString(data),
		})
	}
}

func (dm *DesktopManager) closeSession(sid string) {
	if dm.audio != nil {
		dm.audio.Stop(sid)
	}
	dm.mu.Lock()
	sess := dm.sessions[sid]
	delete(dm.sessions, sid)
	dm.mu.Unlock()
	if sess != nil {
		sess.cancel()
	}
}
