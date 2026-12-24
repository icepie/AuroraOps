package agentmod

import (
	"encoding/json"

	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

// ListSubagents returns persisted delegated-subagent runs for a thread (newest
// first), so results stay inspectable after reload.
// GET /admin/opsAgent/threads/:id/subagents
func (h *Handler) ListSubagents(c *gin.Context) {
	thread, ok := h.loadOwnedThread(c)
	if !ok {
		return
	}
	var rows []OpsAgentSubagentRun
	if err := h.db.WithContext(c.Request.Context()).
		Where("thread_id = ?", thread.ID).
		Order("id desc").
		Limit(50).
		Find(&rows).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	list := make([]gin.H, 0, len(rows))
	for _, row := range rows {
		tools := []string{}
		if row.ToolsJSON != "" {
			_ = json.Unmarshal([]byte(row.ToolsJSON), &tools)
		}
		if tools == nil {
			tools = []string{}
		}
		list = append(list, gin.H{
			"id":        row.RunID,
			"task":      row.Task,
			"tools":     tools,
			"ok":        row.Ok,
			"result":    row.Result,
			"error":     row.ErrorText,
			"createdAt": row.CreatedAt,
		})
	}
	response.OK(c, gin.H{"list": list})
}
