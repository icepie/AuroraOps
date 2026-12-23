package agentmod

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"auroraops/internal/module/ops"
	"auroraops/internal/pkg/agent"
	"auroraops/internal/pkg/agentproto"
)

// --- ask tool (ported from rdev/internal/server/agent_ask.go) ---

type askOption struct {
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
}

type askFunc func(ctx context.Context, question string, options []askOption) string

type askTool struct {
	ask askFunc
}

func (t *askTool) Name() string { return "ask" }
func (t *askTool) Description() string {
	return "向管理员提出结构化问题并暂停等待回答。当操作存在歧义、需要确认方案或存在多种选择时调用；可提供 2-5 个选项或留空让用户自由输入。"
}
func (t *askTool) Schema() json.RawMessage {
	return json.RawMessage(`{"type":"object","required":["question"],"properties":{"question":{"type":"string","description":"要向管理员询问的问题"},"options":{"type":"array","description":"可选项（2-5 项）；留空则为自由文本回答","items":{"type":"object","required":["label"],"properties":{"label":{"type":"string"},"description":{"type":"string"}}}}},"additionalProperties":false}`)
}
func (t *askTool) Dangerous() bool { return false }
func (t *askTool) Summary(raw json.RawMessage) string {
	var args struct {
		Question string `json:"question"`
	}
	_ = json.Unmarshal(raw, &args)
	r := []rune(strings.TrimSpace(args.Question))
	if len(r) > 80 {
		return string(r[:80]) + "…"
	}
	return string(r)
}
func (t *askTool) Execute(ctx context.Context, raw json.RawMessage) (string, error) {
	var args struct {
		Question string      `json:"question"`
		Options  []askOption `json:"options"`
	}
	if err := json.Unmarshal(raw, &args); err != nil {
		return "", fmt.Errorf("invalid arguments: %v", err)
	}
	if strings.TrimSpace(args.Question) == "" {
		return "", fmt.Errorf("question 不能为空")
	}
	if len(args.Options) == 1 || len(args.Options) > 5 {
		return "", fmt.Errorf("options 数量须为 0 或 2-5 项")
	}
	if t.ask == nil {
		return "[interactive ask unavailable; proceed with best judgment]", nil
	}
	answer := t.ask(ctx, args.Question, args.Options)
	if answer == "" {
		return "[question dismissed — no answer; proceed with your best judgment]", nil
	}
	return answer, nil
}

// --- todo_write tool (rdev TodoCard parity: emits EventTodo) ---

type todoWriteTool struct {
	onTodos func(raw json.RawMessage)
}

func (t *todoWriteTool) Name() string { return "todo_write" }
func (t *todoWriteTool) Description() string {
	return "更新当前会话的任务进度清单（todos），用于多步骤复杂运维任务的可视化进度展示。"
}
func (t *todoWriteTool) Schema() json.RawMessage {
	return json.RawMessage(`{"type":"object","required":["todos"],"properties":{"todos":{"type":"array","items":{"type":"object","required":["content","status"],"properties":{"content":{"type":"string"},"status":{"type":"string","enum":["pending","in_progress","completed","blocked","abandoned"]},"blocker":{"type":"string"}}}}},"additionalProperties":false}`)
}
func (t *todoWriteTool) Dangerous() bool { return false }
func (t *todoWriteTool) Summary(raw json.RawMessage) string { return "更新任务清单" }
func (t *todoWriteTool) Execute(_ context.Context, raw json.RawMessage) (string, error) {
	var args struct {
		Todos []struct {
			Content string `json:"content"`
			Status  string `json:"status"`
			Blocker string `json:"blocker,omitempty"`
		} `json:"todos"`
	}
	if err := json.Unmarshal(raw, &args); err != nil {
		return "", err
	}
	b, _ := json.Marshal(args.Todos)
	if t.onTodos != nil {
		t.onTodos(b)
	}
	return string(b), nil
}

