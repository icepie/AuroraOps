package agent

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestSanitizeReplayHistoryCrossProviderAndOrphans(t *testing.T) {
	cfgA := Config{ProviderID: "p1", BaseURL: "https://api.openai.com/v1", Model: "gpt-4o"}
	cfgB := Config{ProviderID: "p2", BaseURL: "https://api.anthropic.com/v1", Model: "claude-sonnet-4"}
	scopeA := providerReplayScope(cfgA)

	history := []Message{
		{Role: "user", Content: "check host"},
		// Orphan tool message before any assistant tool call: must be dropped.
		{Role: "tool", ToolCallID: "orphan_0", Content: "stale"},
		{
			Role:      "assistant",
			Content:   "running",
			Anthropic: &ProviderReplay{Scope: scopeA, Items: []json.RawMessage{json.RawMessage(`{"type":"thinking"}`)}},
			Responses: &ProviderReplay{Scope: scopeA, Items: []json.RawMessage{json.RawMessage(`{"id":"rs_1"}`)}},
			ToolCalls: []ToolCall{
				{ID: "tc_1", Name: "read_file", Arguments: `{"path":"/etc/hosts"}`},
				{ID: "tc_2", Name: "device_telemetry", Arguments: `{}`},
			},
		},
		// Only tc_1 has a recorded result; tc_2 was interrupted.
		{Role: "tool", ToolCallID: "tc_1", Content: "127.0.0.1 localhost"},
		{Role: "user", Content: "continue"},
	}

	// Same route scope keeps replay envelopes and repairs missing tc_2 result.
	same := sanitizeReplayHistory(cfgA, history)
	if len(same) != 5 {
		t.Fatalf("expected 5 sanitized messages, got %d: %+v", len(same), same)
	}
	if same[1].Anthropic == nil || same[1].Responses == nil {
		t.Fatal("expected matching replay scope to be preserved")
	}
	if same[3].Role != "tool" || same[3].ToolCallID != "tc_2" || !strings.Contains(same[3].Content, "interrupted") {
		t.Fatalf("expected synthetic tool error for tc_2, got %+v", same[3])
	}

	// Different provider/model strips incompatible replay envelopes.
	cross := sanitizeReplayHistory(cfgB, history)
	if cross[1].Anthropic != nil || cross[1].Responses != nil {
		t.Fatal("expected mismatched provider replay envelopes to be stripped")
	}
}

func TestEstimateMessagesTokensAccountsForASCII_CJK_AndImages(t *testing.T) {
	ascii := EstimateMessagesTokens([]Message{{Role: "user", Content: strings.Repeat("a", 400)}})
	if ascii < 100 || ascii > 130 {
		t.Fatalf("unexpected ASCII token estimate: %d", ascii)
	}
	cjk := EstimateMessagesTokens([]Message{{Role: "user", Content: strings.Repeat("汉", 300)}})
	if cjk < 180 || cjk > 240 {
		t.Fatalf("unexpected CJK token estimate: %d", cjk)
	}
	withImg := EstimateMessagesTokens([]Message{{
		Role:    "user",
		Content: "look",
		Images:  []MessageImage{{Name: "screen.png", Mime: "image/png", Data: "AAAA"}},
	}})
	if withImg < 1200 {
		t.Fatalf("expected image token budget >= 1200, got %d", withImg)
	}
}
