package agentmod

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	"auroraops/internal/module/ops"
	"auroraops/internal/module/tunnel"
	"auroraops/internal/pkg/agent"
	"auroraops/internal/pkg/agentproto"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

type toolDeps struct {
	db                *gorm.DB
	tunnel            *tunnel.Manager
	ginCtx            *gin.Context
	defaultDeviceID   uint64
	selectedDeviceIDs []uint64
	canAccess         func(c *gin.Context, deviceID uint64) bool
	filterIDs         func(c *gin.Context, ids []uint64) []uint64
	allowedDeviceIDs  map[uint64]bool
	ask               askFunc
	onTodos           func(raw json.RawMessage)
	/* Approval callbacks inherited by delegated subagents (same active run). */
	approve    func(tc agent.ToolCall, args json.RawMessage) (bool, error)
	approveAll func() bool
	/* Live progress publisher for delegated subagent runs. */
	subagentEvent func(event string, payload any)
	/* Control hooks for live subagents (cancel + guidance queue). */
	subagentRegister     func(id string, cancel context.CancelFunc)
	subagentUnregister   func(id string)
	subagentTakeSteering func(id string) *agent.Message
	/* Persist a finished subagent run for later inspection. */
	subagentPersist func(rec subagentPersistRecord)
	/* Run-scoped store for oversized tool outputs (read via read_artifact). */
	artifacts *RunArtifactStore
	/* Shared pause gate inherited by delegated subagents. */
	waitIfPaused func(ctx context.Context) error
}

func (d *toolDeps) budgetOutput(label, s string, maxBytes int) string {
	if d != nil && d.artifacts != nil {
		return d.artifacts.BudgetText(label, s, maxBytes)
	}
	return truncateToolText(s, maxBytes)
}

type subagentPersistRecord struct {
	RunID    string
	Task     string
	Tools    []string
	Ok       bool
	Result   string
	Error    string
	Messages []agent.Message
}

// canUseDevice checks the caller's device access snapshot captured when the
// run started. Background runs must not depend on a gin.Context lifetime.
func (d *toolDeps) canUseDevice(id uint64) bool {
	if len(d.selectedDeviceIDs) > 0 && !slices.Contains(d.selectedDeviceIDs, id) {
		return false
	}
	if d.allowedDeviceIDs != nil {
		return d.allowedDeviceIDs[id]
	}
	if d.canAccess != nil && d.ginCtx != nil {
		return d.canAccess(d.ginCtx, id)
	}
	return true
}

func (d *toolDeps) resolveDeviceID(explicit uint64) (uint64, error) {
	id := explicit
	if id == 0 {
		if len(d.selectedDeviceIDs) == 1 {
			id = d.selectedDeviceIDs[0]
		} else if len(d.selectedDeviceIDs) > 1 {
			return 0, fmt.Errorf("当前会话选择了多台设备 %v，请在参数中明确指定 device_id", d.selectedDeviceIDs)
		} else {
			id = d.defaultDeviceID
		}
	}
	if id == 0 {
		return 0, fmt.Errorf("未指定目标设备 ID（请先选择设备或在参数中提供 device_id）")
	}
	if !d.canUseDevice(id) {
		return 0, fmt.Errorf("无权访问设备 #%d", id)
	}
	return id, nil
}

func buildTools(cfg OpsAgentConfig, deps *toolDeps) []agent.Tool {
	tools := []agent.Tool{
		&listDevicesTool{deps: deps},
		&todoWriteTool{onTodos: deps.onTodos},
		&askTool{ask: deps.ask},
		&webFetchTool{},
		&webSearchTool{},
		&readArtifactTool{deps: deps},
		&subagentTool{cfg: cfg, deps: deps},
	}
	if cfg.AllowTelemetry {
		tools = append(tools, &deviceTelemetryTool{deps: deps})
	}
	if cfg.AllowExec {
		tools = append(tools,
			&execCommandTool{deps: deps},
			&batchExecCommandTool{deps: deps},
		)
	}
	if cfg.AllowFiles {
		tools = append(tools,
			&listFilesTool{deps: deps},
			&readFileTool{deps: deps},
			&writeFileTool{deps: deps},
			&editFileTool{deps: deps},
			&grepTool{deps: deps},
			&globTool{deps: deps},
		)
	}
	if cfg.AllowCua {
		tools = append(tools,
			&cuaListToolsTool{deps: deps},
			&cuaCallTool{deps: deps},
		)
	}
	return tools
}

