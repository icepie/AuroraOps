package agent

import (
	"fmt"
	"strings"
	"unicode/utf8"
)

// sanitizeReplayHistory normalizes conversation history before sending it to a
// provider so cross-model / cross-provider switches and interrupted turns never
// trigger upstream 400 validation errors.
//
// Rules:
//  1. Drop opaque ProviderReplay envelopes whose route scope does not match cfg.
//  2. Ensure every assistant message's ToolCalls has matching tool results
//     immediately following it; synthesize an error tool result for missing IDs.
//  3. Drop orphaned tool result messages that have no preceding matching call.
func sanitizeReplayHistory(cfg Config, msgs []Message) []Message {
	if len(msgs) == 0 {
		return nil
	}
	wantScope := providerReplayScope(cfg)
	out := make([]Message, 0, len(msgs))
	pendingCalls := make(map[string]bool)

	flushMissingTools := func() {
		if len(pendingCalls) == 0 {
			return
		}
		// Find the assistant message that opened pendingCalls to preserve call order.
		for i := len(out) - 1; i >= 0; i-- {
			if out[i].Role == "assistant" && len(out[i].ToolCalls) > 0 {
				for _, tc := range out[i].ToolCalls {
					if pendingCalls[tc.ID] {
						out = append(out, Message{
							Role:       "tool",
							ToolCallID: tc.ID,
							Content:    fmt.Sprintf("error: tool call %q was interrupted before a result was recorded", tc.Name),
						})
						delete(pendingCalls, tc.ID)
					}
				}
				break
			}
		}
		clear(pendingCalls)
	}

	for _, raw := range msgs {
		m := cloneMessages([]Message{raw})[0]
		if m.Anthropic != nil && m.Anthropic.Scope != wantScope {
			m.Anthropic = nil
		}
		if m.Responses != nil && m.Responses.Scope != wantScope {
			m.Responses = nil
		}

		if m.Role == "tool" {
			if m.ToolCallID == "" || !pendingCalls[m.ToolCallID] {
				// Orphan tool result without a matching preceding assistant tool_call.
				continue
			}
			delete(pendingCalls, m.ToolCallID)
			out = append(out, m)
			continue
		}

		// Any non-tool message closes any still-open tool_call group.
		flushMissingTools()

		if m.Role == "assistant" && len(m.ToolCalls) > 0 {
			for _, tc := range m.ToolCalls {
				if tc.ID != "" {
					pendingCalls[tc.ID] = true
				}
			}
		}
		out = append(out, m)
	}
	flushMissingTools()
	return out
}

// EstimateMessagesTokens estimates prompt token usage for a slice of messages
// (ASCII ~4 chars/token, CJK/non-ASCII ~1.5 runes/token, images ~1200 tokens).
func EstimateMessagesTokens(msgs []Message) int {
	total := 0
	for _, m := range msgs {
		total += 6 // per-message framing overhead
		total += estimateTextTokens(m.Content)
		for _, tc := range m.ToolCalls {
			total += 8 + estimateTextTokens(tc.Name) + estimateTextTokens(tc.Arguments)
		}
		total += len(m.Images) * 1200
	}
	return total
}

func estimateTextTokens(s string) int {
	if s == "" {
		return 0
	}
	var asciiChars, nonASCII int
	for _, r := range s {
		if r < utf8.RuneSelf {
			asciiChars++
		} else {
			nonASCII++
		}
	}
	tokens := (asciiChars + 3) / 4
	tokens += (nonASCII*2 + 2) / 3
	if tokens == 0 && strings.TrimSpace(s) != "" {
		return 1
	}
	return tokens
}
