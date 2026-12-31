package agentmod

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

type capturedEvent struct {
	event   string
	payload gin.H
}

func sseTextServer(t *testing.T, text string) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		chunk := map[string]any{
			"choices": []any{map[string]any{
				"index": 0, "delta": map[string]any{"content": text}, "finish_reason": "stop",
			}},
			"usage": map[string]any{"prompt_tokens": 3, "completion_tokens": 2},
		}
		raw, _ := json.Marshal(chunk)
		fmt.Fprintf(w, "data: %s\n\ndata: [DONE]\n\n", raw)
	}))
}

func TestSubagentPublishesProgressAndResult(t *testing.T) {
	srv := sseTextServer(t, "子任务完成")
	defer srv.Close()
	var events []capturedEvent
	deps := &toolDeps{
		allowedDeviceIDs: map[uint64]bool{},
		subagentEvent: func(event string, payload any) {
			h, _ := payload.(gin.H)
			events = append(events, capturedEvent{event: event, payload: h})
		},
	}
	cfg := OpsAgentConfig{API: "openai-completions", BaseURL: srv.URL, APIKey: "k", Model: "m", MaxTurns: 5, AllowFiles: true}
	tool := &subagentTool{cfg: cfg, deps: deps}
	result, err := tool.Execute(context.Background(), json.RawMessage(`{"task":"总结日志"}`))
	if err != nil {
		t.Fatalf("Execute: %v", err)
	}
	if result != "子任务完成" {
		t.Fatalf("result = %q", result)
	}
	var kinds []string
	for _, ev := range events {
		kinds = append(kinds, ev.event)
	}
	if len(events) < 3 || kinds[0] != "subagent_start" || kinds[len(kinds)-1] != "subagent_end" {
		t.Fatalf("event sequence = %v", kinds)
	}
	start := events[0].payload
	if start["task"] != "总结日志" || start["id"] == "" {
		t.Fatalf("start payload = %+v", start)
	}
	tools, _ := start["tools"].([]string)
	if len(tools) != len(subagentDefaultTools) {
		t.Fatalf("default delegated tools = %v", tools)
	}
	sawText := false
	for _, ev := range events {
		if ev.event == "subagent_update" && ev.payload["kind"] == "text" && ev.payload["id"] == start["id"] {
			sawText = true
		}
	}
	if !sawText {
		t.Fatalf("missing text update: %+v", events)
	}
	end := events[len(events)-1].payload
	if end["ok"] != true || end["result"] != "子任务完成" {
		t.Fatalf("end payload = %+v", end)
	}
}

func TestSubagentErrorReportsFailureEvent(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "boom", http.StatusInternalServerError)
	}))
	defer srv.Close()
	var events []capturedEvent
	deps := &toolDeps{subagentEvent: func(event string, payload any) {
		h, _ := payload.(gin.H)
		events = append(events, capturedEvent{event: event, payload: h})
	}}
	cfg := OpsAgentConfig{API: "openai-completions", BaseURL: srv.URL, APIKey: "k", Model: "m", MaxTurns: 2, AllowFiles: true}
	tool := &subagentTool{cfg: cfg, deps: deps}
	if _, err := tool.Execute(context.Background(), json.RawMessage(`{"task":"会失败"}`)); err == nil {
		t.Fatal("expected error from failing provider")
	}
	if len(events) == 0 || events[len(events)-1].event != "subagent_end" || events[len(events)-1].payload["ok"] != false {
		t.Fatalf("events = %+v", events)
	}
	if events[len(events)-1].payload["error"] == nil {
		t.Fatalf("missing error text: %+v", events[len(events)-1].payload)
	}
}

func TestSubagentPublishesPersistRecord(t *testing.T) {
	srv := sseTextServer(t, "持久化结果")
	defer srv.Close()
	var got *subagentPersistRecord
	deps := &toolDeps{subagentPersist: func(rec subagentPersistRecord) { got = &rec }}
	cfg := OpsAgentConfig{API: "openai-completions", BaseURL: srv.URL, APIKey: "k", Model: "m", MaxTurns: 2, AllowFiles: true}
	tool := &subagentTool{cfg: cfg, deps: deps}
	if _, err := tool.Execute(context.Background(), json.RawMessage(`{"task":"落库任务"}`)); err != nil {
		t.Fatalf("Execute: %v", err)
	}
	if got == nil || !got.Ok || got.Task != "落库任务" || got.Result != "持久化结果" || got.Error != "" {
		t.Fatalf("persist record = %+v", got)
	}
	if got.RunID == "" || len(got.Tools) != len(subagentDefaultTools) || len(got.Messages) == 0 {
		t.Fatalf("persist record missing fields: %+v", got)
	}

	// Failure runs persist with Ok=false and the error text.
	failSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "boom", http.StatusInternalServerError)
	}))
	defer failSrv.Close()
	var failed *subagentPersistRecord
	deps2 := &toolDeps{subagentPersist: func(rec subagentPersistRecord) { failed = &rec }}
	tool2 := &subagentTool{cfg: OpsAgentConfig{API: "openai-completions", BaseURL: failSrv.URL, APIKey: "k", Model: "m", MaxTurns: 1, AllowFiles: true}, deps: deps2}
	if _, err := tool2.Execute(context.Background(), json.RawMessage(`{"task":"失败任务"}`)); err == nil {
		t.Fatal("expected failure")
	}
	if failed == nil || failed.Ok || failed.Error == "" || failed.Task != "失败任务" {
		t.Fatalf("failed persist record = %+v", failed)
	}
}
