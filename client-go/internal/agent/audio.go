package agent

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"os/exec"
	"runtime"
	"sync"
	"time"

	"auroraops-client/internal/agentproto"
)

const (
	defaultAudioSampleRate = 48000
	defaultAudioChannels   = 2
	audioFrameDurationMS   = 20
	// 48000 Hz * 2 channels * 2 bytes (s16le) * 20ms = 3840 bytes per chunk.
	defaultAudioChunkBytes = defaultAudioSampleRate * defaultAudioChannels * 2 * audioFrameDurationMS / 1000
)

type desktopAudioCtrlMsg struct {
	Enabled    bool `json:"enabled"`
	SampleRate int  `json:"sampleRate,omitempty"`
	Channels   int  `json:"channels,omitempty"`
}

// DesktopAudioMeta describes a raw PCM16LE audio chunk streamed to the browser.
type DesktopAudioMeta struct {
	Format     string `json:"format"`
	SampleRate int    `json:"sampleRate"`
	Channels   int    `json:"channels"`
	TS         int64  `json:"ts"`
}

// BuildDesktopAudioMeta returns normalized audio chunk metadata.
func BuildDesktopAudioMeta(sampleRate, channels int, now time.Time) DesktopAudioMeta {
	if sampleRate <= 0 {
		sampleRate = defaultAudioSampleRate
	}
	if channels != 1 && channels != 2 {
		channels = defaultAudioChannels
	}
	return DesktopAudioMeta{
		Format:     "pcm_s16le",
		SampleRate: sampleRate,
		Channels:   channels,
		TS:         now.UnixMilli(),
	}
}

// AudioLoopbackManager manages optional one-way system audio loopback streams
// keyed by desktop session ID.
type AudioLoopbackManager struct {
	mu      sync.Mutex
	cancels map[string]context.CancelFunc
}

func NewAudioLoopbackManager() *AudioLoopbackManager {
	return &AudioLoopbackManager{
		cancels: make(map[string]context.CancelFunc),
	}
}

func (am *AudioLoopbackManager) HandleControl(
	ctx context.Context,
	send func(agentproto.Frame) error,
	sid string,
	payload json.RawMessage,
) {
	if sid == "" {
		return
	}
	var ctrl desktopAudioCtrlMsg
	_ = json.Unmarshal(payload, &ctrl)
	if !ctrl.Enabled {
		am.Stop(sid)
		return
	}
	am.Start(ctx, send, sid, ctrl.SampleRate, ctrl.Channels)
}

func (am *AudioLoopbackManager) Start(
	ctx context.Context,
	send func(agentproto.Frame) error,
	sid string,
	sampleRate int,
	channels int,
) {
	am.Stop(sid)
	if sampleRate <= 0 {
		sampleRate = defaultAudioSampleRate
	}
	if channels != 1 && channels != 2 {
		channels = defaultAudioChannels
	}
	runCtx, cancel := context.WithCancel(ctx)
	am.mu.Lock()
	am.cancels[sid] = cancel
	am.mu.Unlock()

	go func() {
		defer am.Stop(sid)
		streamSystemAudioLoopback(runCtx, send, sid, sampleRate, channels)
	}()
}

func (am *AudioLoopbackManager) Stop(sid string) {
	am.mu.Lock()
	cancel := am.cancels[sid]
	delete(am.cancels, sid)
	am.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (am *AudioLoopbackManager) CloseAll() {
	am.mu.Lock()
	cancels := am.cancels
	am.cancels = make(map[string]context.CancelFunc)
	am.mu.Unlock()
	for _, cancel := range cancels {
		cancel()
	}
}

func streamSystemAudioLoopback(
	ctx context.Context,
	send func(agentproto.Frame) error,
	sid string,
	sampleRate int,
	channels int,
) {
	if runtime.GOOS != "linux" {
		slog.Info("one-way system audio loopback requires platform helper on this OS", "os", runtime.GOOS, "sessionId", sid)
		return
	}
	cmd := buildLinuxMonitorCaptureCmd(ctx, sampleRate, channels)
	if cmd == nil {
		slog.Warn("no PulseAudio/PipeWire loopback recorder (parec/pw-record) found", "sessionId", sid)
		return
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return
	}
	if err := cmd.Start(); err != nil {
		slog.Warn("failed to start Linux audio loopback capture", "sessionId", sid, "error", err)
		return
	}
	defer func() {
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
		_ = cmd.Wait()
	}()

	chunkSize := sampleRate * channels * 2 * audioFrameDurationMS / 1000
	if chunkSize <= 0 {
		chunkSize = defaultAudioChunkBytes
	}
	buf := make([]byte, chunkSize)
	for {
		n, err := io.ReadFull(stdout, buf)
		if n > 0 {
			meta, _ := json.Marshal(BuildDesktopAudioMeta(sampleRate, channels, time.Now()))
			if sendErr := send(agentproto.Frame{
				Type:      agentproto.FrameDesktopAudio,
				SessionID: sid,
				Payload:   meta,
				Data:      base64.StdEncoding.EncodeToString(buf[:n]),
			}); sendErr != nil {
				return
			}
		}
		if err != nil {
			return
		}
	}
}

func buildLinuxMonitorCaptureCmd(ctx context.Context, sampleRate, channels int) *exec.Cmd {
	rateStr := jsonNumber(sampleRate)
	chStr := jsonNumber(channels)
	if path, err := exec.LookPath("parec"); err == nil {
		return exec.CommandContext(
			ctx,
			path,
			"--format=s16le",
			"--rate="+rateStr,
			"--channels="+chStr,
			"--raw",
			"--device=@DEFAULT_MONITOR@",
		)
	}
	if path, err := exec.LookPath("pw-record"); err == nil {
		return exec.CommandContext(
			ctx,
			path,
			"--format=s16",
			"--rate="+rateStr,
			"--channels="+chStr,
			"--raw",
			"-P", "stream.capture.sink=true",
			"-",
		)
	}
	return nil
}

func jsonNumber(v int) string {
	b, _ := json.Marshal(v)
	return string(b)
}
