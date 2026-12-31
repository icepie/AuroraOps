package agentmod

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"auroraops/internal/pkg/agent"
	"github.com/gin-gonic/gin"
)

const (
	subagentToolName        = "subagent"
	subagentDefaultMaxTurns = 10
)

var subagentDefaultTools = []string{
	"list_devices", "list_files", "read_file", "grep", "glob", "web_fetch", "web_search", "read_artifact",
}

// subagentTool delegates a self-contained task to a nested session with an
// isolated transcript and a restricted tool set. Children never inherit the
// parent history and cannot spawn further subagents.
type subagentTool struct {
	cfg  OpsAgentConfig
	deps *toolDeps
}

func (*subagentTool) Name() string    { return subagentToolName }
func (*subagentTool) Dangerous() bool { return true }
func (t *subagentTool) CanRunConcurrently(raw json.RawMessage) bool {
	var args struct {
		Tools []string `json:"tools"`
	}
	if json.Unmarshal(raw, &args) != nil {
		return false
	}
	deps := t.deps
	if deps == nil {
		deps = &toolDeps{}
	}
	available := buildTools(t.cfg, deps)
	selected, err := selectSubagentTools(available, args.Tools)
	if err != nil || len(selected) == 0 {
		return false
	}
	for _, tool := range selected {
		if d, ok := tool.(agent.DangerousTool); ok && d.Dangerous() {
			return false
		}
		cs, ok := tool.(agent.ConcurrencySafeTool)
		if !ok || !cs.ReadOnly() {
			return false
		}
	}
	return true
}
func (*subagentTool) Description() string {
	return "将自包含的子任务委派给子代理执行并返回最终结果。子代理不继承父对话历史，不能继续创建子代理；默认只授予只读工具（list_devices、list_files、read_file、grep、glob、web_fetch、web_search、read_artifact），可通过 tools 显式指定允许的工具名。多个只读子任务在自动执行模式下可并发委派。请写清任务所需上下文、约束与期望结果。"
}
func (*subagentTool) Schema() json.RawMessage {
	return json.RawMessage(`{"type":"object","required":["task"],"properties":{"task":{"type":"string","description":"自包含任务描述（上下文、约束、期望结果）"},"tools":{"type":"array","items":{"type":"string"},"description":"允许子代理使用的工具名子集；省略时使用默认只读工具集"}},"additionalProperties":false}`)
}
func (*subagentTool) Summary(raw json.RawMessage) string {
	var args struct {
		Task  string   `json:"task"`
		Tools []string `json:"tools"`
	}
	if json.Unmarshal(raw, &args) != nil {
		return ""
	}
	label := strings.Join(strings.Fields(args.Task), " ")
	if r := []rune(label); len(r) > 80 {
		label = string(r[:80]) + "…"
	}
	if len(args.Tools) > 0 {
		label += " [" + strings.Join(args.Tools, ", ") + "]"
	}
	return label
}

// selectSubagentTools resolves the child tool set: explicit names when given,
// otherwise the available subset of the read-only defaults. `subagent` itself
// is never delegable.
func selectSubagentTools(all []agent.Tool, requested []string) ([]agent.Tool, error) {
	isDefault := requested == nil
	names := requested
	if isDefault {
		names = subagentDefaultTools
	}
	byName := make(map[string]agent.Tool, len(all))
	for _, tool := range all {
		byName[tool.Name()] = tool
	}
	selected := make([]agent.Tool, 0, len(names))
	seen := make(map[string]bool, len(names))
	for _, name := range names {
		if seen[name] {
			continue
		}
		seen[name] = true
		if name == subagentToolName {
			return nil, fmt.Errorf("不能递归创建子代理")
		}
		tool, ok := byName[name]
		if !ok {
			if isDefault {
				continue
			}
			return nil, fmt.Errorf("tool %q is not available for delegation", name)
		}
		selected = append(selected, tool)
	}
	if len(selected) == 0 {
		return nil, fmt.Errorf("没有可授予子代理的工具")
	}
	return selected, nil
}

