package chat

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"auroraops/internal/middleware"
	"auroraops/internal/module/ops"
	"auroraops/internal/module/system"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

type DeviceAuthFunc func(ctx context.Context, deviceUUID, credential string) (uint64, error)

type Handler struct {
	svc          *Service
	db           interface{ WithContext(context.Context) *ops.OpsDevice }
	opsH         *ops.Handler
	superRoleKey string
}

// NewHandler wires chat HTTP/WS endpoints using OpsHandler's department-scoping helpers.
func NewHandler(svc *Service, opsH *ops.Handler, superRoleKey string) *Handler {
	return &Handler{
		svc:          svc,
		opsH:         opsH,
		superRoleKey: superRoleKey,
	}
}

func (h *Handler) allowedDepts(c *gin.Context) ([]int64, bool) {
	claims, ok := middleware.CurrentClaims(c)
	if !ok || claims == nil {
		return nil, true
	}
	if h.superRoleKey != "" && claims.RoleKey == h.superRoleKey {
		return nil, true
	}
	if claims.DeptID <= 0 {
		return nil, true
	}
	ids, err := system.DeviceDepartmentIDs(c.Request.Context(), h.svc.db, claims.DeptID)
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return nil, false
	}
	if ids == nil {
		ids = []int64{}
	}
	return ids, true
}

func (h *Handler) actor(c *gin.Context) (int64, string) {
	claims, ok := middleware.CurrentClaims(c)
	if !ok || claims == nil {
		return 0, "admin"
	}
	name := strings.TrimSpace(claims.Username)
	if name == "" {
		name = fmt.Sprintf("user#%d", claims.UserID)
	}
	return claims.UserID, name
}

func (h *Handler) Conversations(c *gin.Context) {
	depts, ok := h.allowedDepts(c)
	if !ok {
		return
	}
	list, err := h.svc.ListConversations(c.Request.Context(), depts)
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, gin.H{"list": list})
}

func (h *Handler) Messages(c *gin.Context) {
	devID, err := strconv.ParseUint(strings.TrimSpace(c.Query("deviceId")), 10, 64)
	if err != nil || devID == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的设备ID")
		return
	}
	if h.opsH != nil && !h.opsH.CanAccessDevice(c, devID) {
		return
	}
	beforeID, _ := strconv.ParseUint(strings.TrimSpace(c.Query("beforeId")), 10, 64)
	limit, _ := strconv.Atoi(strings.TrimSpace(c.Query("limit")))
	list, err := h.svc.ListMessages(c.Request.Context(), devID, beforeID, limit)
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, gin.H{"list": list})
}

func (h *Handler) Send(c *gin.Context) {
	var req struct {
		DeviceID     uint64   `json:"deviceId"`
		DeviceIDs    []uint64 `json:"deviceIds"`
		Content      string   `json:"content"`
		Level        string   `json:"level"`
		RequireAck   bool     `json:"requireAck"`
		AttachmentID uint64   `json:"attachmentId"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	ids := make([]uint64, 0, len(req.DeviceIDs)+1)
	seen := map[uint64]bool{}
	if req.DeviceID > 0 {
		ids = append(ids, req.DeviceID)
		seen[req.DeviceID] = true
	}
	for _, id := range req.DeviceIDs {
		if id > 0 && !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	if len(ids) == 0 {
		response.Fail(c, response.CodeBadRequest, "请选择目标设备")
		return
	}
	for _, id := range ids {
		if h.opsH != nil && !h.opsH.CanAccessDevice(c, id) {
			return
		}
	}
	actorID, actorName := h.actor(c)
	list, err := h.svc.SendAdminMessages(c.Request.Context(), SendAdminInput{
		DeviceIDs:    ids,
		Content:      req.Content,
		Level:        req.Level,
		RequireAck:   req.RequireAck,
		AttachmentID: req.AttachmentID,
		ActorID:      actorID,
		ActorName:    actorName,
	})
	if err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	response.OK(c, gin.H{"list": list})
}

func (h *Handler) Upload(c *gin.Context) {
	devID, _ := strconv.ParseUint(strings.TrimSpace(c.PostForm("deviceId")), 10, 64)
	if devID > 0 && h.opsH != nil && !h.opsH.CanAccessDevice(c, devID) {
		return
	}
	fh, err := c.FormFile("file")
	if err != nil {
		response.Fail(c, response.CodeBadRequest, "请上传有效文件")
		return
	}
	f, err := fh.Open()
	if err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	defer f.Close()

	actorID, _ := h.actor(c)
	view, err := h.svc.SaveAttachment(
		c.Request.Context(),
		devID,
		SenderAdmin,
		actorID,
		f,
		fh.Filename,
		fh.Header.Get("Content-Type"),
	)
	if err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	response.OK(c, view)
}

func (h *Handler) DownloadAttachment(c *gin.Context) {
	attID, err := strconv.ParseUint(strings.TrimSpace(c.Param("id")), 10, 64)
	if err != nil || attID == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的附件ID")
		return
	}
	att, filePath, err := h.svc.GetAttachment(c.Request.Context(), attID)
	if err != nil {
		response.Fail(c, response.CodeNotFound, "附件不存在")
		return
	}
	if att.DeviceID > 0 && h.opsH != nil && !h.opsH.CanAccessDevice(c, att.DeviceID) {
		return
	}
	serveAttachmentFile(c, att, filePath)
}

func (h *Handler) MarkRead(c *gin.Context) {
	var req struct {
		DeviceID uint64 `json:"deviceId" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if h.opsH != nil && !h.opsH.CanAccessDevice(c, req.DeviceID) {
		return
	}
	if err := h.svc.MarkDeviceRead(c.Request.Context(), req.DeviceID); err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, nil)
}

