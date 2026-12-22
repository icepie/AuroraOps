package enrollment

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"

	"auroraops/internal/middleware"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

type Handler struct {
	svc                   *Service
	tcpAddress            string
	kcpAddress            string
	channelEndpoints      []string
	deviceAccess          func(c *gin.Context, deviceID uint64) bool
	filterAccessibleIDs   func(c *gin.Context, ids []uint64) []uint64
}

func NewHandler(svc *Service) *Handler {
	return &Handler{svc: svc}
}

func (h *Handler) WithDeviceScope(
	canAccess func(c *gin.Context, deviceID uint64) bool,
	filterIDs func(c *gin.Context, ids []uint64) []uint64,
) *Handler {
	h.deviceAccess = canAccess
	h.filterAccessibleIDs = filterIDs
	return h
}

func (h *Handler) WithChannelConfig(tcpAddr, kcpAddr string, explicit []string) *Handler {
	h.tcpAddress = strings.TrimSpace(tcpAddr)
	h.kcpAddress = strings.TrimSpace(kcpAddr)
	h.channelEndpoints = append([]string(nil), explicit...)
	return h
}

func extractAdvertisablePort(addr string) string {
	addr = strings.TrimSpace(addr)
	if addr == "" {
		return ""
	}
	i := strings.LastIndex(addr, ":")
	if i < 0 || i+1 >= len(addr) {
		return ""
	}
	host := strings.ToLower(strings.TrimSpace(addr[:i]))
	if host == "127.0.0.1" || host == "localhost" || host == "[::1]" || strings.HasPrefix(host, "127.") {
		// Loopback-bound listeners are container/local-only and should not be
		// auto-advertised to remote clients unless explicitly listed in channelEndpoints.
		return ""
	}
	return addr[i+1:]
}

func (h *Handler) advertiseEndpoints(c *gin.Context) []string {
	if len(h.channelEndpoints) > 0 {
		out := make([]string, 0, len(h.channelEndpoints))
		for _, ep := range h.channelEndpoints {
			if s := strings.TrimSpace(ep); s != "" {
				out = append(out, s)
			}
		}
		if len(out) > 0 {
			return out
		}
	}
	host := strings.TrimSpace(c.Request.Host)
	if host == "" {
		return nil
	}
	hostname := host
	if i := strings.LastIndex(host, ":"); i >= 0 && !strings.HasSuffix(host, "]") {
		hostname = host[:i]
	}
	var eps []string
	if port := extractAdvertisablePort(h.tcpAddress); port != "" && hostname != "" {
		eps = append(eps, "tcp://"+hostname+":"+port)
	}
	if port := extractAdvertisablePort(h.kcpAddress); port != "" && hostname != "" {
		eps = append(eps, "kcp://"+hostname+":"+port)
	}
	wsScheme := "ws"
	if c.Request.TLS != nil || strings.EqualFold(c.GetHeader("X-Forwarded-Proto"), "https") {
		wsScheme = "wss"
	}
	eps = append(eps, wsScheme+"://"+host+"/api/v1/client/channel/ws")
	return eps
}

func (h *Handler) Service() *Service { return h.svc }

func currentActor(c *gin.Context) (uint64, string) {
	claims, ok := middleware.CurrentClaims(c)
	if !ok {
		return 0, "unknown"
	}
	if claims.UserID < 0 {
		return 0, claims.Username
	}
	return uint64(claims.UserID), claims.Username
}

// ---------- Client-facing HTTPS Enrollment & Diagnostics Endpoints ----------

func (h *Handler) ClientServerInfo(c *gin.Context) {
	accessRequired := false
	if st, err := h.svc.GetAccessPasswordStatus(c.Request.Context()); err == nil && st != nil {
		accessRequired = st.Enabled
	}
	response.OK(c, gin.H{
		"protocolVersion":        "1",
		"serverName":             h.svc.serverName,
		"enrollmentRequired":     true,
		"accessPasswordRequired": accessRequired,
		"udpDiscoverySupported":  true,
		"channelEndpoints":       h.advertiseEndpoints(c),
	})
}

