package ops

import (
	"context"
	"time"

	"auroraops/internal/module/system"
	jwtpkg "auroraops/internal/pkg/jwt"
	"auroraops/internal/pkg/statuswire"
)

// DeviceStatusSnapshot excludes network addresses, raw telemetry, enrollment
// data, and control channels. The route requires existing list permission.
// Ordinary users are limited to the active subtree of their current department.
func (h *Handler) DeviceStatusSnapshot(ctx context.Context, claims *jwtpkg.Claims, ids []uint64, superRoleKey string) ([]statuswire.Row, error) {
	out := make([]statuswire.Row, 0, len(ids))
	var allowed map[int64]bool
	if superRoleKey == "" || claims.RoleKey != superRoleKey {
		departments, err := system.DeviceDepartmentIDs(ctx, h.db, claims.DeptID)
		if err != nil || len(departments) == 0 {
			return out, err
		}
		allowed = make(map[int64]bool, len(departments))
		for _, id := range departments {
			allowed[id] = true
		}
	}
	var rows []OpsDevice
	err := h.db.WithContext(ctx).Model(&OpsDevice{}).Select("id", "department_id", "heartbeat_at").Where("id IN ?", ids).Order("id ASC").Find(&rows).Error
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		if allowed != nil && !allowed[row.DepartmentID] {
			continue
		}
		out = append(out, statuswire.Row{ID: row.ID, Online: h.onlineStatus(row.ID, row.HeartbeatAt), LastSeen: row.HeartbeatAt})
	}
	return out, nil
}

func (h *Handler) onlineStatus(id uint64, heartbeat *time.Time) bool {
	if h.tunnel != nil {
		if h.tunnel.IsDeviceOnline(id) {
			return true
		}
		if h.tunnel.WasExplicitlyDisconnectedSince(id, heartbeat) {
			return false
		}
	}
	return heartbeat != nil && time.Since(*heartbeat) <= 90*time.Second
}
