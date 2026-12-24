package agentmod

import "auroraops/internal/pkg/agent"

// attachTurnUsage stores a turn's aggregate usage on its final assistant
// message so per-turn token usage survives a reload. No-op when the turn
// produced no assistant message.
func attachTurnUsage(rows []OpsAgentMessage, usage agent.Usage) {
	for i := len(rows) - 1; i >= 0; i-- {
		if rows[i].Role == "assistant" {
			rows[i].InputTokens = usage.InputTokens
			rows[i].OutputTokens = usage.OutputTokens
			return
		}
	}
}