func (h *Handler) ClientEnrollmentSchema(c *gin.Context) {
	var req struct {
		EnrollmentToken string `json:"enrollmentToken"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "invalid request body")
		return
	}
	schema, err := h.svc.GetEnrollmentSchema(c.Request.Context(), req.EnrollmentToken)
	if err != nil {
		h.writeError(c, err)
		return
	}
	response.OK(c, schema)
}

func (h *Handler) ClientStageImage(c *gin.Context) {
	fieldKey := c.PostForm("fieldKey")
	if fieldKey == "" {
		fieldKey = c.Query("fieldKey")
	}
	enrollmentToken := strings.TrimSpace(c.GetHeader("X-Enrollment-Token"))
	deviceUUID := strings.TrimSpace(c.GetHeader("X-Device-UUID"))
	deviceCred := strings.TrimSpace(c.GetHeader("X-Device-Credential"))

	fileHeader, err := c.FormFile("file")
	if err != nil {
		response.Fail(c, response.CodeBadRequest, "multipart file field 'file' is required")
		return
	}
	if fileHeader.Size > MaxAllowedImageBytes {
		response.Fail(c, response.CodeBadRequest, "image exceeds maximum allowed upload size")
		return
	}
	f, err := fileHeader.Open()
	if err != nil {
		response.Fail(c, response.CodeBadRequest, "failed to open uploaded file")
		return
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, MaxAllowedImageBytes+1))
	if err != nil {
		response.Fail(c, response.CodeBadRequest, "failed to read uploaded file")
		return
	}
	img, err := h.svc.StageImage(c.Request.Context(), enrollmentToken, deviceUUID, deviceCred, fieldKey, data)
	if err != nil {
		h.writeError(c, err)
		return
	}
	response.OK(c, img)
}

func (h *Handler) ClientRegister(c *gin.Context) {
	var req RegisterDeviceInput
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "invalid registration payload")
		return
	}
	res, err := h.svc.RegisterDevice(c.Request.Context(), req)
	if err != nil {
		h.writeError(c, err)
		return
	}
	response.OK(c, res)
}

func (h *Handler) ClientGetProfile(c *gin.Context) {
	deviceUUID := c.GetHeader("X-Device-UUID")
	deviceCred := c.GetHeader("X-Device-Credential")
	res, err := h.svc.GetClientProfile(c.Request.Context(), deviceUUID, deviceCred)
	if err != nil {
		h.writeError(c, err)
		return
	}
	response.OK(c, res)
}

func (h *Handler) ClientUpdateProfile(c *gin.Context) {
	deviceUUID := c.GetHeader("X-Device-UUID")
	deviceCred := c.GetHeader("X-Device-Credential")
	var req UpdateProfileInput
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "invalid profile update payload")
		return
	}
	res, err := h.svc.UpdateClientProfile(c.Request.Context(), deviceUUID, deviceCred, req)
	if err != nil {
		h.writeError(c, err)
		return
	}
	response.OK(c, res)
}

func (h *Handler) ClientUnregister(c *gin.Context) {
	deviceUUID := c.GetHeader("X-Device-UUID")
	deviceCred := c.GetHeader("X-Device-Credential")
	if err := h.svc.UnregisterClientDevice(c.Request.Context(), deviceUUID, deviceCred); err != nil {
		h.writeError(c, err)
		return
	}
	response.OK(c, gin.H{"unregistered": true})
}

func (h *Handler) ClientIngestDiagnostics(c *gin.Context) {
	deviceUUID := c.GetHeader("X-Device-UUID")
	deviceCred := c.GetHeader("X-Device-Credential")
	abortDecode := func(err error) {
		var oversized *http.MaxBytesError
		if errors.As(err, &oversized) {
			c.JSON(http.StatusRequestEntityTooLarge, response.Envelope{
				Code: http.StatusRequestEntityTooLarge, Message: "diagnostic request exceeds 512 KiB",
			})
			return
		}
		response.Fail(c, response.CodeBadRequest, "invalid diagnostic batch payload")
	}
	if c.Request.ContentLength > maxDiagnosticRequestBytes {
		abortDecode(&http.MaxBytesError{Limit: maxDiagnosticRequestBytes})
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxDiagnosticRequestBytes)
	decoder := json.NewDecoder(c.Request.Body)
	decoder.DisallowUnknownFields()
	var req struct {
		Events *[]DiagnosticEventInput `json:"events"`
	}
	if err := decoder.Decode(&req); err != nil {
		abortDecode(err)
		return
	}
	// Parse all input, including a chunked body, before allowing any writes.
	if err := decoder.Decode(new(any)); !errors.Is(err, io.EOF) {
		abortDecode(err)
		return
	}
	if req.Events == nil {
		abortDecode(nil)
		return
	}
	res, err := h.svc.IngestDiagnosticLogs(c.Request.Context(), deviceUUID, deviceCred, *req.Events)
	if err != nil {
		h.writeError(c, err)
		return
	}
	response.OK(c, res)
}

// ---------- Admin RBAC Endpoints ----------

func (h *Handler) AdminGetAccessPassword(c *gin.Context) {
	status, err := h.svc.GetAccessPasswordStatus(c.Request.Context())
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, status)
}

func (h *Handler) AdminSaveAccessPassword(canScopeLocations func(roleKey string) (bool, error)) gin.HandlerFunc {
	return func(c *gin.Context) {
		var req struct {
			Enabled            bool     `json:"enabled"`
			Password           string   `json:"password"`
			LocationHint       string   `json:"locationHint"`
			AllowedLocationIDs []uint64 `json:"allowedLocationIds"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			response.Fail(c, response.CodeBadRequest, "无效的请求参数")
			return
		}
		if len(req.AllowedLocationIDs) > 0 {
			claims, ok := middleware.CurrentClaims(c)
			if !ok || canScopeLocations == nil {
				response.Fail(c, response.CodeForbidden, "没有分配登记位置的权限")
				return
			}
			allowed, err := canScopeLocations(claims.RoleKey)
			if err != nil {
				response.Fail(c, response.CodeInternal, "权限校验失败")
				return
			}
			if !allowed {
				response.Fail(c, response.CodeForbidden, "没有分配登记位置的权限")
				return
			}
		}
		uid, username := currentActor(c)
		res, err := h.svc.SaveAccessPassword(c.Request.Context(), SaveAccessPasswordInput{
			Enabled:            req.Enabled,
			Password:           req.Password,
			LocationHint:       req.LocationHint,
			AllowedLocationIDs: req.AllowedLocationIDs,
			ActorUserID:        uid,
			ActorUsername:      username,
		})
		if err != nil {
			h.writeError(c, err)
			return
		}
		response.OK(c, res)
	}
}