// --- 1. list_devices ---

type listDevicesTool struct{ deps *toolDeps }

func (t *listDevicesTool) Name() string   { return "list_devices" }
func (t *listDevicesTool) ReadOnly() bool { return true }
func (t *listDevicesTool) Description() string {
	return "列出当前管理员有权访问的纳管设备列表，包含设备 ID、名称、IP、操作系统、架构、客户端版本及在线状态。"
}
func (t *listDevicesTool) Schema() json.RawMessage {
	return json.RawMessage(`{"type":"object","properties":{"keyword":{"type":"string","description":"可选关键字（按名称/主机名/IP 过滤）"},"online_only":{"type":"boolean","description":"是否仅返回在线设备"}},"additionalProperties":false}`)
}
func (t *listDevicesTool) Summary(args json.RawMessage) string { return "查询纳管设备列表" }
func (t *listDevicesTool) Execute(ctx context.Context, args json.RawMessage) (string, error) {
	var in struct {
		Keyword    string `json:"keyword"`
		OnlineOnly bool   `json:"online_only"`
	}
	_ = json.Unmarshal(args, &in)
	var devs []ops.OpsDevice
	if err := t.deps.db.WithContext(ctx).Order("id asc").Find(&devs).Error; err != nil {
		return "", err
	}
	kw := strings.ToLower(strings.TrimSpace(in.Keyword))
	type row struct {
		ID            uint64 `json:"id"`
		Name          string `json:"name"`
		Hostname      string `json:"hostname"`
		IP            string `json:"ip"`
		OsName        string `json:"osName"`
		Architecture  string `json:"architecture"`
		ClientVersion string `json:"clientVersion"`
		Online        bool   `json:"online"`
	}
	out := make([]row, 0, len(devs))
	for _, d := range devs {
		if !t.deps.canUseDevice(d.ID) {
			continue
		}
		online := t.deps.tunnel != nil && t.deps.tunnel.HasAgentChannel(d.ID)
		if in.OnlineOnly && !online {
			continue
		}
		if kw != "" {
			hay := strings.ToLower(d.Name + " " + d.Hostname + " " + d.IP + " " + d.OsName)
			if !strings.Contains(hay, kw) {
				continue
			}
		}
		out = append(out, row{
			ID:            d.ID,
			Name:          d.Name,
			Hostname:      d.Hostname,
			IP:            d.IP,
			OsName:        d.OsName,
			Architecture:  d.Architecture,
			ClientVersion: d.ClientVersion,
			Online:        online,
		})
	}
	b, _ := json.MarshalIndent(out, "", "  ")
	return string(b), nil
}

// --- 2. device_telemetry ---

type deviceTelemetryTool struct{ deps *toolDeps }

func (t *deviceTelemetryTool) Name() string   { return "device_telemetry" }
func (t *deviceTelemetryTool) ReadOnly() bool { return true }
func (t *deviceTelemetryTool) Description() string {
	return "获取指定设备的实时性能监控快照（CPU、内存、磁盘、网络负载及系统概览）。"
}
func (t *deviceTelemetryTool) Schema() json.RawMessage {
	return json.RawMessage(`{"type":"object","properties":{"device_id":{"type":"integer","description":"设备 ID（留空则使用当前会话默认设备）"}},"additionalProperties":false}`)
}
func (t *deviceTelemetryTool) Summary(args json.RawMessage) string {
	return "获取设备实时监控指标"
}
func (t *deviceTelemetryTool) Execute(ctx context.Context, args json.RawMessage) (string, error) {
	var in struct {
		DeviceID uint64 `json:"device_id"`
	}
	_ = json.Unmarshal(args, &in)
	devID, err := t.deps.resolveDeviceID(in.DeviceID)
	if err != nil {
		return "", err
	}
	if t.deps.tunnel == nil {
		return "", fmt.Errorf("通道服务不可用")
	}
	online := t.deps.tunnel.HasAgentChannel(devID)
	snap := t.deps.tunnel.Telemetry().Snapshot(devID, online)
	out := map[string]any{
		"deviceId": devID,
		"online":   online,
		"profile":  snap.Profile,
		"latest":   snap.Latest,
	}
	b, _ := json.MarshalIndent(out, "", "  ")
	return string(b), nil
}

