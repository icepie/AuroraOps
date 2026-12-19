package system

import (
	"context"
	"errors"
	"strings"

	"auroraops/internal/pkg/password"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type adminRuleError string

func (e adminRuleError) Error() string { return string(e) }

const (
	errSelfDelete      = adminRuleError("不能删除当前登录账号")
	errSelfPrivilege   = adminRuleError("不能停用或修改当前登录账号的角色")
	errLastSuper       = adminRuleError("至少保留一个启用的超级管理员账号")
	errInvalidRole     = adminRuleError("请选择有效的角色")
	errInvalidStatus   = adminRuleError("无效的账号或角色状态")
	errPasswordNeeded  = adminRuleError("新建用户必须设置密码")
	errInvalidPassword = adminRuleError("无效的密码")
	errSuperRole       = adminRuleError("超级管理员角色的权限标识和状态不能更改，也不能删除")
	errRoleInUse       = adminRuleError("仍有账号使用此角色，请先为这些账号分配其他角色")
	errRoleKeyInUse    = adminRuleError("角色权限标识已被使用")
	errUnknownMenu     = adminRuleError("分配的菜单已不存在")
)

func (s *Service) saveMember(ctx context.Context, actorID int64, m *AdminMember, rawPassword string) error {
	if m.Status != StatusEnabled && m.Status != StatusDisabled {
		return errInvalidStatus
	}
	if m.ID == 0 && strings.TrimSpace(rawPassword) == "" {
		return errPasswordNeeded
	}
	if strings.TrimSpace(rawPassword) != "" {
		hash, err := password.Hash(rawPassword)
		if err != nil {
			return errInvalidPassword
		}
		m.PasswordHash, m.Salt = hash, ""
	}
	s.adminMu.Lock()
	defer s.adminMu.Unlock()
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var role AdminRole
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&role, m.RoleID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errInvalidRole
			}
			return err
		}
		if m.ID == 0 {
			if role.Status != StatusEnabled {
				return errInvalidRole
			}
			var count int64
			if err := tx.Model(&AdminMember{}).Where("username = ?", m.Username).Count(&count).Error; err != nil {
				return err
			}
			if count != 0 {
				return adminRuleError("用户名已存在")
			}
			return tx.Create(m).Error
		}
		var current AdminMember
		if err := tx.First(&current, m.ID).Error; err != nil {
			return err
		}
		if actorID == current.ID && (m.Status != StatusEnabled || m.RoleID != current.RoleID) {
			return errSelfPrivilege
		}
		if role.Status != StatusEnabled && (m.Status == StatusEnabled || m.RoleID != current.RoleID) {
			return errInvalidRole
		}
		if m.Status != StatusEnabled || m.RoleID != current.RoleID {
			if err := s.ensureAnotherSuper(tx, &current); err != nil {
				return err
			}
		}
		updates := map[string]interface{}{
			"dept_id": m.DeptID, "role_id": m.RoleID, "real_name": m.RealName,
			"email": m.Email, "mobile": m.Mobile, "avatar": m.Avatar,
			"sex": m.Sex, "remark": m.Remark, "status": m.Status,
		}
		if m.PasswordHash != "" {
			updates["password_hash"], updates["salt"] = m.PasswordHash, ""
		}
		return tx.Model(&current).Updates(updates).Error
	})
}

// The super role row serializes changes that can reduce the active-super set.
// SQLite has no row locking; its write transactions and the service mutex serialize these requests.
func (s *Service) ensureAnotherSuper(tx *gorm.DB, current *AdminMember) error {
	if current.Status != StatusEnabled {
		return nil
	}
	var role AdminRole
	err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where(map[string]interface{}{"key": s.enforcer.SuperRoleKey()}).Take(&role).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	if current.RoleID != role.ID {
		return nil
	}
	// Read locking rows rather than a transaction snapshot in databases with repeatable reads.
	var others []AdminMember
	if err = tx.Clauses(clause.Locking{Strength: "UPDATE"}).Select("id").Where("role_id = ? AND status = ? AND id <> ?", role.ID, StatusEnabled, current.ID).Limit(1).Find(&others).Error; err != nil {
		return err
	}
	if len(others) == 0 {
		return errLastSuper
	}
	return nil
}

func (s *Service) deleteMember(ctx context.Context, actorID, id int64) error {
	if actorID == id {
		return errSelfDelete
	}
	s.adminMu.Lock()
	defer s.adminMu.Unlock()
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var member AdminMember
		if err := tx.First(&member, id).Error; err != nil {
			return err
		}
		if err := s.ensureAnotherSuper(tx, &member); err != nil {
			return err
		}
		return tx.Delete(&member).Error
	})
}

