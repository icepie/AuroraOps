package inventory

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"auroraops/internal/middleware"
	"auroraops/internal/module/enrollment"
	"auroraops/internal/module/ops"
	"auroraops/internal/module/system"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

type Handler struct {
	svc          *Service
	superRoleKey string
}

func NewHandler(svc *Service) *Handler {
	return &Handler{svc: svc, superRoleKey: "super"}
}

func (h *Handler) WithSuperRoleKey(key string) *Handler {
	if strings.TrimSpace(key) != "" {
		h.superRoleKey = strings.TrimSpace(key)
	}
	return h
}

func (h *Handler) Service() *Service { return h.svc }

func (h *Handler) callerAllowedDepartments(c *gin.Context) ([]int64, bool, bool) {
	claims, ok := middleware.CurrentClaims(c)
	if !ok || claims == nil {
		return nil, false, true
	}
	if h.superRoleKey != "" && claims.RoleKey == h.superRoleKey {
		return nil, false, true
	}
	if claims.DeptID <= 0 {
		return nil, false, true
	}
	ids, err := system.DeviceDepartmentIDs(c.Request.Context(), h.svc.DB(), claims.DeptID)
	if err != nil {
		response.Fail(c, response.CodeInternal, "无法解析当前账号部门权限")
		return nil, true, false
	}
	return ids, true, true
}

func (h *Handler) ensureDeviceAccess(c *gin.Context, deviceID uint64) bool {
	allowed, scoped, ok := h.callerAllowedDepartments(c)
	if !ok {
		return false
	}
	if !scoped {
		return true
	}
	var dev ops.OpsDevice
	if err := h.svc.DB().WithContext(c.Request.Context()).Select("id, department_id").First(&dev, deviceID).Error; err != nil {
		response.Fail(c, response.CodeNotFound, "设备不存在")
		return false
	}
	for _, id := range allowed {
		if id == dev.DepartmentID {
			return true
		}
	}
	response.Fail(c, response.CodeForbidden, "无权访问该部门设备")
	return false
}

// ClientIngestSnapshot accepts an authenticated enrolled device's asset
// inventory snapshot over HTTPS with idempotency protection.
func (h *Handler) ClientIngestSnapshot(c *gin.Context) {
	deviceUUID := strings.TrimSpace(c.GetHeader("X-Device-UUID"))
	deviceCred := strings.TrimSpace(c.GetHeader("X-Device-Credential"))
	idemKey := strings.TrimSpace(c.GetHeader("Idempotency-Key"))

	var payload SnapshotPayload
	if err := c.ShouldBindJSON(&payload); err != nil {
		response.Fail(c, response.CodeBadRequest, "invalid inventory snapshot payload")
		return
	}
	res, err := h.svc.IngestSnapshot(c.Request.Context(), deviceUUID, deviceCred, idemKey, payload)
	if err != nil {
		h.writeError(c, err)
		return
	}
	response.OK(c, res)
}

// AdminDeviceInventory returns a device's observed hardware/OS/peripheral inventory
// (with provenance & quality), manual OpsAsset ledger (strictly separate),
// and normalized change history with before/after values.
func (h *Handler) AdminDeviceInventory(c *gin.Context) {
	deviceID, err := strconv.ParseUint(strings.TrimSpace(c.Query("deviceId")), 10, 64)
	if err != nil || deviceID == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的设备ID")
		return
	}
	if !h.ensureDeviceAccess(c, deviceID) {
		return
	}
	view, err := h.svc.GetDeviceInventory(c.Request.Context(), deviceID)
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, view)
}

// AdminDeviceChanges returns inventory change batches filtered by device, location, department, keyword, or ackStatus.
func (h *Handler) AdminDeviceChanges(c *gin.Context) {
	allowed, scoped, ok := h.callerAllowedDepartments(c)
	if !ok {
		return
	}
	scope := ChangeBatchScope{
		Keyword:   strings.TrimSpace(c.Query("name")),
		AckStatus: strings.TrimSpace(c.Query("ackStatus")),
	}
	if scoped {
		scope.AllowedDepartments = allowed
	}
	if raw := strings.TrimSpace(c.Query("deviceId")); raw != "" {
		parsed, err := strconv.ParseUint(raw, 10, 64)
		if err != nil {
			response.Fail(c, response.CodeBadRequest, "无效的设备ID")
			return
		}
		scope.DeviceID = parsed
	}
	if raw := strings.TrimSpace(c.Query("locationId")); raw != "" {
		parsed, err := strconv.ParseUint(raw, 10, 64)
		if err != nil {
			response.Fail(c, response.CodeBadRequest, "无效的位置ID")
			return
		}
		scope.LocationID = parsed
	}
	if raw := strings.TrimSpace(c.Query("departmentId")); raw != "" {
		id, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || id < 0 {
			response.Fail(c, response.CodeBadRequest, "无效的部门ID")
			return
		}
		scope.DepartmentID = id
	}
	limit, _ := strconv.Atoi(c.DefaultQuery("limit", "50"))
	batches, err := h.svc.ListScopedChangeBatches(c.Request.Context(), scope, limit)
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, gin.H{"list": batches})
}