// --- 3. exec_command ---

type execCommandTool struct{ deps *toolDeps }

func (t *execCommandTool) Name() string    { return "exec_command" }
func (t *execCommandTool) Dangerous() bool { return true }
func (t *execCommandTool) Description() string {
	return "在目标在线设备上执行 Shell / PowerShell 命令并返回退出码、标准输出与错误输出。"
}
func (t *execCommandTool) Schema() json.RawMessage {
	return json.RawMessage(`{"type":"object","required":["command"],"properties":{"device_id":{"type":"integer","description":"设备 ID（留空则使用当前会话默认设备）"},"command":{"type":"string","description":"要执行的命令内容"},"timeout_sec":{"type":"integer","description":"超时秒数（默认 30，最大 120）"}},"additionalProperties":false}`)
}
func (t *execCommandTool) Summary(args json.RawMessage) string {
	var in struct {
		Command string `json:"command"`
	}
	_ = json.Unmarshal(args, &in)
	cmd := strings.TrimSpace(in.Command)
	if len(cmd) > 60 {
		cmd = cmd[:60] + "..."
	}
	return "执行命令: " + cmd
}
func (t *execCommandTool) Execute(ctx context.Context, args json.RawMessage) (string, error) {
	var in struct {
		DeviceID   uint64 `json:"device_id"`
		Command    string `json:"command"`
		TimeoutSec int    `json:"timeout_sec"`
	}
	if err := json.Unmarshal(args, &in); err != nil {
		return "", err
	}
	if strings.TrimSpace(in.Command) == "" {
		return "", fmt.Errorf("command 不能为空")
	}
	devID, err := t.deps.resolveDeviceID(in.DeviceID)
	if err != nil {
		return "", err
	}
	out, err := runDeviceShell(ctx, t.deps, devID, in.Command, in.TimeoutSec)
	if err != nil {
		return "", err
	}
	var sb strings.Builder
	fmt.Fprintf(&sb, "exit_code: %d\n", out.ExitCode)
	if out.Error != "" {
		fmt.Fprintf(&sb, "error: %s\n", out.Error)
	}
	if out.Stdout != "" {
		sb.WriteString("stdout:\n")
		sb.WriteString(t.deps.budgetOutput("exec_command stdout", out.Stdout, 12000))
		sb.WriteString("\n")
	}
	if out.Stderr != "" {
		sb.WriteString("stderr:\n")
		sb.WriteString(t.deps.budgetOutput("exec_command stderr", out.Stderr, 6000))
		sb.WriteString("\n")
	}
	return sb.String(), nil
}

type shellResult struct {
	ExitCode int    `json:"exitCode"`
	Stdout   string `json:"stdout"`
	Stderr   string `json:"stderr"`
	Error    string `json:"error"`
}

func runDeviceShell(ctx context.Context, deps *toolDeps, devID uint64, command string, timeoutSec int) (*shellResult, error) {
	if deps.tunnel == nil || !deps.tunnel.HasAgentChannel(devID) {
		return nil, fmt.Errorf("设备 #%d 当前离线", devID)
	}
	if timeoutSec < 5 || timeoutSec > 120 {
		timeoutSec = 30
	}
	payloadRaw, _ := json.Marshal(map[string]any{
		"command":    command,
		"timeoutSec": timeoutSec,
	})
	rpcCtx, cancel := context.WithTimeout(ctx, time.Duration(timeoutSec+5)*time.Second)
	defer cancel()
	resp, err := deps.tunnel.SendRPC(rpcCtx, devID, agentproto.Frame{
		Type:    agentproto.FrameExecCommand,
		Payload: payloadRaw,
	})
	if err != nil {
		return nil, fmt.Errorf("命令 RPC 失败: %w", err)
	}
	if strings.TrimSpace(resp.Error) != "" {
		return nil, fmt.Errorf("设备返回错误: %s", resp.Error)
	}
	var out shellResult
	_ = json.Unmarshal(resp.Payload, &out)
	return &out, nil
}