// --- edit_file tool with unified diff (implements agent.Differ) ---

type editFileTool struct {
	deps     *toolDeps
	mu       sync.Mutex
	lastDiff string
}

func (t *editFileTool) Name() string { return "edit_file" }
func (t *editFileTool) Description() string {
	return "对目标设备上的文本文件执行精确字符串替换（old_text -> new_text），并返回变更摘要与 unified diff。"
}
func (t *editFileTool) Schema() json.RawMessage {
	return json.RawMessage(`{"type":"object","required":["path","old_text","new_text"],"properties":{"device_id":{"type":"integer","description":"设备 ID（留空则使用当前会话默认设备）"},"path":{"type":"string","description":"目标文件完整路径"},"old_text":{"type":"string","description":"待替换的精确原文本"},"new_text":{"type":"string","description":"替换后的新文本"},"replace_all":{"type":"boolean","description":"是否替换全部匹配项（默认 false）"}},"additionalProperties":false}`)
}
func (t *editFileTool) Dangerous() bool { return true }
func (t *editFileTool) LastDiff() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.lastDiff
}
func (t *editFileTool) Summary(raw json.RawMessage) string {
	var in struct {
		Path string `json:"path"`
	}
	_ = json.Unmarshal(raw, &in)
	return "编辑文件: " + in.Path
}
func (t *editFileTool) Execute(ctx context.Context, raw json.RawMessage) (string, error) {
	var in struct {
		DeviceID   uint64 `json:"device_id"`
		Path       string `json:"path"`
		OldText    string `json:"old_text"`
		NewText    string `json:"new_text"`
		ReplaceAll bool   `json:"replace_all"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return "", err
	}
	if strings.TrimSpace(in.Path) == "" || in.OldText == "" {
		return "", fmt.Errorf("path 与 old_text 均不能为空")
	}
	devID, err := t.deps.resolveDeviceID(in.DeviceID)
	if err != nil {
		return "", err
	}
	if t.deps.tunnel == nil || !t.deps.tunnel.HasAgentChannel(devID) {
		return "", fmt.Errorf("设备 #%d 当前离线", devID)
	}
	// 1. Read original file
	readPayload, _ := json.Marshal(map[string]string{"path": in.Path})
	rCtx, rCancel := context.WithTimeout(ctx, 20*time.Second)
	readResp, err := t.deps.tunnel.SendRPC(rCtx, devID, agentproto.Frame{
		Type:    agentproto.FrameFileReq,
		Action:  "read",
		Payload: readPayload,
	})
	rCancel()
	if err != nil {
		return "", err
	}
	if readResp.Error != "" {
		return "", fmt.Errorf("%s", readResp.Error)
	}
	origBytes, err := base64.StdEncoding.DecodeString(readResp.Data)
	if err != nil {
		return "", fmt.Errorf("解码原文件失败: %w", err)
	}
	orig := string(origBytes)
	count := strings.Count(orig, in.OldText)
	if count == 0 {
		return "", fmt.Errorf("未在 %s 中找到匹配的 old_text", in.Path)
	}
	if count > 1 && !in.ReplaceAll {
		return "", fmt.Errorf("old_text 在 %s 中出现 %d 次，请提供更多上下文或设置 replace_all=true", in.Path, count)
	}
	var updated string
	if in.ReplaceAll {
		updated = strings.ReplaceAll(orig, in.OldText, in.NewText)
	} else {
		updated = strings.Replace(orig, in.OldText, in.NewText, 1)
	}
	// 2. Write updated file
	wCtx, wCancel := context.WithTimeout(ctx, 20*time.Second)
	writeResp, err := t.deps.tunnel.SendRPC(wCtx, devID, agentproto.Frame{
		Type:    agentproto.FrameFileReq,
		Action:  "write",
		Payload: readPayload,
		Data:    base64.StdEncoding.EncodeToString([]byte(updated)),
	})
	wCancel()
	if err != nil {
		return "", err
	}
	if writeResp.Error != "" {
		return "", fmt.Errorf("%s", writeResp.Error)
	}
	diff := buildSimpleUnifiedDiff(in.Path, in.OldText, in.NewText)
	t.mu.Lock()
	t.lastDiff = diff
	t.mu.Unlock()
	return fmt.Sprintf("已更新 %s（替换 %d 处）", in.Path, func() int {
		if in.ReplaceAll {
			return count
		}
		return 1
	}()), nil
}

func buildSimpleUnifiedDiff(path, oldText, newText string) string {
	var sb strings.Builder
	fmt.Fprintf(&sb, "--- a/%s\n+++ b/%s\n@@ -1 +1 @@\n", path, path)
	for _, line := range strings.Split(oldText, "\n") {
		sb.WriteString("-")
		sb.WriteString(line)
		sb.WriteString("\n")
	}
	for _, line := range strings.Split(newText, "\n") {
		sb.WriteString("+")
		sb.WriteString(line)
		sb.WriteString("\n")
	}
	return sb.String()
}

// --- batch_exec_command tool (multi-device parallel execution) ---

type batchExecCommandTool struct{ deps *toolDeps }

func (t *batchExecCommandTool) Name() string { return "batch_exec_command" }
func (t *batchExecCommandTool) Description() string {
	return "在多台或全部已选在线设备上并行执行同一条 Shell / PowerShell 命令，并汇总每台设备的退出码与输出。"
}
func (t *batchExecCommandTool) Schema() json.RawMessage {
	return json.RawMessage(`{"type":"object","required":["command"],"properties":{"device_ids":{"type":"array","items":{"type":"integer"},"description":"目标设备 ID 列表（留空则自动使用当前会话已选设备；若为全部设备模式则对所有在线设备执行）"},"command":{"type":"string","description":"要执行的命令"},"timeout_sec":{"type":"integer","description":"单机超时秒数（默认 30，最大 120）"}},"additionalProperties":false}`)
}
func (t *batchExecCommandTool) Dangerous() bool { return true }
func (t *batchExecCommandTool) Summary(raw json.RawMessage) string {
	var in struct {
		Command string `json:"command"`
	}
	_ = json.Unmarshal(raw, &in)
	cmd := strings.TrimSpace(in.Command)
	if len(cmd) > 60 {
		cmd = cmd[:60] + "..."
	}
	return "批量执行命令: " + cmd
}
func (t *batchExecCommandTool) Execute(ctx context.Context, raw json.RawMessage) (string, error) {
	var in struct {
		DeviceIDs  []uint64 `json:"device_ids"`
		Command    string   `json:"command"`
		TimeoutSec int      `json:"timeout_sec"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return "", err
	}
	if strings.TrimSpace(in.Command) == "" {
		return "", fmt.Errorf("command 不能为空")
	}
	timeout := in.TimeoutSec
	if timeout < 5 || timeout > 120 {
		timeout = 30
	}

	targetIDs := in.DeviceIDs
	if len(targetIDs) == 0 {
		targetIDs = t.deps.selectedDeviceIDs
	}

	var devs []ops.OpsDevice
	q := t.deps.db.WithContext(ctx).Order("id asc")
	if len(targetIDs) > 0 {
		q = q.Where("id IN ?", targetIDs)
	}
	if err := q.Find(&devs).Error; err != nil {
		return "", err
	}

	// Filter by RBAC access & online status
	var targets []ops.OpsDevice
	for _, d := range devs {
		if t.deps.canAccess != nil && t.deps.ginCtx != nil && !t.deps.canAccess(t.deps.ginCtx, d.ID) {
			continue
		}
		if t.deps.tunnel != nil && t.deps.tunnel.HasAgentChannel(d.ID) {
			targets = append(targets, d)
		}
	}
	if len(targets) == 0 {
		return "", fmt.Errorf("没有符合条件的在线目标设备")
	}

	type itemRes struct {
		DeviceID   uint64 `json:"deviceId"`
		DeviceName string `json:"deviceName"`
		ExitCode   int    `json:"exitCode"`
		Stdout     string `json:"stdout,omitempty"`
		Stderr     string `json:"stderr,omitempty"`
		Error      string `json:"error,omitempty"`
	}
	results := make([]itemRes, len(targets))
	payloadRaw, _ := json.Marshal(map[string]any{
		"command":    in.Command,
		"timeoutSec": timeout,
	})
	var wg sync.WaitGroup
	for idx, dev := range targets {
		wg.Add(1)
		go func(i int, d ops.OpsDevice) {
			defer wg.Done()
			rCtx, cancel := context.WithTimeout(ctx, time.Duration(timeout+5)*time.Second)
			defer cancel()
			resp, err := t.deps.tunnel.SendRPC(rCtx, d.ID, agentproto.Frame{
				Type:    agentproto.FrameExecCommand,
				Payload: payloadRaw,
			})
			if err != nil {
				results[i] = itemRes{DeviceID: d.ID, DeviceName: d.Name, ExitCode: -1, Error: err.Error()}
				return
			}
			if resp.Error != "" {
				results[i] = itemRes{DeviceID: d.ID, DeviceName: d.Name, ExitCode: -1, Error: resp.Error}
				return
			}
			var out struct {
				ExitCode int    `json:"exitCode"`
				Stdout   string `json:"stdout"`
				Stderr   string `json:"stderr"`
				Error    string `json:"error"`
			}
			_ = json.Unmarshal(resp.Payload, &out)
			results[i] = itemRes{
				DeviceID:   d.ID,
				DeviceName: d.Name,
				ExitCode:   out.ExitCode,
				Stdout:     truncateToolText(out.Stdout, 3000),
				Stderr:     truncateToolText(out.Stderr, 1500),
				Error:      out.Error,
			}
		}(idx, dev)
	}
	wg.Wait()
	b, _ := json.MarshalIndent(results, "", "  ")
	return truncateToolText(string(b), 16000), nil
}