func (h *Handler) AdminListTokens(c *gin.Context) {
	list, err := h.svc.ListTokens(c.Request.Context())
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, gin.H{"list": list})
}

func (h *Handler) AdminIssueToken(canScopeLocations func(roleKey string) (bool, error)) gin.HandlerFunc {
	return func(c *gin.Context) {
		var req struct {
			Label              string   `json:"label"`
			LocationHint       string   `json:"locationHint"`
			TTLMinutes         int      `json:"ttlMinutes"`
			AllowedLocationIDs []uint64 `json:"allowedLocationIds"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			response.Fail(c, response.CodeBadRequest, "invalid token request")
			return
		}
		if len(req.AllowedLocationIDs) > 0 {
			claims, ok := middleware.CurrentClaims(c)
			if !ok || canScopeLocations == nil {
				response.Fail(c, response.CodeForbidden, "没有分配登记位置的权限")
				return
			}
			allowed, err := canScopeLocations(claims.RoleKey)
			if err != nil {
				response.Fail(c, response.CodeInternal, "权限校验失败")
				return
			}
			if !allowed {
				response.Fail(c, response.CodeForbidden, "没有分配登记位置的权限")
				return
			}
		}
		uid, username := currentActor(c)
		res, err := h.svc.IssueToken(c.Request.Context(), IssueTokenInput{
			Label:              req.Label,
			LocationHint:       req.LocationHint,
			TTLMinutes:         req.TTLMinutes,
			AllowedLocationIDs: req.AllowedLocationIDs,
			ActorUserID:        uid,
			ActorUsername:      username,
		})
		if err != nil {
			h.writeError(c, err)
			return
		}
		response.OK(c, res)
	}
}

func (h *Handler) AdminRevokeToken(c *gin.Context) {
	var req struct {
		TokenID string `json:"tokenId" binding:"required"`
		Reason  string `json:"reason"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "tokenId is required")
		return
	}
	_, username := currentActor(c)
	if err := h.svc.RevokeToken(c.Request.Context(), req.TokenID, req.Reason, username); err != nil {
		h.writeError(c, err)
		return
	}
	response.OK(c, nil)
}

func (h *Handler) AdminListFields(c *gin.Context) {
	list, ver, err := h.svc.ListFieldDefinitions(c.Request.Context(), false)
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, gin.H{"list": list, "templateVersion": ver})
}

func (h *Handler) AdminSaveField(c *gin.Context) {
	var req ProfileFieldDefinition
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "invalid field definition")
		return
	}
	_, username := currentActor(c)
	saved, err := h.svc.SaveFieldDefinition(c.Request.Context(), req, username)
	if err != nil {
		h.writeError(c, err)
		return
	}
	response.OK(c, saved)
}

func (h *Handler) AdminListDevices(c *gin.Context) {
	list, err := h.svc.ListEnrolledDevices(c.Request.Context())
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	if h.filterAccessibleIDs != nil && len(list) > 0 {
		ids := make([]uint64, 0, len(list))
		for _, item := range list {
			ids = append(ids, item.DeviceID)
		}
		allowedSet := make(map[uint64]struct{})
		for _, id := range h.filterAccessibleIDs(c, ids) {
			allowedSet[id] = struct{}{}
		}
		filtered := make([]EnrolledDeviceSummary, 0, len(allowedSet))
		for _, item := range list {
			if _, ok := allowedSet[item.DeviceID]; ok {
				filtered = append(filtered, item)
			}
		}
		list = filtered
	}
	response.OK(c, gin.H{"list": list})
}

