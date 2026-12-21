package auth

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"strconv"
	"time"

	"auroraops/internal/middleware"
	"auroraops/internal/module/system"
	jwtpkg "auroraops/internal/pkg/jwt"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"gorm.io/gorm/logger"
)

const onlineWindow = 15 * time.Minute
const activityStep = time.Minute

// No bearer tokens, source addresses, or raw user agents are persisted or returned.
type AdminSession struct {
	ID         string    `gorm:"primaryKey;size:32"`
	UserID     int64     `gorm:"index;not null"`
	RoleID     int64     `gorm:"not null"`
	RoleKey    string    `gorm:"size:64;not null"`
	StartedAt  time.Time `gorm:"not null"`
	LastSeenAt time.Time `gorm:"index;not null"`
	ExpiresAt  time.Time `gorm:"index;not null"`
	RevokedAt  *time.Time
}
type AdminSessionAudit struct {
	ID         int64     `gorm:"primaryKey;autoIncrement"`
	SessionID  string    `gorm:"size:32;index;not null"`
	ActorID    int64     `gorm:"index;not null"`
	SubjectID  int64     `gorm:"not null"`
	Action     string    `gorm:"size:16;not null"`
	OccurredAt time.Time `gorm:"index;not null"`
}
type SessionStore struct{ db *gorm.DB }

func NewSessionStore(db *gorm.DB) *SessionStore { return &SessionStore{db: db} }
func AutoMigrateSessions(db *gorm.DB) error {
	return db.AutoMigrate(&AdminSession{}, &AdminSessionAudit{})
}

func newSessionID() (string, error) {
	var id [16]byte
	if _, err := rand.Read(id[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(id[:]), nil
}
func validSessionID(id string) bool {
	if len(id) != 32 {
		return false
	}
	_, err := hex.DecodeString(id)
	return err == nil
}

var errPasswordProofStale = errors.New("password verification no longer current")

func (s *SessionStore) create(ctx context.Context, claims jwtpkg.Claims, expires time.Time, verifiedHash, verifiedSalt string) error {
	return s.db.WithContext(ctx).Session(&gorm.Session{Logger: logger.Default.LogMode(logger.Silent)}).Transaction(func(tx *gorm.DB) error {
		// Serialize account-backed session creation with password changes. The
		// stored proof is checked after locking, never logged or sent to a client.
		var account system.AdminMember
		load := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Select("password_hash", "salt", "status", "role_id").
			Where("id = ?", claims.UserID).Limit(1).Find(&account)
		if load.Error != nil {
			return load.Error
		}
		if load.RowsAffected == 0 || account.PasswordHash != verifiedHash || account.Salt != verifiedSalt ||
			account.Status != system.StatusEnabled || account.RoleID != claims.RoleID {
			return errPasswordProofStale
		}
		now := time.Now().UTC()
		return tx.Create(&AdminSession{
			ID: claims.ID, UserID: claims.UserID, RoleID: claims.RoleID, RoleKey: claims.RoleKey,
			StartedAt: now, LastSeenAt: now, ExpiresAt: expires.UTC(),
		}).Error
	})
}

// RevokeAllForPasswordChange joins a credential change transaction. The caller
// must first lock or update this member row, as session creation locks it too.
// Existing live sessions and their audit entries are all-or-nothing with the
// credential update. Inactive and unrelated sessions remain untouched.
func (s *SessionStore) RevokeAllForPasswordChange(ctx context.Context, tx *gorm.DB, userID int64) error {
	if s == nil || tx == nil || userID <= 0 {
		return errors.New("valid password-change session transaction required")
	}
	tx = tx.WithContext(ctx)
	now := time.Now().UTC()
	var ids []string
	err := activeSessions(tx, now).Clauses(clause.Locking{Strength: "UPDATE"}).Where("user_id = ?", userID).Pluck("id", &ids).Error
	if err != nil || len(ids) == 0 {
		return err
	}
	if err := activeSessions(tx, now).Where("user_id = ?", userID).Update("revoked_at", now).Error; err != nil {
		return err
	}
	audit := make([]AdminSessionAudit, 0, len(ids))
	for _, id := range ids {
		audit = append(audit, AdminSessionAudit{
			SessionID: id, ActorID: userID, SubjectID: userID, Action: "password_change", OccurredAt: now,
		})
	}
	return tx.CreateInBatches(&audit, 100).Error
}

func activeSessions(db *gorm.DB, now time.Time) *gorm.DB {
	return db.Model(&AdminSession{}).Where("revoked_at IS NULL AND expires_at > ?", now)
}

func (s *SessionStore) validate(ctx context.Context, claims *jwtpkg.Claims, touch bool) (bool, error) {
	if claims.App != "admin" || !validSessionID(claims.ID) {
		return false, nil
	}
	now := time.Now().UTC()
	base := s.db.WithContext(ctx)
	var record AdminSession
	result := activeSessions(base, now).Select("id", "last_seen_at").
		Where("id = ? AND user_id = ? AND role_id = ? AND role_key = ?", claims.ID, claims.UserID, claims.RoleID, claims.RoleKey).
		Limit(1).Find(&record)
	if result.Error != nil || result.RowsAffected == 0 {
		return false, result.Error
	}
	if touch && record.LastSeenAt.Before(now.Add(-activityStep)) {
		update := activeSessions(base, now).Where("id = ? AND last_seen_at < ?", claims.ID, now.Add(-activityStep)).
			Update("last_seen_at", now)
		if update.Error != nil {
			return false, update.Error
		}
	}
	return true, nil
}

type onlineSession struct {
	ID         string    `json:"id"`
	UserID     int64     `json:"userId"`
	Username   string    `json:"username"`
	RealName   string    `json:"realName"`
	Avatar     string    `json:"avatar,omitempty"`
	StartedAt  time.Time `json:"startedAt"`
	LastSeenAt time.Time `json:"lastSeenAt"`
	ExpiresAt  time.Time `json:"expiresAt"`
	Current    bool      `json:"current" gorm:"-"`
}

func (s *SessionStore) online(ctx context.Context, current string, page, size int) ([]onlineSession, int64, error) {
	base := s.db.WithContext(ctx)
	now := time.Now().UTC()
	members := base.NamingStrategy.TableName("AdminMember")
	roles := base.NamingStrategy.TableName("AdminRole")
	sessions := base.NamingStrategy.TableName("AdminSession")
	// Table names are obtained from GORM's dialect-specific quoting/configured
	// naming strategy rather than from request data.
	quote := func(name string) string { return (&gorm.Statement{DB: base}).Quote(name) }
	m, r, sess := quote(members), quote(roles), quote(sessions)
	query := activeSessions(base, now).
		Joins("JOIN "+m+" m ON m.id = "+sess+".user_id AND m.role_id = "+sess+".role_id").
		Joins("JOIN "+r+" r ON r.id = m.role_id AND r."+quote("key")+" = "+sess+".role_key").
		Where(sess+".last_seen_at >= ? AND m.status = ? AND r.status = ?", now.Add(-onlineWindow), system.StatusEnabled, system.StatusEnabled)
	var count int64
	if err := query.Count(&count).Error; err != nil {
		return nil, 0, err
	}
	list := make([]onlineSession, 0)
	err := query.Select(sess + ".id, " + sess + ".user_id, m.username, m.real_name, m.avatar, " +
		sess + ".started_at, " + sess + ".last_seen_at, " + sess + ".expires_at").
		Order(sess + ".last_seen_at DESC, " + sess + ".id ASC").Offset((page - 1) * size).Limit(size).Scan(&list).Error
	for n := range list {
		list[n].Current = list[n].ID == current
	}
	return list, count, err
}

var errSessionMissing = errors.New("会话不存在或已失效")

func (s *SessionStore) revoke(ctx context.Context, id string, actorID int64, self bool) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		now := time.Now().UTC()
		q := activeSessions(tx, now).Where("id = ?", id)
		action := "admin_revoke"
		if self {
			q = q.Where("user_id = ?", actorID)
			action = "logout"
		}
		var record AdminSession
		load := q.Select("id", "user_id").Limit(1).Find(&record)
		if load.Error != nil {
			return load.Error
		}
		if load.RowsAffected == 0 {
			return errSessionMissing
		}
		result := activeSessions(tx, now).Where("id = ?", record.ID).Update("revoked_at", now)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return errSessionMissing
		}
		return tx.Create(&AdminSessionAudit{SessionID: record.ID, ActorID: actorID,
			SubjectID: record.UserID, Action: action, OccurredAt: now}).Error
	})
}

