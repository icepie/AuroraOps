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

// PlatformInfoHandler queries OS-exclusive status (Kylin / UOS / Windows / Linux),
// including each OS's native peripheral interception state.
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
	case "windows":
		action = "windows.info"
	case "linux":
		action = "linux.info"
	default:
		response.Fail(c, response.CodeBadRequest, "不支持的平台类型，仅支持 kylin / uos / windows / linux")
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
	Target    string `json:"target"`
	Enabled   *bool  `json:"enabled"`
	Mode      string `json:"mode"`
	Content   string `json:"content"`
	RunUpdate bool   `json:"runUpdate"`
}

// PlatformActionHandler executes allowlisted OS-exclusive management & peripheral control actions.
func (m *Manager) PlatformActionHandler(c *gin.Context) {
	var req platformActionHTTPRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "参数错误: "+err.Error())
		return
	}
	action := strings.TrimSpace(req.Action)
	timeout := 30 * time.Second
	body := map[string]interface{}{
		"action": action,
	}
	switch action {
	case "kylin.kysec_set":
		body["mode"] = strings.TrimSpace(req.Mode)
	case "kylin.devicesec_set":
		body["target"] = strings.TrimSpace(req.Target)
		if req.Enabled != nil {
			body["enabled"] = *req.Enabled
		}
	case "windows.peripheral_set":
		body["target"] = strings.TrimSpace(req.Target)
		body["mode"] = strings.TrimSpace(req.Mode)
	case "apt.update", "apt.set_sources":
		timeout = 120 * time.Second
		body["content"] = req.Content
		body["runUpdate"] = req.RunUpdate
	default:
		response.Fail(c, response.CodeBadRequest, "不支持的平台操作: "+action)
		return
	}
	resp, ok := m.sendPlatformRPC(c, req.DeviceID, body, timeout)
	if !ok {
		return
	}
	var out map[string]interface{}
	_ = json.Unmarshal(resp.Payload, &out)
	response.OK(c, out)
}
