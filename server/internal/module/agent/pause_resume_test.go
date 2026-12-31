package agentmod

import (
	"context"
	"testing"
	"time"
)

func TestActiveRunPauseResumeAndCancel(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	run := newActiveRun(1, 10, "ask", cancel)

	if run.IsPaused() {
		t.Fatal("new run should not be paused")
	}
	if !run.Pause() {
		t.Fatal("Pause should transition to paused")
	}
	if run.Pause() {
		t.Fatal("second Pause should be a no-op")
	}

	unblocked := make(chan error, 1)
	go func() {
		unblocked <- run.waitIfPaused(ctx)
	}()

	select {
	case err := <-unblocked:
		t.Fatalf("waitIfPaused should block while paused, returned %v", err)
	case <-time.After(30 * time.Millisecond):
	}

	if !run.Resume() {
		t.Fatal("Resume should wake paused run")
	}
	select {
	case err := <-unblocked:
		if err != nil {
			t.Fatalf("waitIfPaused returned error after Resume: %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("waitIfPaused did not unblock after Resume")
	}

	events, _, _ := run.readFrom(0)
	if len(events) != 2 || events[0].Event != "run_paused" || events[1].Event != "run_resumed" {
		t.Fatalf("unexpected pause/resume events: %+v", events)
	}

	// Context cancellation unblocks a paused waiter cleanly.
	if !run.Pause() {
		t.Fatal("Pause should succeed again")
	}
	cancelCtx, cancelWait := context.WithCancel(context.Background())
	canceled := make(chan error, 1)
	go func() {
		canceled <- run.waitIfPaused(cancelCtx)
	}()
	cancelWait()
	select {
	case err := <-canceled:
		if err == nil {
			t.Fatal("expected context.Canceled from waitIfPaused")
		}
	case <-time.After(time.Second):
		t.Fatal("waitIfPaused did not unblock on context cancel")
	}
}