func (h *Handler) OnlineSessions(c *gin.Context) {
	claims, ok := middleware.CurrentClaims(c)
	if !ok {
		response.Fail(c, response.CodeUnauthorized, "请先登录")
		return
	}
	if h.sessions == nil {
		response.Fail(c, response.CodeInternal, "会话监控未启用")
		return
	}
	page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
	size, _ := strconv.Atoi(c.DefaultQuery("pageSize", "20"))
	if page < 1 {
		page = 1
	}
	if page > 10000 {
		response.Fail(c, response.CodeBadRequest, "页码超出有效范围")
		return
	}
	if size < 1 || size > 100 {
		size = 20
	}
	list, count, err := h.sessions.online(c.Request.Context(), claims.ID, page, size)
	if err != nil {
		response.Fail(c, response.CodeInternal, "加载在线会话失败")
		return
	}
	response.OK(c, response.NewPageData(list, page, size, count))
}

func (h *Handler) RevokeSession(c *gin.Context) {
	claims, ok := middleware.CurrentClaims(c)
	if !ok || !h.sysSvc.IsSuperRole(claims.RoleKey) {
		response.Fail(c, response.CodeForbidden, "仅超级管理员可撤销会话")
		return
	}
	if h.sessions == nil {
		response.Fail(c, response.CodeInternal, "会话监控未启用")
		return
	}
	var request struct {
		ID string `json:"id"`
	}
	if err := c.ShouldBindJSON(&request); err != nil || !validSessionID(request.ID) {
		response.Fail(c, response.CodeBadRequest, "无效的会话标识")
		return
	}
	if request.ID == claims.ID {
		response.Fail(c, response.CodeBadRequest, "请使用退出登录结束当前会话")
		return
	}
	err := h.sessions.revoke(c.Request.Context(), request.ID, claims.UserID, false)
	if errors.Is(err, errSessionMissing) {
		response.Fail(c, response.CodeNotFound, err.Error())
		return
	}
	if err != nil {
		response.Fail(c, response.CodeInternal, "撤销会话失败")
		return
	}
	response.OK(c, nil)
}