// --- web_fetch tool ---

type webFetchTool struct{}

func (t *webFetchTool) Name() string { return "web_fetch" }
func (t *webFetchTool) Description() string {
	return "抓取指定 HTTP/HTTPS 网页或文档接口的文本内容（最大 16KB），用于查阅运维文档或排查报错。"
}
func (t *webFetchTool) Schema() json.RawMessage {
	return json.RawMessage(`{"type":"object","required":["url"],"properties":{"url":{"type":"string","description":"HTTP 或 HTTPS URL"}},"additionalProperties":false}`)
}
func (t *webFetchTool) Dangerous() bool { return false }
func (t *webFetchTool) Summary(raw json.RawMessage) string {
	var in struct {
		URL string `json:"url"`
	}
	_ = json.Unmarshal(raw, &in)
	return "抓取网页: " + in.URL
}
func (t *webFetchTool) Execute(ctx context.Context, raw json.RawMessage) (string, error) {
	var in struct {
		URL string `json:"url"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return "", err
	}
	u, err := url.Parse(strings.TrimSpace(in.URL))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", fmt.Errorf("仅支持有效的 http/https URL")
	}
	reqCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, u.String(), nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "AuroraOps-Agent/1.0")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 16384))
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("HTTP %d\n%s", resp.StatusCode, string(body)), nil
}

var (
	_ agent.Tool          = (*askTool)(nil)
	_ agent.Tool          = (*todoWriteTool)(nil)
	_ agent.Tool          = (*editFileTool)(nil)
	_ agent.Differ        = (*editFileTool)(nil)
	_ agent.DangerousTool = (*editFileTool)(nil)
	_ agent.Tool          = (*batchExecCommandTool)(nil)
	_ agent.DangerousTool = (*batchExecCommandTool)(nil)
	_ agent.Tool          = (*webFetchTool)(nil)
)
