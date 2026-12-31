package main

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"strconv"
	"strings"

	"auroraops/internal/module/enrollment"
	"auroraops/internal/module/ops"
	"auroraops/internal/module/system"
	"auroraops/internal/module/tunnel"
	"auroraops/internal/pkg/password"

	"gorm.io/gorm"
)

type dbSSHResolver struct {
	db           *gorm.DB
	sysSvc       *system.Service
	superRoleKey string
}

func newDBSSHResolver(db *gorm.DB, sysSvc *system.Service, superRoleKey string) *dbSSHResolver {
	return &dbSSHResolver{
		db:           db,
		sysSvc:       sysSvc,
		superRoleKey: strings.TrimSpace(superRoleKey),
	}
}

func (r *dbSSHResolver) ResolveDevice(ctx context.Context, targetSpec string) (*tunnel.SSHDeviceTarget, error) {
	spec := strings.TrimSpace(targetSpec)
	if spec == "" {
		return nil, errors.New("empty device target")
	}

	var dev ops.OpsDevice
	var found bool

	// 1. Numeric ID or "dev-<id>".
	idStr := strings.TrimPrefix(strings.ToLower(spec), "dev-")
	if id, err := strconv.ParseUint(idStr, 10, 64); err == nil && id > 0 {
		if err := r.db.WithContext(ctx).First(&dev, id).Error; err == nil {
			found = true
		}
	}

	// 2. Exact enrollment device UUID.
	if !found {
		var bind enrollment.DeviceEnrollment
		if err := r.db.WithContext(ctx).Where("device_uuid = ?", spec).First(&bind).Error; err == nil && bind.DeviceID > 0 {
			if err := r.db.WithContext(ctx).First(&dev, bind.DeviceID).Error; err == nil {
				found = true
			}
		}
	}

	// 3. Exact hostname or name (case-insensitive).
	if !found {
		lower := strings.ToLower(spec)
		if err := r.db.WithContext(ctx).Where("LOWER(hostname) = ? OR LOWER(name) = ?", lower, lower).Order("id ASC").First(&dev).Error; err == nil {
			found = true
		}
	}

	if !found {
		return nil, gorm.ErrRecordNotFound
	}

	var deviceUUID string
	var bind enrollment.DeviceEnrollment
	if err := r.db.WithContext(ctx).Where("device_id = ?", dev.ID).First(&bind).Error; err == nil {
		deviceUUID = bind.DeviceUUID
	}
	return &tunnel.SSHDeviceTarget{
		DeviceID:      dev.ID,
		DeviceUUID:    deviceUUID,
		Name:          dev.Name,
		Hostname:      dev.Hostname,
		ClientVersion: dev.ClientVersion,
	}, nil
}

func (r *dbSSHResolver) AuthenticatePassword(ctx context.Context, adminUser string, target *tunnel.SSHDeviceTarget, pass string) (string, bool) {
	if target == nil || pass == "" {
		return "", false
	}

	// Explicit "<admin>:<device>" username: validate that specific admin account.
	if adminUser != "" {
		member, err := r.sysSvc.FindMemberByUsername(ctx, adminUser)
		if err != nil || member.Status != system.StatusEnabled {
			return "", false
		}
		role, err := r.sysSvc.FindRoleByID(ctx, member.RoleID)
		if err != nil || role.Status != system.StatusEnabled {
			return "", false
		}
		if err := password.Verify(pass, member.Salt, member.PasswordHash); err != nil {
			return "", false
		}
		return "admin:" + member.Username, true
	}

	// Bare "<device>" username: accept device enrollment credential OR enabled super-admin password.
	var bind enrollment.DeviceEnrollment
	if err := r.db.WithContext(ctx).Where("device_id = ?", target.DeviceID).First(&bind).Error; err == nil {
		if bind.BindingState == enrollment.BindingEnrolled && bind.CredentialHash != "" {
			sum := sha256.Sum256([]byte(pass))
			got := hex.EncodeToString(sum[:])
			if subtle.ConstantTimeCompare([]byte(got), []byte(strings.ToLower(bind.CredentialHash))) == 1 {
				return "device:" + bind.DeviceUUID, true
			}
		}
	}

	var superRoles []system.AdminRole
	roleQ := r.db.WithContext(ctx).Where("status = ?", system.StatusEnabled)
	if r.superRoleKey != "" {
		roleQ = roleQ.Where("`key` = ?", r.superRoleKey)
	}
	if err := roleQ.Find(&superRoles).Error; err == nil && len(superRoles) > 0 {
		roleIDs := make([]int64, 0, len(superRoles))
		for _, sr := range superRoles {
			roleIDs = append(roleIDs, sr.ID)
		}
		var admins []system.AdminMember
		if err := r.db.WithContext(ctx).Where("status = ? AND role_id IN ?", system.StatusEnabled, roleIDs).Find(&admins).Error; err == nil {
			for _, m := range admins {
				if err := password.Verify(pass, m.Salt, m.PasswordHash); err == nil {
					return "admin:" + m.Username, true
				}
			}
		}
	}
	return "", false
}
