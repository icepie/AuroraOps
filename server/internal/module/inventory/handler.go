package inventory

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"auroraops/internal/module/enrollment"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

type Handler struct {
	svc *Service
}

func NewHandler(svc *Service) *Handler {
	return &Handler{svc: svc}
}

func (h *Handler) Service() *Service { return h.svc }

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

// AdminDeviceInventory returns a device's observed hardware/OS inventory
// (with provenance & quality), manual OpsAsset ledger (strictly separate),
// and normalized change history with before/after values.
func (h *Handler) AdminDeviceInventory(c *gin.Context) {
	deviceID, err := strconv.ParseUint(strings.TrimSpace(c.Query("deviceId")), 10, 64)
	if err != nil || deviceID == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的设备ID")
		return
	}
	view, err := h.svc.GetDeviceInventory(c.Request.Context(), deviceID)
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, view)
}

// AdminDeviceChanges returns inventory change batches filtered by the selected device, location, or keyword.
func (h *Handler) AdminDeviceChanges(c *gin.Context) {
	scope := ChangeBatchScope{Keyword: strings.TrimSpace(c.Query("name"))}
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
