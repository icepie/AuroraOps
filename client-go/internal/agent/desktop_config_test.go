package agent

import "testing"

func TestDesktopConfigPatchPauseAndRequestID(t *testing.T) {
	opts := desktopOpenOpts{FPS: 12, Quality: 78}
	paused := false
	var lastReq uint32

	zero := 0
	req1 := uint32(1)
	res := applyDesktopConfigPatch(&opts, &paused, &lastReq, desktopConfigPatch{
		RequestID: &req1,
		FPS:       &zero,
	})
	if !res.Applied || !res.PausedChanged || !paused {
		t.Fatalf("expected fps=0 to pause stream, got %+v paused=%v", res, paused)
	}
	if opts.FPS != 12 {
		t.Fatalf("expected paused stream to retain previous fps=12, got %d", opts.FPS)
	}

	// Duplicate/stale requestId must be ignored.
	fps30 := 30
	res = applyDesktopConfigPatch(&opts, &paused, &lastReq, desktopConfigPatch{
		RequestID: &req1,
		FPS:       &fps30,
	})
	if res.Applied || !paused {
		t.Fatalf("expected stale requestId to be ignored, got %+v paused=%v", res, paused)
	}

	// Newer requestId resumes with new fps.
	req2 := uint32(2)
	res = applyDesktopConfigPatch(&opts, &paused, &lastReq, desktopConfigPatch{
		RequestID: &req2,
		FPS:       &fps30,
	})
	if !res.Applied || !res.PausedChanged || !res.FPSChanged || paused || opts.FPS != 30 {
		t.Fatalf("expected resume with fps=30, got %+v paused=%v fps=%d", res, paused, opts.FPS)
	}

	// 32-bit wrap-around: 0xFFFFFFFF -> 1 is newer.
	if !isNewerDesktopRequestID(0xFFFFFFFF, 1) {
		t.Fatalf("expected wrap-around 0xFFFFFFFF -> 1 to be newer")
	}
	if isNewerDesktopRequestID(1, 0xFFFFFFFF) {
		t.Fatalf("expected 0xFFFFFFFF after 1 to be stale")
	}
}
