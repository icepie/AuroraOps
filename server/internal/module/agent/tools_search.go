package agentmod

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"auroraops/internal/module/ops"
	"auroraops/internal/pkg/agent"
)

// grep/glob are ported from rdev/internal/server/agent_tool_search.go and
// adapted to AuroraOps' tunnel RPC shell execution. They are read-only file
// search tools and reuse the device's shell (grep/find on Unix, PowerShell on
// Windows) through the same command channel as exec_command.

func shellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

func deviceIsWindows(ctx context.Context, deps *toolDeps, deviceID uint64) bool {
	if deps.db == nil {
		return false
	}
	var d ops.OpsDevice
	if err := deps.db.WithContext(ctx).Select("os_name").First(&d, deviceID).Error; err != nil {
		return false
	}
	return strings.Contains(strings.ToLower(d.OsName), "windows")
}

func formatSearchResult(res *shellResult) (string, error) {
	text := strings.TrimSpace(res.Stdout)
	if res.ExitCode == 1 && text == "" {
		return "未找到匹配项", nil
	}
	if res.ExitCode != 0 {
		detail := strings.TrimSpace(res.Stderr)
		if detail == "" {
			detail = text
		}
		return "", fmt.Errorf("搜索命令失败 (exit_code=%d): %s", res.ExitCode, detail)
	}
	if text == "" {
		return "未找到匹配项", nil
	}
	return truncateToolText(text, 12000), nil
}

// --- grep ---

type grepTool struct{ deps *toolDeps }

func (t *grepTool) Name() string   { return "grep" }
func (t *grepTool) ReadOnly() bool { return true }
func (t *grepTool) Description() string {
	return "在目标设备上按扩展正则递归搜索文件内容，返回匹配行及文件路径、行号。"
}
func (t *grepTool) Schema() json.RawMessage {
	return json.RawMessage(`{"type":"object","required":["pattern"],"properties":{"device_id":{"type":"integer","description":"设备 ID（留空则使用当前会话默认设备）"},"pattern":{"type":"string","description":"扩展正则表达式"},"path":{"type":"string","description":"要搜索的文件或目录（默认当前目录）"},"include":{"type":"string","description":"可选文件名通配（如 *.go，仅 Unix）"}},"additionalProperties":false}`)
}
func (t *grepTool) Dangerous() bool { return false }
func (t *grepTool) Summary(raw json.RawMessage) string {
	var in struct {
		Pattern string `json:"pattern"`
	}
	_ = json.Unmarshal(raw, &in)
	return in.Pattern
}
func (t *grepTool) Execute(ctx context.Context, raw json.RawMessage) (string, error) {
	var in struct {
		DeviceID uint64 `json:"device_id"`
		Pattern  string `json:"pattern"`
		Path     string `json:"path"`
		Include  string `json:"include"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return "", fmt.Errorf("invalid arguments: %v", err)
	}
	if strings.TrimSpace(in.Pattern) == "" {
		return "", fmt.Errorf("pattern 不能为空")
	}
	if strings.TrimSpace(in.Path) == "" {
		in.Path = "."
	}
	devID, err := t.deps.resolveDeviceID(in.DeviceID)
	if err != nil {
		return "", err
	}
	var cmd string
	if deviceIsWindows(ctx, t.deps, devID) {
		cmd = windowsSearchCommand(in.Pattern, in.Path, true)
	} else {
		var b strings.Builder
		b.WriteString("grep -rnE")
		if in.Include != "" {
			b.WriteString(" --include=" + shellQuote(in.Include))
		}
		b.WriteString(" -- ")
		b.WriteString(shellQuote(in.Pattern))
		b.WriteString(" ")
		b.WriteString(shellQuote(in.Path))
		cmd = b.String()
	}
	res, err := runDeviceShell(ctx, t.deps, devID, cmd, 120)
	if err != nil {
		return "", err
	}
	out, err := formatSearchResult(res)
	if err != nil {
		return "", err
	}
	return t.deps.budgetOutput("grep "+in.Pattern, out, 12000), nil
}

// --- glob ---

type globTool struct{ deps *toolDeps }

func (t *globTool) Name() string   { return "glob" }
func (t *globTool) ReadOnly() bool { return true }
func (t *globTool) Description() string {
	return "在目标设备上按文件名匹配模式递归查找文件。"
}
func (t *globTool) Schema() json.RawMessage {
	return json.RawMessage(`{"type":"object","required":["pattern"],"properties":{"device_id":{"type":"integer","description":"设备 ID（留空则使用当前会话默认设备）"},"pattern":{"type":"string","description":"文件名模式（如 *.go）"},"path":{"type":"string","description":"起始目录（默认当前目录）"}},"additionalProperties":false}`)
}
func (t *globTool) Dangerous() bool { return false }
func (t *globTool) Summary(raw json.RawMessage) string {
	var in struct {
		Pattern string `json:"pattern"`
	}
	_ = json.Unmarshal(raw, &in)
	return in.Pattern
}
func (t *globTool) Execute(ctx context.Context, raw json.RawMessage) (string, error) {
	var in struct {
		DeviceID uint64 `json:"device_id"`
		Pattern  string `json:"pattern"`
		Path     string `json:"path"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return "", fmt.Errorf("invalid arguments: %v", err)
	}
	if strings.TrimSpace(in.Pattern) == "" {
		return "", fmt.Errorf("pattern 不能为空")
	}
	if strings.TrimSpace(in.Path) == "" {
		in.Path = "."
	}
	devID, err := t.deps.resolveDeviceID(in.DeviceID)
	if err != nil {
		return "", err
	}
	var cmd string
	if deviceIsWindows(ctx, t.deps, devID) {
		cmd = windowsSearchCommand(in.Pattern, in.Path, false)
	} else {
		cmd = fmt.Sprintf("find %s -name %s", shellQuote(in.Path), shellQuote(in.Pattern))
	}
	res, err := runDeviceShell(ctx, t.deps, devID, cmd, 120)
	if err != nil {
		return "", err
	}
	out, err := formatSearchResult(res)
	if err != nil {
		return "", err
	}
	return t.deps.budgetOutput("grep "+in.Pattern, out, 12000), nil
}

var (
	_ agent.Tool = (*grepTool)(nil)
	_ agent.Tool = (*globTool)(nil)
)
