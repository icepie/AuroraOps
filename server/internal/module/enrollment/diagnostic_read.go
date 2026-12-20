package enrollment

import (
	"context"
	"net/url"
	"strconv"
	"strings"
	"time"

	"auroraops/internal/middleware"
	"auroraops/internal/module/ops"
	"auroraops/internal/module/system"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

// DiagnosticReadRow deliberately excludes historical free text, stored metadata,
// UUIDs and event IDs. Older stored diagnostic payloads were not fully redacted.
type DiagnosticReadRow struct {
	ID         uint64    `json:"id"`
	DeviceID   uint64    `json:"deviceId"`
	Level      string    `json:"level"`
	Category   string    `json:"category"`
	OccurredAt time.Time `json:"occurredAt"`
	ReceivedAt time.Time `json:"receivedAt"`
}

type DiagnosticReadScope struct {
	Super        bool
	DepartmentID int64
	DeviceID     uint64
	Level        string
}

func (s *Service) ListDiagnostics(ctx context.Context, scope DiagnosticReadScope) ([]DiagnosticReadRow, error) {
	// Keep the hierarchy and assignments coherent with department/device writes.
	// The selected projection is also bounded for existing SQLite rows whose string
	// columns may historically have accepted arbitrarily large free text.
	rows := []DiagnosticReadRow{}
	q := s.db.WithContext(ctx).Model(&DiagnosticLogRecord{}).
		Select("id, device_id, CASE WHEN level IN ? THEN level ELSE 'info' END AS level, CASE WHEN category IN ? THEN category ELSE 'other' END AS category, occurred_at, received_at",
			[]string{"info", "warn", "error"}, []string{"connect", "enroll", "auth", "profile", "inventory"})
	if !scope.Super {
		system.DeviceDepartmentMu.Lock()
		defer system.DeviceDepartmentMu.Unlock()
		if scope.DepartmentID <= 0 {
			return rows, nil
		}
		allowed, err := system.DeviceDepartmentIDs(ctx, s.db, scope.DepartmentID)
		if err != nil || len(allowed) == 0 {
			return rows, err
		}
		devices := s.db.WithContext(ctx).Model(&ops.OpsDevice{}).Select("id").Where("department_id IN ?", allowed)
		q = q.Where("device_id IN (?)", devices)
	}
	if scope.DeviceID > 0 {
		q = q.Where("device_id = ?", scope.DeviceID)
	}
	if scope.Level != "" {
		q = q.Where("level = ?", scope.Level)
	}
	if err := q.Order("id DESC").Limit(200).Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

// Check the explicit live assignment as well as Casbin's route permission.
// A historical bundled or stale cached rule cannot act as the new read grant.
func (s *Service) hasDiagnosticReadGrant(ctx context.Context, roleID int64) (bool, error) {
	if roleID <= 0 {
		return false, nil
	}
	assignments := s.db.WithContext(ctx).Model(&system.AdminRoleMenu{}).
		Select("menu_id").Where("role_id = ?", roleID)
	var matches int64
	err := s.db.WithContext(ctx).Model(&system.AdminMenu{}).
		Where("name = ? AND type = ? AND status = ?", "settings_enrollment_diagnostics", 3, system.StatusEnabled).
		Where("id IN (?)", assignments).Count(&matches).Error
	return matches > 0, err
}

func (h *Handler) AdminListDiagnostics(superRoleKey string, mayListDevices func(string) (bool, error)) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		claims, ok := middleware.CurrentClaims(c)
		if !ok {
			response.Fail(c, response.CodeUnauthorized, "请先登录")
			return
		}
		scope := DiagnosticReadScope{Super: superRoleKey != "" && claims.RoleKey == superRoleKey, DepartmentID: claims.DeptID}
		if !scope.Super {
			if mayListDevices == nil {
				response.Fail(c, response.CodeForbidden, "没有访问权限")
				return
			}
			allowed, err := mayListDevices(claims.RoleKey)
			if err != nil {
				response.Fail(c, response.CodeInternal, "权限校验失败")
				return
			}
			if !allowed {
				response.Fail(c, response.CodeForbidden, "没有访问权限")
				return
			}
			allowed, err = h.svc.hasDiagnosticReadGrant(c.Request.Context(), claims.RoleID)
			if err != nil {
				response.Fail(c, response.CodeInternal, "权限校验失败")
				return
			}
			if !allowed {
				response.Fail(c, response.CodeForbidden, "没有访问权限")
				return
			}
		}
		query, err := url.ParseQuery(c.Request.URL.RawQuery)
		if err != nil {
			response.Fail(c, response.CodeBadRequest, "无效的诊断查询")
			return
		}
		if values, present := query["deviceId"]; present {
			if len(values) != 1 {
				response.Fail(c, response.CodeBadRequest, "无效的设备ID")
				return
			}
			id, err := strconv.ParseUint(strings.TrimSpace(values[0]), 10, 64)
			if err != nil || id == 0 {
				response.Fail(c, response.CodeBadRequest, "无效的设备ID")
				return
			}
			scope.DeviceID = id
		}
		if values, present := query["level"]; present {
			if len(values) != 1 {
				response.Fail(c, response.CodeBadRequest, "无效的诊断级别")
				return
			}
			scope.Level = strings.ToLower(strings.TrimSpace(values[0]))
			if scope.Level != "" && scope.Level != "info" && scope.Level != "warn" && scope.Level != "error" {
				response.Fail(c, response.CodeBadRequest, "无效的诊断级别")
				return
			}
		}
		rows, err := h.svc.ListDiagnostics(c.Request.Context(), scope)
		if err != nil {
			response.Fail(c, response.CodeInternal, "无法读取设备诊断")
			return
		}
		response.OK(c, gin.H{"list": rows})
	}
}