func (s *Service) saveRole(ctx context.Context, req *AdminRole) error {
	if req.Status != StatusEnabled && req.Status != StatusDisabled {
		return errInvalidStatus
	}
	s.adminMu.Lock()
	defer s.adminMu.Unlock()
	db := s.db.WithContext(ctx)
	superKey := s.enforcer.SuperRoleKey()
	if req.ID == 0 {
		if req.Key == superKey {
			return errSuperRole
		}
		var count int64
		if err := db.Model(&AdminRole{}).Where(map[string]interface{}{"key": req.Key}).Count(&count).Error; err != nil {
			return err
		}
		if count != 0 {
			return errRoleKeyInUse
		}
		// Clear any leftover policy for a recycled ordinary role identifier.
		if err := s.enforcer.ReplaceRolePolicies(req.Key, nil); err != nil {
			return err
		}
		return db.Create(req).Error
	}
	var current AdminRole
	if err := db.First(&current, req.ID).Error; err != nil {
		return err
	}
	if (current.Key == superKey && (req.Key != superKey || req.Status != StatusEnabled)) ||
		(current.Key != superKey && req.Key == superKey) {
		return errSuperRole
	}
	oldKey := current.Key
	keyChanged := oldKey != req.Key
	if keyChanged {
		var count int64
		if err := db.Model(&AdminRole{}).Where(map[string]interface{}{"key": req.Key}).Count(&count).Error; err != nil {
			return err
		}
		if count != 0 {
			return errRoleKeyInUse
		}
		// Revoke old and reused keys before the metadata change; failures cannot leave stale access.
		if err := s.enforcer.ReplaceRolePolicies(req.Key, nil); err != nil {
			return err
		}
		if err := s.enforcer.ReplaceRolePolicies(current.Key, nil); err != nil {
			return err
		}
	}
	if err := db.Model(&current).Updates(map[string]interface{}{
		"name": req.Name, "key": req.Key, "data_scope": req.DataScope,
		"custom_dept": req.CustomDept, "pid": req.Pid, "remark": req.Remark,
		"sort": req.Sort, "status": req.Status,
	}).Error; err != nil {
		if keyChanged {
			return errors.Join(err, s.SyncRoleCasbin(ctx, req.ID, oldKey))
		}
		return err
	}
	if keyChanged || req.Status == StatusEnabled {
		return s.SyncRoleCasbin(ctx, req.ID, req.Key)
	}
	return nil
}

func (s *Service) deleteRole(ctx context.Context, id int64) error {
	s.adminMu.Lock()
	defer s.adminMu.Unlock()
	var role AdminRole
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&role, id).Error; err != nil {
			return err
		}
		if role.Key == s.enforcer.SuperRoleKey() {
			return errSuperRole
		}
		var refs int64
		if err := tx.Model(&AdminMember{}).Where("role_id = ?", id).Count(&refs).Error; err != nil {
			return err
		}
		if refs != 0 {
			return errRoleInUse
		}
		if err := tx.Where("role_id = ?", id).Delete(&AdminRoleMenu{}).Error; err != nil {
			return err
		}
		return tx.Delete(&role).Error
	})
	if err != nil {
		return err
	}
	return s.enforcer.ReplaceRolePolicies(role.Key, nil)
}

// setMemberStatus preserves all non-status fields and checks the existing
// read/write invariants inside the same serialized member-change transaction.
func (s *Service) setMemberStatus(ctx context.Context, actorID, id int64, status int) error {
	if status != StatusEnabled && status != StatusDisabled {
		return errInvalidStatus
	}
	if actorID == id && status != StatusEnabled {
		return errSelfPrivilege
	}
	s.adminMu.Lock()
	defer s.adminMu.Unlock()
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var member AdminMember
		if err := tx.First(&member, id).Error; err != nil {
			return err
		}
		if member.Status == status {
			return nil
		}
		if status == StatusDisabled {
			if err := s.ensureAnotherSuper(tx, &member); err != nil {
				return err
			}
		} else {
			var role AdminRole
			err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&role, member.RoleID).Error
			if errors.Is(err, gorm.ErrRecordNotFound) || (err == nil && role.Status != StatusEnabled) {
				return errInvalidRole
			}
			if err != nil {
				return err
			}
		}
		return tx.Model(&member).Update("status", status).Error
	})
}