// --- 4. list_files ---

type listFilesTool struct{ deps *toolDeps }

func (t *listFilesTool) Name() string   { return "list_files" }
func (t *listFilesTool) ReadOnly() bool { return true }
func (t *listFilesTool) Description() string {
	return "列出目标设备指定目录中的文件和子目录。"
}
func (t *listFilesTool) Schema() json.RawMessage {
	return json.RawMessage(`{"type":"object","properties":{"device_id":{"type":"integer","description":"设备 ID（留空则使用当前会话默认设备）"},"path":{"type":"string","description":"目录路径（留空表示默认主目录）"}},"additionalProperties":false}`)
}
func (t *listFilesTool) Summary(args json.RawMessage) string {
	var in struct {
		Path string `json:"path"`
	}
	_ = json.Unmarshal(args, &in)
	if in.Path == "" {
		return "列出主目录文件"
	}
	return "列出目录: " + in.Path
}
func (t *listFilesTool) Execute(ctx context.Context, args json.RawMessage) (string, error) {
	var in struct {
		DeviceID       uint64 `json:"device_id"`
		Path           string `json:"path"`
		WithLineHashes bool   `json:"with_line_hashes"`
	}
	_ = json.Unmarshal(args, &in)
	devID, err := t.deps.resolveDeviceID(in.DeviceID)
	if err != nil {
		return "", err
	}
	if t.deps.tunnel == nil || !t.deps.tunnel.HasAgentChannel(devID) {
		return "", fmt.Errorf("设备 #%d 当前离线", devID)
	}
	action := "list"
	var payload json.RawMessage
	if strings.TrimSpace(in.Path) == "" {
		action = "home"
	} else {
		payload, _ = json.Marshal(map[string]string{"path": in.Path})
	}
	rpcCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	resp, err := t.deps.tunnel.SendRPC(rpcCtx, devID, agentproto.Frame{
		Type:    agentproto.FrameFileReq,
		Action:  action,
		Payload: payload,
	})
	if err != nil {
		return "", err
	}
	if resp.Error != "" {
		return "", fmt.Errorf("%s", resp.Error)
	}
	return t.deps.budgetOutput("list_files", string(resp.Payload), 12000), nil
}

// --- 5. read_file ---

type readFileTool struct{ deps *toolDeps }

func (t *readFileTool) Name() string        { return "read_file" }
func (t *readFileTool) ReadOnly() bool      { return true }
func (t *readFileTool) Description() string {
	return "读取目标设备上的文本文件内容。设置 with_line_hashes=true 时按 `行号:短哈希 | 内容` 返回，便于配合 edit_file 的 line_edits 做精准锚点编辑。"
}
func (t *readFileTool) Schema() json.RawMessage {
	return json.RawMessage(`{"type":"object","required":["path"],"properties":{"device_id":{"type":"integer","description":"设备 ID（留空则使用当前会话默认设备）"},"path":{"type":"string","description":"文件完整路径"},"with_line_hashes":{"type":"boolean","description":"是否附加行号与 4 位短哈希前缀（默认 false）"}},"additionalProperties":false}`)
}
func (t *readFileTool) Summary(args json.RawMessage) string {
	var in struct {
		Path string `json:"path"`
	}
	_ = json.Unmarshal(args, &in)
	return "读取文件: " + in.Path
}
func (t *readFileTool) Execute(ctx context.Context, args json.RawMessage) (string, error) {
	var in struct {
		DeviceID       uint64 `json:"device_id"`
		Path           string `json:"path"`
		WithLineHashes bool   `json:"with_line_hashes"`
	}
	if err := json.Unmarshal(args, &in); err != nil {
		return "", err
	}
	if strings.TrimSpace(in.Path) == "" {
		return "", fmt.Errorf("path 不能为空")
	}
	devID, err := t.deps.resolveDeviceID(in.DeviceID)
	if err != nil {
		return "", err
	}
	if t.deps.tunnel == nil || !t.deps.tunnel.HasAgentChannel(devID) {
		return "", fmt.Errorf("设备 #%d 当前离线", devID)
	}
	payload, _ := json.Marshal(map[string]string{"path": in.Path})
	rpcCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	resp, err := t.deps.tunnel.SendRPC(rpcCtx, devID, agentproto.Frame{
		Type:    agentproto.FrameFileReq,
		Action:  "read",
		Payload: payload,
	})
	if err != nil {
		return "", err
	}
	if resp.Error != "" {
		return "", fmt.Errorf("%s", resp.Error)
	}
	raw, err := base64.StdEncoding.DecodeString(resp.Data)
	if err != nil {
		return "", fmt.Errorf("解码文件内容失败: %w", err)
	}
	text := string(raw)
	if in.WithLineHashes {
		text = formatWithLineHashes(text)
	}
	return t.deps.budgetOutput("read_file "+in.Path, text, 16000), nil
}

