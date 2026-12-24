package tunnel

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"time"

	"auroraops/internal/pkg/agentproto"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

func (m *Manager) sendPlatformRPC(c *gin.Context, deviceID uint64, payload interface{}, timeout time.Duration) (agentproto.Frame, bool) {
	if !m.allowDeviceAccess(c, deviceID) {
		return agentproto.Frame{}, false
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return agentproto.Frame{}, false
	}
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), timeout)
	defer cancel()
	resp, err := m.SendRPC(ctx, deviceID, agentproto.Frame{
		Type:    agentproto.FramePlatformReq,
		Payload: raw,
	})
	if err != nil {
		if errors.Is(err, ErrDeviceOffline) {
			response.Fail(c, response.CodeBadRequest, "设备当前未在线")
			return agentproto.Frame{}, false
		}
		response.Fail(c, response.CodeInternal, err.Error())
		return agentproto.Frame{}, false
	}
	if resp.Error != "" {
		response.Fail(c, response.CodeBadRequest, resp.Error)
		return agentproto.Frame{}, false
	}
	return resp, true
}

// PlatformInfoHandler queries Kylin or UOS exclusive status (activation, kysec / developer mode, APT sources).
func (m *Manager) PlatformInfoHandler(c *gin.Context) {
	id, err := strconv.ParseUint(strings.TrimSpace(c.Query("id")), 10, 64)
	if err != nil || id == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的设备ID")
		return
	}
	platform := strings.ToLower(strings.TrimSpace(c.Query("platform")))
	action := ""
	switch platform {
	case "kylin":
		action = "kylin.info"
	case "uos":
		action = "uos.info"
	default:
		response.Fail(c, response.CodeBadRequest, "不支持的平台类型，仅支持 kylin 或 uos")
		return
	}
	resp, ok := m.sendPlatformRPC(c, id, map[string]string{"action": action}, 25*time.Second)
	if !ok {
		return
	}
	var out map[string]interface{}
	_ = json.Unmarshal(resp.Payload, &out)
	response.OK(c, out)
}

type platformActionHTTPRequest struct {
	DeviceID  uint64 `json:"deviceId" binding:"required"`
	Action    string `json:"action" binding:"required"`
	Mode      string `json:"mode"`
	Content   string `json:"content"`
	RunUpdate bool   `json:"runUpdate"`
}

// PlatformActionHandler executes allowlisted Kylin/UOS management actions (kysec mode, apt update, apt sources).
func (m *Manager) PlatformActionHandler(c *gin.Context) {
	var req platformActionHTTPRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "参数错误: "+err.Error())
		return
	}
	action := strings.TrimSpace(req.Action)
	timeout := 30 * time.Second
	switch action {
	case "kylin.kysec_set":
	case "apt.update", "apt.set_sources":
		timeout = 120 * time.Second
	default:
		response.Fail(c, response.CodeBadRequest, "不支持的平台操作: "+action)
		return
	}
	resp, ok := m.sendPlatformRPC(c, req.DeviceID, map[string]interface{}{
		"action":    action,
		"mode":      strings.TrimSpace(req.Mode),
		"content":   req.Content,
		"runUpdate": req.RunUpdate,
	}, timeout)
	if !ok {
		return
	}
	var out map[string]interface{}
	_ = json.Unmarshal(resp.Payload, &out)
	response.OK(c, out)
}