func (t *subagentTool) Execute(ctx context.Context, raw json.RawMessage) (string, error) {
	var args struct {
		Task  string   `json:"task"`
		Tools []string `json:"tools"`
	}
	if err := json.Unmarshal(raw, &args); err != nil {
		return "", err
	}
	task := strings.TrimSpace(args.Task)
	if task == "" {
		return "", fmt.Errorf("task is required")
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	childDeps := t.deps
	if childDeps == nil {
		childDeps = &toolDeps{artifacts: newRunArtifactStore()}
	} else if childDeps.artifacts == nil {
		cloned := *childDeps
		cloned.artifacts = newRunArtifactStore()
		childDeps = &cloned
	}
	available := buildTools(t.cfg, childDeps)
	selected, err := selectSubagentTools(available, args.Tools)
	if err != nil {
		return "", err
	}
	// The explicit tools argument distinguishes "default" (nil) from "empty".
	if args.Tools != nil && len(args.Tools) == 0 {
		return "", fmt.Errorf("没有可授予子代理的工具")
	}
	maxTurns := t.cfg.MaxTurns
	if maxTurns <= 0 || maxTurns > subagentDefaultMaxTurns {
		maxTurns = subagentDefaultMaxTurns
	}
	childCfg := agent.Config{
		API:               t.cfg.API,
		BaseURL:           t.cfg.BaseURL,
		APIKey:            t.cfg.APIKey,
		Model:             t.cfg.Model,
		MaxOutputTokens:   t.cfg.MaxOutputTokens,
		MaxTurns:          maxTurns,
		ReasoningEffort:   t.cfg.ReasoningEffort,
		AutoCompactTokens: 96000,
		WaitIfPaused:      childDeps.waitIfPaused,
		SystemPrompt: t.cfg.SystemPrompt +
			"\n你是被委派的子代理。只完成分配给你的子任务，使用被授予的工具；汇报结果、证据与未解决的问题，不要声称未经验证的结论。",
		Tools:      selected,
		Approve:    childDeps.approve,
		ApproveAll: childDeps.approveAll,
	}
	child := agent.New(childCfg)
	runID := newInteractionID()
	childCtx, cancelChild := context.WithCancel(ctx)
	defer cancelChild()
	if t.deps != nil && t.deps.subagentRegister != nil {
		t.deps.subagentRegister(runID, cancelChild)
		defer func() {
			if t.deps.subagentUnregister != nil {
				t.deps.subagentUnregister(runID)
			}
		}()
	}
	toolNames := make([]string, 0, len(selected))
	for _, tool := range selected {
		toolNames = append(toolNames, tool.Name())
	}
	publish := func(event string, payload any) {
		if t.deps != nil && t.deps.subagentEvent != nil {
			t.deps.subagentEvent(event, payload)
		}
	}
	publish("subagent_start", gin.H{"id": runID, "task": task, "tools": toolNames})
	emit := func(ev agent.Event) {
		switch ev.Type {
		case agent.EventTextDelta:
			publish("subagent_update", gin.H{"id": runID, "kind": "text", "delta": ev.Text})
		case agent.EventReasoning:
			publish("subagent_update", gin.H{"id": runID, "kind": "reasoning", "delta": ev.Text})
		case agent.EventToolStart:
			publish("subagent_update", gin.H{
				"id": runID, "kind": "tool_start", "toolId": ev.ToolID, "name": ev.ToolName, "summary": ev.Summary,
			})
		case agent.EventToolEnd:
			publish("subagent_update", gin.H{
				"id": runID, "kind": "tool_end", "toolId": ev.ToolID, "name": ev.ToolName,
				"isError": ev.IsError, "result": truncateRunes(ev.ToolResult, 2000),
			})
		}
	}
	var takeSteering func() *agent.Message
	if t.deps != nil && t.deps.subagentTakeSteering != nil {
		takeSteering = func() *agent.Message { return t.deps.subagentTakeSteering(runID) }
	}
	result, err := child.RunTurnWithSteering(childCtx, task, nil, "", emit, takeSteering)
	errText := ""
	if err != nil {
		errText = err.Error()
	}
	if t.deps != nil && t.deps.subagentPersist != nil {
		t.deps.subagentPersist(subagentPersistRecord{
			RunID:    runID,
			Task:     task,
			Tools:    toolNames,
			Ok:       err == nil,
			Result:   result,
			Error:    errText,
			Messages: child.History(),
		})
	}
	if err != nil {
		publish("subagent_end", gin.H{
			"id": runID, "ok": false, "result": truncateRunes(result, 4000), "error": errText,
		})
		if strings.TrimSpace(result) != "" {
			return result, nil
		}
		return "", fmt.Errorf("子代理执行失败: %w", err)
	}
	publish("subagent_end", gin.H{"id": runID, "ok": true, "result": truncateRunes(result, 4000)})
	return childDeps.budgetOutput("subagent "+runID, result, 16000), nil
}

// truncateRunes bounds emitted strings so a single frame cannot grow without limit.
func truncateRunes(s string, limit int) string {
	r := []rune(s)
	if len(r) <= limit {
		return s
	}
	return string(r[:limit]) + "…"
}
