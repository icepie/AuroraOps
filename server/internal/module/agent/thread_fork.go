package agentmod

import (
	"encoding/json"
	"strings"

	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

const forkTitleSuffix = "（分支）"

// ForkThread creates a new thread by copying the source thread's messages up
// to and including the given message id.
// POST /admin/opsAgent/threads/:id/fork
func (h *Handler) ForkThread(c *gin.Context) {
	source, ok := h.loadOwnedThread(c)
	if !ok {
		return
	}
	var req struct {
		MessageID uint64 `json:"messageId" binding:"required"`
		/* "up_to" (default) copies through the message; "before" copies the
		 * context before a user message so it can be edited and resent. */
		Mode string `json:"mode"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || req.MessageID == 0 {
		response.Fail(c, response.CodeBadRequest, "请指定分支位置的消息")
		return
	}
	if req.Mode != "" && req.Mode != "up_to" && req.Mode != "before" {
		response.Fail(c, response.CodeBadRequest, "无效的分支模式")
		return
	}
	if h.isThreadRunning(source.ID) {
		response.Fail(c, response.CodeBadRequest, "当前会话正在执行，请稍后再创建分支")
		return
	}

	ctx := c.Request.Context()
	var msgs []OpsAgentMessage
	if err := h.db.WithContext(ctx).
		Where("thread_id = ?", source.ID).
		Order("id asc").
		Find(&msgs).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	cutIdx := -1
	for i := range msgs {
		if msgs[i].ID == req.MessageID {
			cutIdx = i
			break
		}
	}
	if cutIdx < 0 {
		response.Fail(c, response.CodeBadRequest, "消息不存在或不属于该会话")
		return
	}
	var cut []OpsAgentMessage
	if req.Mode == "before" {
		if msgs[cutIdx].Role != "user" {
			response.Fail(c, response.CodeBadRequest, "只能在用户消息上创建编辑分支")
			return
		}
		cut = msgs[:cutIdx]
	} else {
		cut = msgs[:cutIdx+1]
		if len(cut) > 0 && cut[len(cut)-1].Role == "tool" {
			response.Fail(c, response.CodeBadRequest, "不能在孤立的工具结果处创建分支")
			return
		}
	}
	// A tool call must have its matching tool result included in the fork, or
	// providers reject the replayed history. Ensure no trailing assistant tool
	// calls are unanswered inside the copied suffix.
	if err := validateForkTail(cut); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}

	title := strings.TrimSpace(source.Title)
	if title == "" {
		title = "新对话"
	}
	titleRunes := []rune(title + forkTitleSuffix)
	if len(titleRunes) > 80 {
		titleRunes = titleRunes[:80]
	}
	next := OpsAgentThread{
		UserID:        source.UserID,
		Title:         string(titleRunes),
		DeviceID:      source.DeviceID,
		DeviceIDsJSON: source.DeviceIDsJSON,
		Model:         source.Model,
	}
	err := h.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(&next).Error; err != nil {
			return err
		}
		rows := make([]OpsAgentMessage, 0, len(cut))
		for _, m := range cut {
			rows = append(rows, OpsAgentMessage{
				ThreadID:      next.ID,
				Role:          m.Role,
				Content:       m.Content,
				Reasoning:     m.Reasoning,
				ToolCallsJSON: m.ToolCallsJSON,
				ToolCallID:    m.ToolCallID,
				ToolName:      m.ToolName,
				IsError:       m.IsError,
			})
		}
		if len(rows) == 0 {
			return nil
		}
		return tx.Create(&rows).Error
	})
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	hydrateThread(&next)
	response.OK(c, next)
}

// validateForkTail rejects a copied suffix whose last assistant message leaves
// tool calls without results (the provider would see an invalid transcript).
func validateForkTail(msgs []OpsAgentMessage) error {
	answered := map[string]bool{}
	for _, m := range msgs {
		if m.Role == "tool" && m.ToolCallID != "" {
			answered[m.ToolCallID] = true
		}
	}
	for i := len(msgs) - 1; i >= 0; i-- {
		m := msgs[i]
		if m.Role == "user" {
			return nil
		}
		if m.Role == "assistant" && m.ToolCallsJSON != "" {
			ids := extractToolCallIDs(m.ToolCallsJSON)
			for _, id := range ids {
				if !answered[id] {
					return errForkUnfinishedTools
				}
			}
		}
	}
	return nil
}

type forkTailError struct{}

func (forkTailError) Error() string {
	return "分支末尾包含未完成的工具调用，请更靠后选择消息"
}

var errForkUnfinishedTools error = forkTailError{}

func extractToolCallIDs(raw string) []string {
	var calls []struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal([]byte(raw), &calls); err != nil {
		return nil
	}
	ids := make([]string, 0, len(calls))
	for _, c := range calls {
		if c.ID != "" {
			ids = append(ids, c.ID)
		}
	}
	return ids
}
