package agentmod

import (
	"encoding/json"
	"strings"
	"time"

	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// RecoverHistory restores the thread's messages from the latest pre-compaction
// backup. The active run must be stopped first; the backup is kept so the
// operation can be repeated or audited.
// POST /admin/opsAgent/threads/:id/history/recover
func (h *Handler) RecoverHistory(c *gin.Context) {
	thread, ok := h.loadOwnedThread(c)
	if !ok {
		return
	}
	if h.isThreadRunning(thread.ID) {
		response.Fail(c, response.CodeBadRequest, "请先停止当前执行再恢复历史")
		return
	}
	ctx := c.Request.Context()
	var backup OpsAgentHistoryBackup
	if err := h.db.WithContext(ctx).
		Where("thread_id = ?", thread.ID).
		Order("id desc").
		First(&backup).Error; err != nil {
		if err == gorm.ErrRecordNotFound {
			response.Fail(c, response.CodeBadRequest, "没有可恢复的历史备份")
			return
		}
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	var saved []OpsAgentMessage
	if err := json.Unmarshal([]byte(backup.MessagesJSON), &saved); err != nil {
		response.Fail(c, response.CodeInternal, "历史备份已损坏")
		return
	}
	rows := make([]OpsAgentMessage, 0, len(saved))
	for _, m := range saved {
		m.ID = 0
		m.ThreadID = thread.ID
		if strings.TrimSpace(m.Role) == "" {
			continue
		}
		if m.CreatedAt.IsZero() {
			m.CreatedAt = backup.CreatedAt
		}
		rows = append(rows, m)
	}
	now := time.Now()
	err := h.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("thread_id = ?", thread.ID).Delete(&OpsAgentMessage{}).Error; err != nil {
			return err
		}
		if len(rows) > 0 {
			if err := tx.Create(&rows).Error; err != nil {
				return err
			}
		}
		thread.UpdatedAt = now
		return tx.Model(&OpsAgentThread{}).Where("id = ?", thread.ID).Update("updated_at", now).Error
	})
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, gin.H{
		"recovered": len(rows),
		"thread":    thread,
		"backupAt":  backup.CreatedAt,
	})
}