func (h *Handler) Clear(c *gin.Context) {
	var req struct {
		DeviceID uint64 `json:"deviceId" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if h.opsH != nil && !h.opsH.CanAccessDevice(c, req.DeviceID) {
		return
	}
	var dev ops.OpsDevice
	_ = h.svc.db.WithContext(c.Request.Context()).Select("id, department_id").First(&dev, req.DeviceID).Error
	_, actorName := h.actor(c)
	if err := h.svc.ClearDeviceConversation(c.Request.Context(), req.DeviceID, dev.DepartmentID, actorName); err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, nil)
}

func (h *Handler) HandleSupport(c *gin.Context) {
	var req struct {
		DeviceID  uint64 `json:"deviceId" binding:"required"`
		MessageID uint64 `json:"messageId" binding:"required"`
		Action    string `json:"action" binding:"required"` // accept | reject | complete
		Reason    string `json:"reason"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if h.opsH != nil && !h.opsH.CanAccessDevice(c, req.DeviceID) {
		return
	}
	actorID, actorName := h.actor(c)
	view, err := h.svc.HandleSupportAction(c.Request.Context(), req.DeviceID, req.MessageID, req.Action, req.Reason, actorID, actorName)
	if err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	response.OK(c, view)
}

func (h *Handler) authenticateClient(c *gin.Context, authFn DeviceAuthFunc) (uint64, bool) {
	if authFn == nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"code": 503, "message": "device auth unavailable"})
		return 0, false
	}
	deviceUUID := strings.TrimSpace(c.GetHeader("X-Device-UUID"))
	authHeader := strings.TrimSpace(c.GetHeader("Authorization"))
	cred := ""
	if strings.HasPrefix(strings.ToLower(authHeader), "bearer ") {
		cred = strings.TrimSpace(authHeader[7:])
	}
	if deviceUUID == "" || cred == "" {
		c.JSON(http.StatusUnauthorized, gin.H{"code": 401, "message": "missing device credentials"})
		return 0, false
	}
	devID, err := authFn(c.Request.Context(), deviceUUID, cred)
	if err != nil || devID == 0 {
		c.JSON(http.StatusUnauthorized, gin.H{"code": 401, "message": "invalid device credentials"})
		return 0, false
	}
	return devID, true
}

func (h *Handler) ClientUpload(authFn DeviceAuthFunc) gin.HandlerFunc {
	return func(c *gin.Context) {
		devID, ok := h.authenticateClient(c, authFn)
		if !ok {
			return
		}
		fh, err := c.FormFile("file")
		if err != nil {
			response.Fail(c, response.CodeBadRequest, "请上传有效文件")
			return
		}
		f, err := fh.Open()
		if err != nil {
			response.Fail(c, response.CodeBadRequest, err.Error())
			return
		}
		defer f.Close()

		view, err := h.svc.SaveAttachment(
			c.Request.Context(),
			devID,
			SenderClient,
			0,
			f,
			fh.Filename,
			fh.Header.Get("Content-Type"),
		)
		if err != nil {
			response.Fail(c, response.CodeBadRequest, err.Error())
			return
		}
		response.OK(c, view)
	}
}

func (h *Handler) ClientDownloadAttachment(authFn DeviceAuthFunc) gin.HandlerFunc {
	return func(c *gin.Context) {
		devID, ok := h.authenticateClient(c, authFn)
		if !ok {
			return
		}
		attID, err := strconv.ParseUint(strings.TrimSpace(c.Param("id")), 10, 64)
		if err != nil || attID == 0 {
			response.Fail(c, response.CodeBadRequest, "无效的附件ID")
			return
		}
		att, filePath, err := h.svc.GetAttachment(c.Request.Context(), attID)
		if err != nil || att.DeviceID != devID {
			response.Fail(c, response.CodeNotFound, "附件不存在")
			return
		}
		serveAttachmentFile(c, att, filePath)
	}
}

func serveAttachmentFile(c *gin.Context, att *AuroraChatAttachment, filePath string) {
	disp := "attachment"
	if att.IsImage && strings.TrimSpace(c.Query("download")) != "1" {
		disp = "inline"
	}
	c.Header("X-Content-Type-Options", "nosniff")
	c.Header("Content-Type", att.MimeType)
	c.Header("Content-Disposition", fmt.Sprintf("%s; filename*=UTF-8''%s", disp, url.PathEscape(att.FileName)))
	c.File(filePath)
}
