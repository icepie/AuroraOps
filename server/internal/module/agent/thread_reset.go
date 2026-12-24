package agentmod

import (
	"time"

	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// ResetThread clears a thread's conversation context (messages and token
// counters) while keeping the thread itself, its bound devices and model.
// POST /admin/opsAgent/threads/:id/reset
func (h *Handler) ResetThread(c *gin.Context) {
	thread, ok := h.loadOwnedThread(c)
	if !ok {
		return
	}
	if h.isThreadRunning(thread.ID) {
		response.Fail(c, response.CodeBadRequest, "请先停止当前执行再重置上下文")
		return
	}
	now := time.Now()
	err := h.db.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("thread_id = ?", thread.ID).Delete(&OpsAgentMessage{}).Error; err != nil {
			return err
		}
		thread.InputTokens = 0
		thread.OutputTokens = 0
		thread.UpdatedAt = now
		return tx.Model(&OpsAgentThread{}).Where("id = ?", thread.ID).Updates(map[string]any{
			"input_tokens":  0,
			"output_tokens": 0,
			"updated_at":    now,
		}).Error
	})
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, gin.H{"thread": thread, "reset": true})
}
