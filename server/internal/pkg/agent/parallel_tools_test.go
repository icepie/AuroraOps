package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"sync/atomic"
	"testing"
	"time"
)

type parallelStubTool struct {
	name      string
	readOnly  bool
	dangerous bool
	delay     time.Duration
	active    *atomic.Int32
	maxActive *atomic.Int32
}

func (t *parallelStubTool) Name() string        { return t.name }
func (t *parallelStubTool) Description() string { return "stub" }
func (t *parallelStubTool) Schema() json.RawMessage {
	return json.RawMessage(`{"type":"object","properties":{"id":{"type":"string"}},"additionalProperties":false}`)
}
func (t *parallelStubTool) ReadOnly() bool  { return t.readOnly }
func (t *parallelStubTool) Dangerous() bool { return t.dangerous }
func (t *parallelStubTool) Execute(ctx context.Context, args json.RawMessage) (string, error) {
	cur := t.active.Add(1)
	for {
		prev := t.maxActive.Load()
		if cur <= prev || t.maxActive.CompareAndSwap(prev, cur) {
			break
		}
	}
	defer t.active.Add(-1)
	select {
	case <-time.After(t.delay):
	case <-ctx.Done():
		return "", ctx.Err()
	}
	var in struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(args, &in)
	return fmt.Sprintf("ok:%s:%s", t.name, in.ID), nil
}

func TestExecuteToolCallsRunsReadOnlyInParallelAndPreservesOrder(t *testing.T) {
	var active, maxActive atomic.Int32
	ro := &parallelStubTool{
		name:      "ro_tool",
		readOnly:  true,
		delay:     60 * time.Millisecond,
		active:    &active,
		maxActive: &maxActive,
	}
	wr := &parallelStubTool{
		name:      "write_tool",
		readOnly:  false,
		dangerous: true,
		delay:     20 * time.Millisecond,
		active:    &active,
		maxActive: &maxActive,
	}

	sess := New(Config{Tools: []Tool{ro, wr}})
	calls := []ToolCall{
		{ID: "c1", Name: "ro_tool", Arguments: `{"id":"1"}`},
		{ID: "c2", Name: "ro_tool", Arguments: `{"id":"2"}`},
		{ID: "c3", Name: "ro_tool", Arguments: `{"id":"3"}`},
		{ID: "c4", Name: "write_tool", Arguments: `{"id":"4"}`},
	}

	var endOrder []string
	msgs := sess.executeToolCalls(context.Background(), calls, func(ev Event) {
		if ev.Type == EventToolEnd {
			endOrder = append(endOrder, ev.ToolID)
		}
	})

	if maxActive.Load() < 2 {
		t.Fatalf("expected concurrent execution for read-only batch, maxActive=%d", maxActive.Load())
	}
	if len(msgs) != 4 {
		t.Fatalf("expected 4 tool messages, got %d", len(msgs))
	}
	wantIDs := []string{"c1", "c2", "c3", "c4"}
	for i, want := range wantIDs {
		if msgs[i].ToolCallID != want {
			t.Fatalf("msg[%d].ToolCallID = %s, want %s", i, msgs[i].ToolCallID, want)
		}
		if endOrder[i] != want {
			t.Fatalf("endOrder[%d] = %s, want %s", i, endOrder[i], want)
		}
	}
}

func TestExecuteToolCallsSerializesWhenApproveAllEnabled(t *testing.T) {
	var active, maxActive atomic.Int32
	ro := &parallelStubTool{
		name:      "ro_tool",
		readOnly:  true,
		delay:     25 * time.Millisecond,
		active:    &active,
		maxActive: &maxActive,
	}
	sess := New(Config{
		Tools:      []Tool{ro},
		Approve:    func(ToolCall, json.RawMessage) (bool, error) { return true, nil },
		ApproveAll: func() bool { return true },
	})
	calls := []ToolCall{
		{ID: "c1", Name: "ro_tool", Arguments: `{"id":"1"}`},
		{ID: "c2", Name: "ro_tool", Arguments: `{"id":"2"}`},
	}
	msgs := sess.executeToolCalls(context.Background(), calls, func(Event) {})
	if len(msgs) != 2 {
		t.Fatalf("expected 2 tool messages, got %d", len(msgs))
	}
	if maxActive.Load() != 1 {
		t.Fatalf("expected serial execution under ApproveAll, maxActive=%d", maxActive.Load())
	}
}

type argAwareStubTool struct {
	parallelStubTool
}

func (t *argAwareStubTool) Schema() json.RawMessage {
	return json.RawMessage(`{"type":"object","properties":{"mode":{"type":"string"}},"additionalProperties":false}`)
}

func (t *argAwareStubTool) CanRunConcurrently(args json.RawMessage) bool {
	var in struct {
		Mode string `json:"mode"`
	}
	_ = json.Unmarshal(args, &in)
	return in.Mode == "readonly"
}

func TestExecuteToolCallsSupportsArgAwareSubagentFanout(t *testing.T) {
	var active, maxActive atomic.Int32
	sub := &argAwareStubTool{
		parallelStubTool: parallelStubTool{
			name:      "subagent",
			dangerous: true,
			delay:     60 * time.Millisecond,
			active:    &active,
			maxActive: &maxActive,
		},
	}
	// In auto mode (Approve == nil), read-only subagents fan out concurrently.
	sess := New(Config{Tools: []Tool{sub}})
	calls := []ToolCall{
		{ID: "s1", Name: "subagent", Arguments: `{"mode":"readonly"}`},
		{ID: "s2", Name: "subagent", Arguments: `{"mode":"readonly"}`},
	}
	msgs := sess.executeToolCalls(context.Background(), calls, func(Event) {})
	if len(msgs) != 2 || msgs[0].ToolCallID != "s1" || msgs[1].ToolCallID != "s2" {
		t.Fatalf("unexpected tool messages: %+v", msgs)
	}
	if maxActive.Load() < 2 {
		t.Fatalf("expected concurrent read-only subagent fanout, maxActive=%d", maxActive.Load())
	}

	// Mutating subagent arguments stay serial even in auto mode.
	maxActive.Store(0)
	writeCalls := []ToolCall{
		{ID: "w1", Name: "subagent", Arguments: `{"mode":"write"}`},
		{ID: "w2", Name: "subagent", Arguments: `{"mode":"write"}`},
	}
	sess.executeToolCalls(context.Background(), writeCalls, func(Event) {})
	if maxActive.Load() != 1 {
		t.Fatalf("expected serial execution for write subagents, maxActive=%d", maxActive.Load())
	}
}
