package agentmod

import (
	"fmt"
	"strings"

	"auroraops/internal/pkg/agent"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

const (
	maxQueueTextRunes  = 8000
	maxQueueImages     = 4
	maxQueueImageBytes = 8 * 1024 * 1024 // base64 payload length per image
)

// validateQueueImages bounds queued guidance attachments: at most 4 images,
// each an image/* data payload (base64) within the size ceiling.
func validateQueueImages(images []agent.MessageImage) error {
	if len(images) > maxQueueImages {
		return fmt.Errorf("最多附带 %d 张图片", maxQueueImages)
	}
	for _, img := range images {
		if !strings.HasPrefix(strings.ToLower(strings.TrimSpace(img.Mime)), "image/") {
			return fmt.Errorf("仅支持图片附件")
		}
		if len(img.Data) == 0 {
			return fmt.Errorf("图片数据为空")
		}
		if len(img.Data) > maxQueueImageBytes {
			return fmt.Errorf("图片过大")
		}
	}
	return nil
}

// activeQueue looks up the thread's active run without failing when idle.
// The ownership check still happens through loadOwnedThread.
func (h *Handler) activeQueue(c *gin.Context) (*activeRun, bool) {
	thread, ok := h.loadOwnedThread(c)
	if !ok {
		return nil, false
	}
	h.runMu.Lock()
	run := h.runs[thread.ID]
	h.runMu.Unlock()
	return run, true
}

// QueueList returns the pending guidance queue of the thread.
// GET /admin/opsAgent/threads/:id/queue
func (h *Handler) QueueList(c *gin.Context) {
	run, ok := h.activeQueue(c)
	if !ok {
		return
	}
	if run == nil {
		response.OK(c, gin.H{"queue": []QueueItem{}})
		return
	}
	response.OK(c, gin.H{"queue": run.Queue()})
}

// QueueUpdate edits a queued guidance message in place.
// POST /admin/opsAgent/threads/:id/queue/update
func (h *Handler) QueueUpdate(c *gin.Context) {
	run, ok := h.activeQueue(c)
	if !ok {
		return
	}
	if run == nil {
		response.Fail(c, response.CodeBadRequest, "当前会话没有正在执行的任务")
		return
	}
	var req struct {
		ID   string `json:"id" binding:"required"`
		Text string `json:"text" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "请输入排队消息内容")
		return
	}
	text := strings.TrimSpace(req.Text)
	if text == "" {
		response.Fail(c, response.CodeBadRequest, "排队消息不能为空")
		return
	}
	if len([]rune(text)) > maxQueueTextRunes {
		response.Fail(c, response.CodeBadRequest, "排队消息过长")
		return
	}
	if !run.updateQueued(req.ID, text) {
		response.Fail(c, response.CodeNotFound, "排队消息已不存在")
		return
	}
	response.OK(c, gin.H{"queue": run.Queue()})
}

// QueueRemove drops a queued guidance message.
// POST /admin/opsAgent/threads/:id/queue/remove
func (h *Handler) QueueRemove(c *gin.Context) {
	run, ok := h.activeQueue(c)
	if !ok {
		return
	}
	if run == nil {
		response.Fail(c, response.CodeBadRequest, "当前会话没有正在执行的任务")
		return
	}
	var req struct {
		ID string `json:"id" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if !run.removeQueued(req.ID) {
		response.Fail(c, response.CodeNotFound, "排队消息已不存在")
		return
	}
	response.OK(c, gin.H{"queue": run.Queue()})
}

// QueuePromote moves a queued message to the front of the queue.
// POST /admin/opsAgent/threads/:id/queue/promote
func (h *Handler) QueuePromote(c *gin.Context) {
	run, ok := h.activeQueue(c)
	if !ok {
		return
	}
	if run == nil {
		response.Fail(c, response.CodeBadRequest, "当前会话没有正在执行的任务")
		return
	}
	var req struct {
		ID string `json:"id" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if !run.promoteQueued(req.ID) {
		response.Fail(c, response.CodeNotFound, "排队消息已不存在")
		return
	}
	response.OK(c, gin.H{"queue": run.Queue()})
}

// QueueReorder replaces the queue order with a permutation of its current IDs.
// POST /admin/opsAgent/threads/:id/queue/reorder
func (h *Handler) QueueReorder(c *gin.Context) {
	run, ok := h.activeQueue(c)
	if !ok {
		return
	}
	if run == nil {
		response.Fail(c, response.CodeBadRequest, "当前会话没有正在执行的任务")
		return
	}
	var req struct {
		IDs []string `json:"ids" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if !run.reorderQueue(req.IDs) {
		response.Fail(c, response.CodeBadRequest, "队列已变化，请按当前顺序重试")
		return
	}
	response.OK(c, gin.H{"queue": run.Queue()})
}