// AdminObservedItems returns paginated cross-device hardware & peripheral component inventory.
func (h *Handler) AdminObservedItems(c *gin.Context) {
	allowed, scoped, ok := h.callerAllowedDepartments(c)
	if !ok {
		return
	}
	page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
	pageSize, _ := strconv.Atoi(c.DefaultQuery("pageSize", "20"))
	if page <= 0 {
		page = 1
	}
	if pageSize <= 0 || pageSize > 200 {
		pageSize = 20
	}
	f := ItemFilter{
		Category:       strings.TrimSpace(c.Query("category")),
		SubCategory:    strings.TrimSpace(c.Query("subCategory")),
		Quality:        strings.TrimSpace(c.Query("quality")),
		Keyword:        strings.TrimSpace(c.Query("keyword")),
		IncludeVirtual: c.Query("includeVirtual") == "1" || strings.EqualFold(c.Query("includeVirtual"), "true"),
		Page:           page,
		PageSize:       pageSize,
	}
	if f.Keyword == "" {
		f.Keyword = strings.TrimSpace(c.Query("name"))
	}
	if scoped {
		f.AllowedDepartments = allowed
	}
	if raw := strings.TrimSpace(c.Query("deviceId")); raw != "" && raw != "0" {
		id, err := strconv.ParseUint(raw, 10, 64)
		if err != nil {
			response.Fail(c, response.CodeBadRequest, "无效的设备ID")
			return
		}
		f.DeviceID = id
	}
	if raw := strings.TrimSpace(c.Query("locationId")); raw != "" && raw != "0" {
		id, err := strconv.ParseUint(raw, 10, 64)
		if err != nil {
			response.Fail(c, response.CodeBadRequest, "无效的位置ID")
			return
		}
		f.LocationID = id
	}
	if raw := strings.TrimSpace(c.Query("departmentId")); raw != "" && raw != "0" {
		id, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || id < 0 {
			response.Fail(c, response.CodeBadRequest, "无效的部门ID")
			return
		}
		f.DepartmentID = id
	}
	rows, total, err := h.svc.ListObservedItems(c.Request.Context(), f)
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, response.NewPageData(rows, page, pageSize, total))
}

// AdminAckChanges marks selected hardware change events or a snapshot batch as reviewed/acknowledged.
func (h *Handler) AdminAckChanges(c *gin.Context) {
	allowed, scoped, ok := h.callerAllowedDepartments(c)
	if !ok {
		return
	}
	var req struct {
		EventIDs   []uint64      `json:"eventIds"`
		DeviceID   uint64        `json:"deviceId"`
		SnapshotID string        `json:"snapshotId"`
		Batches    []AckBatchRef `json:"batches"`
		Note       string        `json:"note"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "请求参数格式无效")
		return
	}
	actor := ""
	if claims, ok := middleware.CurrentClaims(c); ok && claims != nil {
		actor = claims.Username
	}
	in := AckChangesInput{
		EventIDs:      req.EventIDs,
		DeviceID:      req.DeviceID,
		SnapshotID:    req.SnapshotID,
		Batches:       req.Batches,
		ActorUsername: actor,
		Note:          req.Note,
	}
	if scoped {
		in.AllowedDepartments = allowed
	}
	updated, err := h.svc.AckChangeEvents(c.Request.Context(), in)
	if err != nil {
		h.writeError(c, err)
		return
	}
	response.OK(c, gin.H{"updated": updated})
}

// AdminDeviceSnapshots lists historical hardware snapshots for a device (for snapshot comparison).
func (h *Handler) AdminDeviceSnapshots(c *gin.Context) {
	deviceID, err := strconv.ParseUint(strings.TrimSpace(c.Query("deviceId")), 10, 64)
	if err != nil || deviceID == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的设备ID")
		return
	}
	if !h.ensureDeviceAccess(c, deviceID) {
		return
	}
	limit, _ := strconv.Atoi(c.DefaultQuery("limit", "30"))
	snaps, err := h.svc.ListDeviceSnapshots(c.Request.Context(), deviceID, limit)
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, gin.H{"list": snaps})
}

// AdminSnapshotDiff computes structured side-by-side diffs between any two snapshots of a device.
func (h *Handler) AdminSnapshotDiff(c *gin.Context) {
	deviceID, err := strconv.ParseUint(strings.TrimSpace(c.Query("deviceId")), 10, 64)
	if err != nil || deviceID == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的设备ID")
		return
	}
	fromID := strings.TrimSpace(c.Query("from"))
	toID := strings.TrimSpace(c.Query("to"))
	if fromID == "" || toID == "" {
		response.Fail(c, response.CodeBadRequest, "必须指定对比的两个快照编号")
		return
	}
	if !h.ensureDeviceAccess(c, deviceID) {
		return
	}
	res, err := h.svc.DiffSnapshots(c.Request.Context(), deviceID, fromID, toID)
	if err != nil {
		if errors.Is(err, ErrSnapshotNotFound) {
			response.Fail(c, response.CodeNotFound, "指定的硬件快照不存在")
			return
		}
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, res)
}

func (h *Handler) writeError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, enrollment.ErrDeviceAuthFailed):
		c.JSON(http.StatusUnauthorized, response.Envelope{Code: response.CodeUnauthorized, Message: err.Error()})
	case errors.Is(err, enrollment.ErrDeviceRevoked), errors.Is(err, enrollment.ErrDeviceConflict):
		c.JSON(http.StatusForbidden, response.Envelope{Code: response.CodeForbidden, Message: err.Error()})
	case errors.Is(err, ErrInvalidSnapshot):
		c.JSON(http.StatusBadRequest, response.Envelope{Code: response.CodeBadRequest, Message: err.Error()})
	default:
		c.JSON(http.StatusInternalServerError, response.Envelope{Code: response.CodeInternal, Message: err.Error()})
	}
}
