package agent

import (
	"testing"
	"time"
)

func TestBuildDesktopAudioMeta(t *testing.T) {
	now := time.UnixMilli(1700000000000)
	meta := BuildDesktopAudioMeta(0, 0, now)
	if meta.Format != "pcm_s16le" || meta.SampleRate != 48000 || meta.Channels != 2 || meta.TS != 1700000000000 {
		t.Fatalf("unexpected default audio meta: %+v", meta)
	}
	mono := BuildDesktopAudioMeta(44100, 1, now)
	if mono.SampleRate != 44100 || mono.Channels != 1 {
		t.Fatalf("unexpected mono audio meta: %+v", mono)
	}
}
