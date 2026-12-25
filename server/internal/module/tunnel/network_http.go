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

func (m *Manager) sendNetworkRPC(c *gin.Context, deviceID uint64, payload interface{}) (agentproto.Frame, bool) {
	if !m.allowDeviceAccess(c, deviceID) {
		return agentproto.Frame{}, false
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return agentproto.Frame{}, false
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 20*time.Second)
	defer cancel()
	resp, err := m.SendRPC(ctx, deviceID, agentproto.Frame{
		Type:    agentproto.FrameNetworkReq,
		Payload: raw,
	})
	if err != nil {
		if errors.Is(err, ErrDeviceOffline) {
			response.Fail(c, response.CodeBadRequest, "设备当前未在线，请尝试使用局域网 UDP 救援通道")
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

// NetworkInfoHandler queries all network interfaces and pending rollback state on a connected device.
func (m *Manager) NetworkInfoHandler(c *gin.Context) {
	id, err := strconv.ParseUint(strings.TrimSpace(c.Query("id")), 10, 64)
	if err != nil || id == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的设备ID")
		return
	}
	resp, ok := m.sendNetworkRPC(c, id, map[string]string{"action": "list"})
	if !ok {
		return
	}
	var out map[string]interface{}
	_ = json.Unmarshal(resp.Payload, &out)
	response.OK(c, out)
}

func (m *Manager) NetworkWifiScanHandler(c *gin.Context) {
	var req struct {
		DeviceID uint64 `json:"deviceId" binding:"required"`
		Iface    string `json:"iface" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "参数错误: "+err.Error())
		return
	}
	resp, ok := m.sendNetworkRPC(c, req.DeviceID, map[string]string{
		"action": "wifi_scan",
		"iface":  strings.TrimSpace(req.Iface),
	})
	if !ok {
		return
	}
	var out map[string]interface{}
	_ = json.Unmarshal(resp.Payload, &out)
	response.OK(c, out)
}

func (m *Manager) NetworkWifiConnectHandler(c *gin.Context) {
	var req struct {
		DeviceID uint64 `json:"deviceId" binding:"required"`
		Iface    string `json:"iface" binding:"required"`
		SSID     string `json:"ssid" binding:"required"`
		Password string `json:"password"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "参数错误: "+err.Error())
		return
	}
	resp, ok := m.sendNetworkRPC(c, req.DeviceID, map[string]string{
		"action":   "wifi_connect",
		"iface":    strings.TrimSpace(req.Iface),
		"ssid":     req.SSID,
		"password": req.Password,
	})
	if !ok {
		return
	}
	var out map[string]interface{}
	_ = json.Unmarshal(resp.Payload, &out)
	response.OK(c, out)
}

type networkApplyHTTPRequest struct {
	DeviceID       uint64   `json:"deviceId" binding:"required"`
	Iface          string   `json:"iface" binding:"required"`
	ConnectionName string   `json:"connectionName"`
	Mode           string   `json:"mode" binding:"required"`
	IP             string   `json:"ip"`
	Prefix         uint8    `json:"prefix"`
	Gateway        string   `json:"gateway"`
	DNS            []string `json:"dns"`
	RollbackSec    uint64   `json:"rollbackSec"`
}

// NetworkApplyHandler applies network configuration via WebSocket RPC with optional auto-rollback timer.
func (m *Manager) NetworkApplyHandler(c *gin.Context) {
	var req networkApplyHTTPRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "参数错误: "+err.Error())
		return
	}
	if req.RollbackSec > 300 {
		req.RollbackSec = 300
	}
	resp, ok := m.sendNetworkRPC(c, req.DeviceID, map[string]interface{}{
		"action": "apply",
		"config": map[string]interface{}{
			"iface":          strings.TrimSpace(req.Iface),
			"connectionName": strings.TrimSpace(req.ConnectionName),
			"mode":           strings.ToLower(strings.TrimSpace(req.Mode)),
			"ip":             strings.TrimSpace(req.IP),
			"prefix":         req.Prefix,
			"gateway":        strings.TrimSpace(req.Gateway),
			"dns":            req.DNS,
			"rollbackSec":    req.RollbackSec,
		},
	})
	if !ok {
		return
	}
	var out map[string]interface{}
	_ = json.Unmarshal(resp.Payload, &out)
	response.OK(c, out)
}

type networkDeviceOnlyRequest struct {
	DeviceID uint64 `json:"deviceId" binding:"required"`
}

// NetworkConfirmHandler cancels the active auto-rollback timer and commits the new network settings.
func (m *Manager) NetworkConfirmHandler(c *gin.Context) {
	var req networkDeviceOnlyRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "参数错误: "+err.Error())
		return
	}
	resp, ok := m.sendNetworkRPC(c, req.DeviceID, map[string]string{"action": "confirm"})
	if !ok {
		return
	}
	var out map[string]interface{}
	_ = json.Unmarshal(resp.Payload, &out)
	response.OK(c, out)
}

// NetworkRollbackHandler triggers an immediate rollback of pending network changes.
func (m *Manager) NetworkRollbackHandler(c *gin.Context) {
	var req networkDeviceOnlyRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "参数错误: "+err.Error())
		return
	}
	resp, ok := m.sendNetworkRPC(c, req.DeviceID, map[string]string{"action": "rollback"})
	if !ok {
		return
	}
	var out map[string]interface{}
	_ = json.Unmarshal(resp.Payload, &out)
	response.OK(c, out)
}
