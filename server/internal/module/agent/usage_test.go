package agentmod

import (
	"testing"

	"auroraops/internal/pkg/agent"
)

func TestAttachTurnUsage(t *testing.T) {
	rows := []OpsAgentMessage{
		{Role: "user", Content: "q"},
		{Role: "assistant", Content: "tool call"},
		{Role: "tool", Content: "ok"},
		{Role: "assistant", Content: "final"},
	}
	attachTurnUsage(rows, agent.Usage{InputTokens: 123, OutputTokens: 45})
	if rows[3].InputTokens != 123 || rows[3].OutputTokens != 45 {
		t.Fatalf("usage not attached to final assistant row: %+v", rows)
	}
	if rows[1].InputTokens != 0 {
		t.Fatalf("usage attached to wrong assistant row: %+v", rows)
	}
	if rows[0].InputTokens != 0 {
		t.Fatalf("usage attached to user row: %+v", rows)
	}
	// No assistant row: nothing to attach, must not panic.
	attachTurnUsage([]OpsAgentMessage{{Role: "user"}}, agent.Usage{InputTokens: 1})
}