// --- 6. write_file ---

type writeFileTool struct{ deps *toolDeps }

func (t *writeFileTool) Name() string    { return "write_file" }
func (t *writeFileTool) Dangerous() bool { return true }
func (t *writeFileTool) Description() string {
	return "向目标设备写入文本文件内容（覆盖写入）。"
}
func (t *writeFileTool) Schema() json.RawMessage {
	return json.RawMessage(`{"type":"object","required":["path","content"],"properties":{"device_id":{"type":"integer","description":"设备 ID（留空则使用当前会话默认设备）"},"path":{"type":"string","description":"目标文件完整路径"},"content":{"type":"string","description":"要写入的文本内容"}},"additionalProperties":false}`)
}
func (t *writeFileTool) Summary(args json.RawMessage) string {
	var in struct {
		Path string `json:"path"`
	}
	_ = json.Unmarshal(args, &in)
	return "写入文件: " + in.Path
}
func (t *writeFileTool) Execute(ctx context.Context, args json.RawMessage) (string, error) {
	var in struct {
		DeviceID uint64 `json:"device_id"`
		Path     string `json:"path"`
		Content  string `json:"content"`
	}
	if err := json.Unmarshal(args, &in); err != nil {
		return "", err
	}
	if strings.TrimSpace(in.Path) == "" {
		return "", fmt.Errorf("path 不能为空")
	}
	devID, err := t.deps.resolveDeviceID(in.DeviceID)
	if err != nil {
		return "", err
	}
	if t.deps.tunnel == nil || !t.deps.tunnel.HasAgentChannel(devID) {
		return "", fmt.Errorf("设备 #%d 当前离线", devID)
	}
	payload, _ := json.Marshal(map[string]string{"path": in.Path})
	dataB64 := base64.StdEncoding.EncodeToString([]byte(in.Content))
	rpcCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	resp, err := t.deps.tunnel.SendRPC(rpcCtx, devID, agentproto.Frame{
		Type:    agentproto.FrameFileReq,
		Action:  "write",
		Payload: payload,
		Data:    dataB64,
	})
	if err != nil {
		return "", err
	}
	if resp.Error != "" {
		return "", fmt.Errorf("%s", resp.Error)
	}
	return fmt.Sprintf("已写入 %d 字节到 %s", len(in.Content), in.Path), nil
}

// --- 7. cua_list_tools ---

type cuaListToolsTool struct{ deps *toolDeps }

