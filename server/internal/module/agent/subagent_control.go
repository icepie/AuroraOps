package agentmod

import (
	"context"
	"strings"

	"auroraops/internal/pkg/agent"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

// registerSubagent tracks a live delegated subagent so the user can cancel it
// or queue additional guidance while it runs.
func (r *activeRun) registerSubagent(id string, cancel context.CancelFunc) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.subagents[id] = cancel
}

func (r *activeRun) unregisterSubagent(id string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(r.subagents, id)
	delete(r.subagentSteer, id)
}

func (r *activeRun) cancelSubagent(id string) bool {
	r.mu.Lock()
	cancel, ok := r.subagents[id]
	r.mu.Unlock()
	if !ok {
		return false
	}
	cancel()
	return true
}

func (r *activeRun) steerSubagent(id, text string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, ok := r.subagents[id]; !ok {
		return false
	}
	r.subagentSteer[id] = append(r.subagentSteer[id], text)
	return true
}

// takeSubagentSteering drains one guidance message for the child session at
// its next settled response/tool boundary.
func (r *activeRun) takeSubagentSteering(id string) *agent.Message {
	r.mu.Lock()
	defer r.mu.Unlock()
	queue := r.subagentSteer[id]
	if len(queue) == 0 {
		return nil
	}
	text := queue[0]
	r.subagentSteer[id] = queue[1:]
	return &agent.Message{MessageID: agent.NewMessageID(), Role: "user", Content: text}
}

// CancelSubagent aborts a running delegated subagent by id.
// POST /admin/opsAgent/threads/:id/subagent/cancel
func (h *Handler) CancelSubagent(c *gin.Context) {
	run, _, ok := h.activeRunForThread(c)
	if !ok {
		return
	}
	var req struct {
		ID string `json:"id" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if !run.cancelSubagent(req.ID) {
		response.Fail(c, response.CodeNotFound, "子代理不存在或已结束")
		return
	}
	response.OK(c, gin.H{"cancelled": true})
}

// SteerSubagent queues extra guidance for a running delegated subagent.
// POST /admin/opsAgent/threads/:id/subagent/steer
func (h *Handler) SteerSubagent(c *gin.Context) {
	run, _, ok := h.activeRunForThread(c)
	if !ok {
		return
	}
	var req struct {
		ID      string `json:"id" binding:"required"`
		Message string `json:"message" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "请输入引导内容")
		return
	}
	text := strings.TrimSpace(req.Message)
	if text == "" {
		response.Fail(c, response.CodeBadRequest, "请输入引导内容")
		return
	}
	if len([]rune(text)) > maxQueueTextRunes {
		response.Fail(c, response.CodeBadRequest, "引导内容过长")
		return
	}
	if !run.steerSubagent(req.ID, text) {
		response.Fail(c, response.CodeNotFound, "子代理不存在或已结束")
		return
	}
	response.OK(c, gin.H{"queued": true})
}
