package ops

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"auroraops/internal/pkg/agentproto"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

// DeviceCuaExecute forwards an embedded CUA Driver request ("tools" or "call")
// over the agent channel to a managed Rust client built with cua-driver / cua-native.
func (h *Handler) DeviceCuaExecute(c *gin.Context) {
	dev, ok := h.loadAccessibleDeviceForTamper(c)
	if !ok {
		return
	}
	if h.tunnel == nil || !h.tunnel.HasAgentChannel(dev.ID) {
		response.Fail(c, response.CodeBadRequest, "设备当前离线，无法执行 CUA 原生桌面操作")
		return
	}
	var req struct {
		Action     string          `json:"action"` // "tools" | "call"
		Name       string          `json:"name"`
		Tool       string          `json:"tool"` // alias for name
		Arguments  json.RawMessage `json:"arguments"`
		TimeoutSec int             `json:"timeoutSec"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "CUA 请求参数格式错误")
		return
	}
	action := strings.ToLower(strings.TrimSpace(req.Action))
	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = strings.TrimSpace(req.Tool)
	}
	var wire map[string]any
	switch action {
	case "tools":
		wire = map[string]any{"action": "tools"}
	case "call":
		if name == "" || len(name) > 128 {
			response.Fail(c, response.CodeBadRequest, "action=call 必须提供有效的 tool/name")
			return
		}
		var args map[string]any
		if len(req.Arguments) > 0 {
			if err := json.Unmarshal(req.Arguments, &args); err != nil {
				response.Fail(c, response.CodeBadRequest, "arguments 必须是 JSON 对象")
				return
			}
		}
		if args == nil {
			args = map[string]any{}
		}
		wire = map[string]any{
			"action":    "call",
			"name":      name,
			"arguments": args,
		}
	default:
		response.Fail(c, response.CodeBadRequest, "action 仅支持 tools 或 call")
		return
	}

	timeout := time.Duration(req.TimeoutSec) * time.Second
	if timeout < 5*time.Second || timeout > 120*time.Second {
		timeout = 30 * time.Second
	}
	payload, _ := json.Marshal(wire)
	rpcCtx, cancel := context.WithTimeout(c.Request.Context(), timeout)
	resp, err := h.tunnel.SendRPC(rpcCtx, dev.ID, agentproto.Frame{
		Type:    agentproto.FrameCuaReq,
		Payload: payload,
	})
	cancel()
	if err != nil {
		response.Fail(c, response.CodeInternal, "CUA RPC 调用失败: "+err.Error())
		return
	}
	if strings.TrimSpace(resp.Error) != "" {
		response.Fail(c, response.CodeBadRequest, strings.TrimSpace(resp.Error))
		return
	}
	var out any
	if len(resp.Payload) > 0 && json.Unmarshal(resp.Payload, &out) == nil {
		response.OK(c, out)
		return
	}
	response.OK(c, gin.H{"ok": true})
}