func (t *cuaListToolsTool) Name() string   { return "cua_list_tools" }
func (t *cuaListToolsTool) ReadOnly() bool { return true }
func (t *cuaListToolsTool) Description() string {
	return "查询目标设备内嵌 CUA Driver 原生桌面自动化支持的工具目录与参数定义。"
}
func (t *cuaListToolsTool) Schema() json.RawMessage {
	return json.RawMessage(`{"type":"object","properties":{"device_id":{"type":"integer","description":"设备 ID（留空则使用当前会话默认设备）"}},"additionalProperties":false}`)
}
func (t *cuaListToolsTool) Summary(args json.RawMessage) string {
	return "获取 CUA 桌面工具列表"
}
func (t *cuaListToolsTool) Execute(ctx context.Context, args json.RawMessage) (string, error) {
	var in struct {
		DeviceID uint64 `json:"device_id"`
	}
	_ = json.Unmarshal(args, &in)
	devID, err := t.deps.resolveDeviceID(in.DeviceID)
	if err != nil {
		return "", err
	}
	if t.deps.tunnel == nil || !t.deps.tunnel.HasAgentChannel(devID) {
		return "", fmt.Errorf("设备 #%d 当前离线", devID)
	}
	payload, _ := json.Marshal(map[string]any{"action": "tools"})
	rpcCtx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	resp, err := t.deps.tunnel.SendRPC(rpcCtx, devID, agentproto.Frame{
		Type:    agentproto.FrameCuaReq,
		Payload: payload,
	})
	if err != nil {
		return "", err
	}
	if resp.Error != "" {
		return "", fmt.Errorf("%s", resp.Error)
	}
	return t.deps.budgetOutput("cua_list_tools", string(resp.Payload), 16000), nil
}

// --- 8. cua_call ---

type cuaCallTool struct{ deps *toolDeps }

func (t *cuaCallTool) Name() string    { return "cua_call" }
func (t *cuaCallTool) Dangerous() bool { return true }
func (t *cuaCallTool) Description() string {
	return "调用目标设备的 CUA Driver 原生桌面操作（常用工具：get_desktop_state 获取全桌面截图与状态、get_window_state 获取窗口截图与控件树、list_apps、list_windows、click、type_text、press_key 等；首次操作建议先用 cua_list_tools 查看完整工具名和参数）。"
}
func (t *cuaCallTool) Schema() json.RawMessage {
	return json.RawMessage(`{"type":"object","required":["tool"],"properties":{"device_id":{"type":"integer","description":"设备 ID（留空则使用当前会话默认设备）"},"tool":{"type":"string","description":"CUA 工具名"},"arguments":{"type":"object","description":"传递给该 CUA 工具的 JSON 参数对象"}},"additionalProperties":false}`)
}
func normalizeCuaToolName(raw string) string {
	name := strings.TrimSpace(raw)
	switch strings.ToLower(name) {
	case "screenshot", "take_screenshot", "capture_screen", "screen_capture":
		return "get_desktop_state"
	default:
		return name
	}
}
func (t *cuaCallTool) Summary(args json.RawMessage) string {
	var in struct {
		Tool string `json:"tool"`
	}
	_ = json.Unmarshal(args, &in)
	return "执行 CUA 操作: " + normalizeCuaToolName(in.Tool)
}
func (t *cuaCallTool) Execute(ctx context.Context, args json.RawMessage) (string, error) {
	var in struct {
		DeviceID  uint64         `json:"device_id"`
		Tool      string         `json:"tool"`
		Arguments map[string]any `json:"arguments"`
	}
	if err := json.Unmarshal(args, &in); err != nil {
		return "", err
	}
	toolName := normalizeCuaToolName(in.Tool)
	if toolName == "" {
		return "", fmt.Errorf("tool 不能为空")
	}
	devID, err := t.deps.resolveDeviceID(in.DeviceID)
	if err != nil {
		return "", err
	}
	if t.deps.tunnel == nil || !t.deps.tunnel.HasAgentChannel(devID) {
		return "", fmt.Errorf("设备 #%d 当前离线", devID)
	}
	if in.Arguments == nil {
		in.Arguments = map[string]any{}
	}
	payload, _ := json.Marshal(map[string]any{
		"action":    "call",
		"name":      toolName,
		"arguments": in.Arguments,
	})
	rpcCtx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	resp, err := t.deps.tunnel.SendRPC(rpcCtx, devID, agentproto.Frame{
		Type:    agentproto.FrameCuaReq,
		Payload: payload,
	})
	if err != nil {
		return "", err
	}
	if resp.Error != "" {
		return "", fmt.Errorf("%s", resp.Error)
	}
	return t.deps.budgetOutput("cua_call "+toolName, string(resp.Payload), 16000), nil
}

func truncateToolText(s string, maxBytes int) string {
	if len(s) <= maxBytes {
		return s
	}
	return s[:maxBytes] + fmt.Sprintf("\n... (已截断，总长度 %d 字节)", len(s))
}