func (h *Handler) AdminUpdateDeviceProfile(c *gin.Context) {
	var req struct {
		DeviceID uint64 `json:"deviceId" binding:"required"`
		UpdateProfileInput
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "invalid profile update payload")
		return
	}
	if h.deviceAccess != nil && !h.deviceAccess(c, req.DeviceID) {
		return
	}
	_, username := currentActor(c)
	res, err := h.svc.UpdateAdminDeviceProfile(c.Request.Context(), req.DeviceID, req.UpdateProfileInput, username)
	if err != nil {
		h.writeError(c, err)
		return
	}
	response.OK(c, res)
}

func (h *Handler) AdminRevokeDevice(c *gin.Context) {
	var req struct {
		DeviceID uint64 `json:"deviceId" binding:"required"`
		Reason   string `json:"reason"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "deviceId is required")
		return
	}
	if h.deviceAccess != nil && !h.deviceAccess(c, req.DeviceID) {
		return
	}
	_, username := currentActor(c)
	if err := h.svc.RevokeDevice(c.Request.Context(), req.DeviceID, req.Reason, username); err != nil {
		h.writeError(c, err)
		return
	}
	response.OK(c, nil)
}

func (h *Handler) AdminRebindDevice(c *gin.Context) {
	var req struct {
		DeviceID uint64 `json:"deviceId" binding:"required"`
		NewUUID  string `json:"newUuid" binding:"required"`
		Reason   string `json:"reason"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "deviceId and newUuid are required")
		return
	}
	if h.deviceAccess != nil && !h.deviceAccess(c, req.DeviceID) {
		return
	}
	_, username := currentActor(c)
	res, err := h.svc.RebindDevice(c.Request.Context(), req.DeviceID, req.NewUUID, req.Reason, username)
	if err != nil {
		h.writeError(c, err)
		return
	}
	response.OK(c, res)
}

func (h *Handler) AdminListAudits(c *gin.Context) {
	list, err := h.svc.ListAudits(c.Request.Context())
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	if h.filterAccessibleIDs != nil && len(list) > 0 {
		ids := make([]uint64, 0, len(list))
		for _, item := range list {
			if item.DeviceID > 0 {
				ids = append(ids, item.DeviceID)
			}
		}
		allowedSet := make(map[uint64]struct{})
		for _, id := range h.filterAccessibleIDs(c, ids) {
			allowedSet[id] = struct{}{}
		}
		filtered := make([]EnrollmentAuditLog, 0, len(list))
		for _, item := range list {
			if item.DeviceID == 0 {
				continue
			}
			if _, ok := allowedSet[item.DeviceID]; ok {
				filtered = append(filtered, item)
			}
		}
		list = filtered
	}
	response.OK(c, gin.H{"list": list})
}

func (h *Handler) AdminReadImage(c *gin.Context) {
	deviceID, err := strconv.ParseUint(strings.TrimSpace(c.Query("deviceId")), 10, 64)
	if err != nil || deviceID == 0 {
		response.Fail(c, response.CodeBadRequest, "deviceId query parameter is required")
		return
	}
	if h.deviceAccess != nil && !h.deviceAccess(c, deviceID) {
		return
	}
	img, data, err := h.svc.ReadCommittedDeviceImage(c.Request.Context(), deviceID, c.Param("fileId"))
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.Header("Cache-Control", "private, no-store")
	c.Header("X-Content-Type-Options", "nosniff")
	c.Header("Content-Security-Policy", "default-src 'none'; sandbox")
	c.Header("Content-Disposition", `inline; filename="`+img.StorageRelPath+`"`)
	c.Data(http.StatusOK, img.ContentType, data)
}

func (h *Handler) writeError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, ErrTokenInvalid), errors.Is(err, ErrTokenExpired), errors.Is(err, ErrTokenRevoked), errors.Is(err, ErrDeviceAuthFailed), errors.Is(err, ErrDeviceRevoked):
		c.JSON(http.StatusUnauthorized, response.Envelope{Code: response.CodeUnauthorized, Message: err.Error()})
	case errors.Is(err, ErrTokenUsed), errors.Is(err, ErrDeviceConflict), errors.Is(err, ErrVersionConflict):
		c.JSON(http.StatusConflict, response.Envelope{Code: http.StatusConflict, Message: err.Error()})
	case errors.Is(err, ErrNotFound):
		c.JSON(http.StatusNotFound, response.Envelope{Code: response.CodeNotFound, Message: err.Error()})
	case errors.Is(err, ErrValidation):
		c.JSON(http.StatusBadRequest, response.Envelope{Code: response.CodeBadRequest, Message: err.Error()})
	default:
		response.Fail(c, response.CodeInternal, err.Error())
	}
}
