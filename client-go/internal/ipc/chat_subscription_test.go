//go:build linux

package ipc_test

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"auroraops-client/internal/ipc"
	"auroraops-client/internal/state"
)

func TestChatSubscriptionSignalsPersistedChanges(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	dir := t.TempDir()
	store, err := state.Open(filepath.Join(dir, "state"))
	if err != nil {
		t.Fatal(err)
	}
	addr := filepath.Join(dir, "ipc.sock")
	server := ipc.NewServer(addr, ipc.AccessPolicy{}, nil)
	server.SetEventSubscription(store.ChatChanged, store.StateChanged)
	ready := make(chan struct{})
	stopped := make(chan error, 1)
	go func() { stopped <- server.ServeReady(ctx, func() { close(ready) }) }()
	select {
	case <-ready:
	case err := <-stopped:
		t.Fatalf("IPC service did not start: %v", err)
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}

	events := make(chan ipc.Event, 2)
	failed := make(chan error, 1)
	go func() {
		failed <- ipc.NewClient(addr).SubscribeEvents(ctx, func(event ipc.Event) { events <- event })
	}()
	awaitEvent := func(want ipc.Event) {
		t.Helper()
		select {
		case got := <-events:
			if got != want {
				t.Fatalf("event = %q, want %q", got, want)
			}
		case err := <-failed:
			t.Fatalf("subscription closed: %v", err)
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}
	awaitEvent(ipc.EventSnapshot)
	if err := store.AppendChatMessage(state.ChatMessage{ID: 1, Direction: "s2c"}, true); err != nil {
		t.Fatal(err)
	}
	awaitEvent(ipc.EventChat)
	store.NotifyStateChanged()
	awaitEvent(ipc.EventState)
	messages, unread := store.ChatSnapshot()
	if len(messages) != 1 || unread != 1 {
		t.Fatalf("unexpected state after notification: %v, unread=%d", messages, unread)
	}
	cancel()
	if err := <-stopped; err != nil {
		t.Fatal(err)
	}
}
