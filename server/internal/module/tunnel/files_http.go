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

func (m *Manager) sendFileRPC(c *gin.Context, deviceID uint64, action string, payload interface{}, dataB64 string) (agentproto.Frame, bool) {
	if !m.allowDeviceAccess(c, deviceID) {
		return agentproto.Frame{}, false
	}
	var raw json.RawMessage
	if payload != nil {
		b, err := json.Marshal(payload)
		if err != nil {
			response.Fail(c, response.CodeBadRequest, err.Error())
			return agentproto.Frame{}, false
		}
		raw = b
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 20*time.Second)
	defer cancel()
	resp, err := m.SendRPC(ctx, deviceID, agentproto.Frame{
		Type:    agentproto.FrameFileReq,
		Action:  action,
		Payload: raw,
		Data:    dataB64,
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

func (m *Manager) FileHomeHandler(c *gin.Context) {
	id, err := strconv.ParseUint(strings.TrimSpace(c.Query("id")), 10, 64)
	if err != nil || id == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的设备ID")
		return
	}
	resp, ok := m.sendFileRPC(c, id, "home", nil, "")
	if !ok {
		return
	}
	var out map[string]interface{}
	_ = json.Unmarshal(resp.Payload, &out)
	response.OK(c, out)
}

func (m *Manager) FileListHandler(c *gin.Context) {
	id, err := strconv.ParseUint(strings.TrimSpace(c.Query("id")), 10, 64)
	if err != nil || id == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的设备ID")
		return
	}
	resp, ok := m.sendFileRPC(c, id, "list", map[string]string{"path": c.Query("path")}, "")
	if !ok {
		return
	}
	var out map[string]interface{}
	_ = json.Unmarshal(resp.Payload, &out)
	response.OK(c, out)
}

func (m *Manager) FileReadHandler(c *gin.Context) {
	id, err := strconv.ParseUint(strings.TrimSpace(c.Query("id")), 10, 64)
	if err != nil || id == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的设备ID")
		return
	}
	resp, ok := m.sendFileRPC(c, id, "read", map[string]string{"path": c.Query("path")}, "")
	if !ok {
		return
	}
	var meta map[string]interface{}
	_ = json.Unmarshal(resp.Payload, &meta)
	if meta == nil {
		meta = map[string]interface{}{}
	}
	meta["data"] = resp.Data
	response.OK(c, meta)
}

func (m *Manager) FileWriteHandler(c *gin.Context) {
	var req struct {
		DeviceID uint64 `json:"deviceId" binding:"required"`
		Path     string `json:"path" binding:"required"`
		Data     string `json:"data"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	resp, ok := m.sendFileRPC(c, req.DeviceID, "write", map[string]string{"path": req.Path}, req.Data)
	if !ok {
		return
	}
	var out map[string]interface{}
	_ = json.Unmarshal(resp.Payload, &out)
	response.OK(c, out)
}

func (m *Manager) FileMkdirHandler(c *gin.Context) {
	var req struct {
		DeviceID uint64 `json:"deviceId" binding:"required"`
		Path     string `json:"path" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	resp, ok := m.sendFileRPC(c, req.DeviceID, "mkdir", map[string]string{"path": req.Path}, "")
	if !ok {
		return
	}
	var out map[string]interface{}
	_ = json.Unmarshal(resp.Payload, &out)
	response.OK(c, out)
}

func (m *Manager) FileRenameHandler(c *gin.Context) {
	var req struct {
		DeviceID uint64 `json:"deviceId" binding:"required"`
		From     string `json:"from" binding:"required"`
		To       string `json:"to" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	resp, ok := m.sendFileRPC(c, req.DeviceID, "rename", map[string]string{"from": req.From, "to": req.To}, "")
	if !ok {
		return
	}
	var out map[string]interface{}
	_ = json.Unmarshal(resp.Payload, &out)
	response.OK(c, out)
}

func (m *Manager) FileDeleteHandler(c *gin.Context) {
	var req struct {
		DeviceID uint64 `json:"deviceId" binding:"required"`
		Path     string `json:"path" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	resp, ok := m.sendFileRPC(c, req.DeviceID, "delete", map[string]string{"path": req.Path}, "")
	if !ok {
		return
	}
	var out map[string]interface{}
	_ = json.Unmarshal(resp.Payload, &out)
	response.OK(c, out)
}
