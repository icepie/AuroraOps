package agentmod

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"auroraops/internal/middleware"
	"auroraops/internal/module/ops"
	"auroraops/internal/module/tunnel"
	"auroraops/internal/pkg/agent"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

type Handler struct {
	db        *gorm.DB
	tunnel    *tunnel.Manager
	canAccess func(c *gin.Context, deviceID uint64) bool
	filterIDs func(c *gin.Context, ids []uint64) []uint64
	runMu     sync.Mutex
	runs      map[uint64]*activeRun
}

func NewHandler(db *gorm.DB, tm *tunnel.Manager) *Handler {
	if db != nil {
		_ = AutoMigrate(db)
	}
	return &Handler{
		db:     db,
		tunnel: tm,
		runs:   make(map[uint64]*activeRun),
	}
}

func (h *Handler) WithDeviceAccess(
	canAccess func(c *gin.Context, deviceID uint64) bool,
	filterIDs func(c *gin.Context, ids []uint64) []uint64,
) *Handler {
	h.canAccess = canAccess
	h.filterIDs = filterIDs
	return h
}

func (h *Handler) loadConfig(ctx context.Context) OpsAgentConfig {
	cfg := defaultAgentConfig()
	if h.db == nil {
		return cfg
	}
	var row OpsAgentConfig
	if err := h.db.WithContext(ctx).First(&row, 1).Error; err == nil {
		if strings.TrimSpace(row.API) == "" {
			row.API = "openai-completions"
		}
		if row.MaxOutputTokens <= 0 {
			row.MaxOutputTokens = 8192
		}
		if row.MaxTurns <= 0 {
			row.MaxTurns = 25
		}
		if strings.TrimSpace(row.SystemPrompt) == "" {
			row.SystemPrompt = DefaultSystemPrompt
		}
		return row
	}
	return cfg
}

func callerUserID(c *gin.Context) int64 {
	if claims, ok := middleware.CurrentClaims(c); ok && claims != nil && claims.UserID > 0 {
		return claims.UserID
	}
	return 0
}

// Status returns lightweight feature availability for the「智能体」workspace.
// GET /admin/opsAgent/status
func (h *Handler) Status(c *gin.Context) {
	cfg := h.loadConfig(c.Request.Context())
	configured := strings.TrimSpace(cfg.BaseURL) != "" && strings.TrimSpace(cfg.Model) != ""
	response.OK(c, gin.H{
		"enabled":         cfg.Enabled,
		"configured":      configured,
		"api":             cfg.API,
		"model":           cfg.Model,
		"allowCua":        cfg.AllowCua,
		"allowExec":       cfg.AllowExec,
		"allowFiles":      cfg.AllowFiles,
		"allowTelemetry":  cfg.AllowTelemetry,
		"reasoningEffort": cfg.ReasoningEffort,
	})
}

// GetConfig returns full system feature configuration (with API key masked).
// GET /admin/opsAgent/config (Super Admin)
func (h *Handler) GetConfig(c *gin.Context) {
	cfg := h.loadConfig(c.Request.Context())
	response.OK(c, gin.H{
		"enabled":         cfg.Enabled,
		"api":             cfg.API,
		"baseUrl":         cfg.BaseURL,
		"hasApiKey":       strings.TrimSpace(cfg.APIKey) != "",
		"apiKeyMasked":    maskSecret(cfg.APIKey),
		"model":           cfg.Model,
		"maxOutputTokens": cfg.MaxOutputTokens,
		"maxTurns":        cfg.MaxTurns,
		"reasoningEffort": cfg.ReasoningEffort,
		"systemPrompt":    cfg.SystemPrompt,
		"allowCua":        cfg.AllowCua,
		"allowExec":       cfg.AllowExec,
		"allowFiles":      cfg.AllowFiles,
		"allowTelemetry":  cfg.AllowTelemetry,
		"updatedAt":       cfg.UpdatedAt,
	})
}

// SaveConfig updates system feature configuration for「智能体」.
// POST /admin/opsAgent/config (Super Admin)
func (h *Handler) SaveConfig(c *gin.Context) {
	var req struct {
		Enabled         bool   `json:"enabled"`
		API             string `json:"api"`
		BaseURL         string `json:"baseUrl"`
		APIKey          string `json:"apiKey"`
		ClearAPIKey     bool   `json:"clearApiKey"`
		Model           string `json:"model"`
		MaxOutputTokens int    `json:"maxOutputTokens"`
		MaxTurns        int    `json:"maxTurns"`
		ReasoningEffort string `json:"reasoningEffort"`
		SystemPrompt    string `json:"systemPrompt"`
		AllowCua        *bool  `json:"allowCua"`
		AllowExec       *bool  `json:"allowExec"`
		AllowFiles      *bool  `json:"allowFiles"`
		AllowTelemetry  *bool  `json:"allowTelemetry"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "配置参数格式错误: "+err.Error())
		return
	}
	cur := h.loadConfig(c.Request.Context())
	cur.ID = 1
	cur.Enabled = req.Enabled
	apiMode := strings.TrimSpace(req.API)
	switch apiMode {
	case "", "openai-completions", "openai-responses", "anthropic-messages":
		if apiMode == "" {
			apiMode = "openai-completions"
		}
		cur.API = apiMode
	default:
		response.Fail(c, response.CodeBadRequest, "不支持的接口协议，仅支持 openai-completions / openai-responses / anthropic-messages")
		return
	}
	cur.BaseURL = strings.TrimRight(strings.TrimSpace(req.BaseURL), "/")
	if req.ClearAPIKey {
		cur.APIKey = ""
	} else if strings.TrimSpace(req.APIKey) != "" {
		cur.APIKey = strings.TrimSpace(req.APIKey)
	}
	cur.Model = strings.TrimSpace(req.Model)
	if req.MaxOutputTokens >= 256 && req.MaxOutputTokens <= 128000 {
		cur.MaxOutputTokens = req.MaxOutputTokens
	}
	if req.MaxTurns >= 1 && req.MaxTurns <= 100 {
		cur.MaxTurns = req.MaxTurns
	}
	effort := strings.ToLower(strings.TrimSpace(req.ReasoningEffort))
	switch effort {
	case "", "off", "low", "medium", "high":
		if effort == "off" {
			effort = ""
		}
		cur.ReasoningEffort = effort
	default:
		response.Fail(c, response.CodeBadRequest, "推理强度仅支持空/off/low/medium/high")
		return
	}
	if strings.TrimSpace(req.SystemPrompt) != "" {
		cur.SystemPrompt = req.SystemPrompt
	} else {
		cur.SystemPrompt = DefaultSystemPrompt
	}
	if req.AllowCua != nil {
		cur.AllowCua = *req.AllowCua
	}
	if req.AllowExec != nil {
		cur.AllowExec = *req.AllowExec
	}
	if req.AllowFiles != nil {
		cur.AllowFiles = *req.AllowFiles
	}
	if req.AllowTelemetry != nil {
		cur.AllowTelemetry = *req.AllowTelemetry
	}
	cur.UpdatedAt = time.Now()

	if err := h.db.WithContext(c.Request.Context()).Save(&cur).Error; err != nil {
		response.Fail(c, response.CodeInternal, "保存智能体配置失败: "+err.Error())
		return
	}
	h.GetConfig(c)
}

// TestConfig tests LLM connectivity using saved or supplied credentials.
// POST /admin/opsAgent/config/test (Super Admin)
func (h *Handler) TestConfig(c *gin.Context) {
	var req struct {
		API     string `json:"api"`
		BaseURL string `json:"baseUrl"`
		APIKey  string `json:"apiKey"`
		Model   string `json:"model"`
	}
	_ = c.ShouldBindJSON(&req)
	cfg := h.loadConfig(c.Request.Context())
	if strings.TrimSpace(req.API) != "" {
		cfg.API = strings.TrimSpace(req.API)
	}
	if strings.TrimSpace(req.BaseURL) != "" {
		cfg.BaseURL = strings.TrimRight(strings.TrimSpace(req.BaseURL), "/")
	}
	if strings.TrimSpace(req.APIKey) != "" {
		cfg.APIKey = strings.TrimSpace(req.APIKey)
	}
	if strings.TrimSpace(req.Model) != "" {
		cfg.Model = strings.TrimSpace(req.Model)
	}
	if cfg.BaseURL == "" || cfg.Model == "" {
		response.Fail(c, response.CodeBadRequest, "请先填写 Base URL 与模型名称")
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), 30*time.Second)
	defer cancel()
	sess := agent.New(agent.Config{
		API:             cfg.API,
		BaseURL:         cfg.BaseURL,
		APIKey:          cfg.APIKey,
		Model:           cfg.Model,
		MaxOutputTokens: 256,
		MaxTurns:        1,
		SystemPrompt:    "Reply concisely with OK.",
	})
	start := time.Now()
	reply, err := sess.Run(ctx, "请回复 OK 以确认连接正常。", nil)
	if err != nil {
		response.Fail(c, response.CodeBadRequest, "模型连通性测试失败: "+err.Error())
		return
	}
	response.OK(c, gin.H{
		"ok":        true,
		"latencyMs": time.Since(start).Milliseconds(),
		"reply":     strings.TrimSpace(reply),
	})
}

func hydrateThread(t *OpsAgentThread) {
	if t == nil {
		return
	}
	var ids []uint64
	if strings.TrimSpace(t.DeviceIDsJSON) != "" {
		_ = json.Unmarshal([]byte(t.DeviceIDsJSON), &ids)
	}
	if len(ids) == 0 && t.DeviceID > 0 {
		ids = []uint64{t.DeviceID}
	}
	if ids == nil {
		ids = []uint64{}
	}
	t.DeviceIDs = ids
}

func normalizeDeviceIDs(ids []uint64, single uint64) ([]uint64, string, uint64) {
	seen := map[uint64]bool{}
	out := make([]uint64, 0, len(ids)+1)
	for _, id := range ids {
		if id > 0 && !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	if len(out) == 0 && single > 0 {
		out = append(out, single)
	}
	b, _ := json.Marshal(out)
	primary := uint64(0)
	if len(out) == 1 {
		primary = out[0]
	}
	return out, string(b), primary
}

// ListThreads returns all threads belonging to the current user.
// GET /admin/opsAgent/threads
func (h *Handler) ListThreads(c *gin.Context) {
	uid := callerUserID(c)
	var list []OpsAgentThread
	if err := h.db.WithContext(c.Request.Context()).
		Where("user_id = ?", uid).
		Order("updated_at desc, id desc").
		Limit(100).
		Find(&list).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	for i := range list {
		hydrateThread(&list[i])
	}
	response.OK(c, gin.H{"list": list})
}

// CreateThread creates a new conversation thread.
// POST /admin/opsAgent/threads
func (h *Handler) CreateThread(c *gin.Context) {
	cfg := h.loadConfig(c.Request.Context())
	if !cfg.Enabled {
		response.Fail(c, response.CodeForbidden, "智能体功能未开启，请前往系统设置开启后再使用")
		return
	}
	var req struct {
		Title     string   `json:"title"`
		DeviceID  uint64   `json:"deviceId"`
		DeviceIDs []uint64 `json:"deviceIds"`
	}
	_ = c.ShouldBindJSON(&req)
	title := strings.TrimSpace(req.Title)
	if title == "" {
		title = "新对话"
	}
	if len([]rune(title)) > 80 {
		title = string([]rune(title)[:80])
	}
	ids, idsJSON, primaryID := normalizeDeviceIDs(req.DeviceIDs, req.DeviceID)
	for _, id := range ids {
		if h.canAccess != nil && !h.canAccess(c, id) {
			response.Fail(c, response.CodeForbidden, fmt.Sprintf("无权访问设备 #%d", id))
			return
		}
	}
	now := time.Now()
	row := OpsAgentThread{
		UserID:        callerUserID(c),
		Title:         title,
		DeviceID:      primaryID,
		DeviceIDsJSON: idsJSON,
		DeviceIDs:     ids,
		Model:         cfg.Model,
		CreatedAt:     now,
		UpdatedAt:     now,
	}
	if err := h.db.WithContext(c.Request.Context()).Create(&row).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, row)
}

func (h *Handler) loadOwnedThread(c *gin.Context) (*OpsAgentThread, bool) {
	id, err := strconv.ParseUint(strings.TrimSpace(c.Param("id")), 10, 64)
	if err != nil || id == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的会话 ID")
		return nil, false
	}
	var row OpsAgentThread
	if err := h.db.WithContext(c.Request.Context()).First(&row, id).Error; err != nil {
		response.Fail(c, response.CodeNotFound, "会话不存在")
		return nil, false
	}
	if row.UserID != callerUserID(c) {
		response.Fail(c, response.CodeForbidden, "无权访问该会话")
		return nil, false
	}
	hydrateThread(&row)
	return &row, true
}

// GetThread returns one thread and its ordered messages.
// GET /admin/opsAgent/threads/:id
func (h *Handler) GetThread(c *gin.Context) {
	thread, ok := h.loadOwnedThread(c)
	if !ok {
		return
	}
	var msgs []OpsAgentMessage
	if err := h.db.WithContext(c.Request.Context()).
		Where("thread_id = ?", thread.ID).
		Order("id asc").
		Find(&msgs).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, gin.H{
		"thread":   thread,
		"messages": msgs,
	})
}

// UpdateThread renames a thread or changes its bound target devices.
// POST /admin/opsAgent/threads/:id/update
func (h *Handler) UpdateThread(c *gin.Context) {
	thread, ok := h.loadOwnedThread(c)
	if !ok {
		return
	}
	var req struct {
		Title     *string   `json:"title"`
		DeviceID  *uint64   `json:"deviceId"`
		DeviceIDs *[]uint64 `json:"deviceIds"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if req.Title != nil {
		t := strings.TrimSpace(*req.Title)
		if t != "" {
			if len([]rune(t)) > 80 {
				t = string([]rune(t)[:80])
			}
			thread.Title = t
		}
	}
	if req.DeviceIDs != nil {
		ids, idsJSON, primaryID := normalizeDeviceIDs(*req.DeviceIDs, 0)
		for _, id := range ids {
			if h.canAccess != nil && !h.canAccess(c, id) {
				response.Fail(c, response.CodeForbidden, fmt.Sprintf("无权访问设备 #%d", id))
				return
			}
		}
		thread.DeviceIDs = ids
		thread.DeviceIDsJSON = idsJSON
		thread.DeviceID = primaryID
	} else if req.DeviceID != nil {
		ids, idsJSON, primaryID := normalizeDeviceIDs(nil, *req.DeviceID)
		for _, id := range ids {
			if h.canAccess != nil && !h.canAccess(c, id) {
				response.Fail(c, response.CodeForbidden, fmt.Sprintf("无权访问设备 #%d", id))
				return
			}
		}
		thread.DeviceIDs = ids
		thread.DeviceIDsJSON = idsJSON
		thread.DeviceID = primaryID
	}
	thread.UpdatedAt = time.Now()
	if err := h.db.WithContext(c.Request.Context()).Save(thread).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, thread)
}

// DeleteThread deletes a thread and all its messages.
// POST /admin/opsAgent/threads/:id/delete
func (h *Handler) DeleteThread(c *gin.Context) {
	thread, ok := h.loadOwnedThread(c)
	if !ok {
		return
	}
	err := h.db.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("thread_id = ?", thread.ID).Delete(&OpsAgentMessage{}).Error; err != nil {
			return err
		}
		return tx.Delete(&OpsAgentThread{}, thread.ID).Error
	})
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, gin.H{"deleted": true})
}

// Chat executes one streaming agent turn on the thread over SSE (text/event-stream).
// POST /admin/opsAgent/threads/:id/chat
func (h *Handler) Chat(c *gin.Context) {
	cfg := h.loadConfig(c.Request.Context())
	if !cfg.Enabled {
		response.Fail(c, response.CodeForbidden, "智能体功能未开启，请前往系统设置开启后再使用")
		return
	}
	if strings.TrimSpace(cfg.BaseURL) == "" || strings.TrimSpace(cfg.Model) == "" {
		response.Fail(c, response.CodeBadRequest, "智能体模型尚未配置，请先在系统设置中配置 Base URL 和模型名称")
		return
	}
	thread, ok := h.loadOwnedThread(c)
	if !ok {
		return
	}
	var req struct {
		Message         string               `json:"message" binding:"required"`
		DeviceID        *uint64              `json:"deviceId"`
		DeviceIDs       *[]uint64            `json:"deviceIds"`
		ReasoningEffort string               `json:"reasoningEffort"`
		PermMode        string               `json:"permMode"` // "auto" | "ask" | "ask_all"
		Images          []agent.MessageImage `json:"images"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "请输入消息内容")
		return
	}
	prompt := strings.TrimSpace(req.Message)
	if prompt == "" && len(req.Images) == 0 {
		response.Fail(c, response.CodeBadRequest, "消息内容不能为空")
		return
	}
	if req.DeviceIDs != nil {
		ids, idsJSON, primaryID := normalizeDeviceIDs(*req.DeviceIDs, 0)
		for _, id := range ids {
			if h.canAccess != nil && !h.canAccess(c, id) {
				response.Fail(c, response.CodeForbidden, fmt.Sprintf("无权访问设备 #%d", id))
				return
			}
		}
		thread.DeviceIDs = ids
		thread.DeviceIDsJSON = idsJSON
		thread.DeviceID = primaryID
	} else if req.DeviceID != nil {
		ids, idsJSON, primaryID := normalizeDeviceIDs(nil, *req.DeviceID)
		for _, id := range ids {
			if h.canAccess != nil && !h.canAccess(c, id) {
				response.Fail(c, response.CodeForbidden, fmt.Sprintf("无权访问设备 #%d", id))
				return
			}
		}
		thread.DeviceIDs = ids
		thread.DeviceIDsJSON = idsJSON
		thread.DeviceID = primaryID
	}

	// Load prior history from DB.
	var dbMsgs []OpsAgentMessage
	if err := h.db.WithContext(c.Request.Context()).
		Where("thread_id = ?", thread.ID).
		Order("id asc").
		Find(&dbMsgs).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	history := make([]agent.Message, 0, len(dbMsgs))
	for _, m := range dbMsgs {
		am := agent.Message{
			Role:       m.Role,
			Content:    m.Content,
			Reasoning:  m.Reasoning,
			ToolCallID: m.ToolCallID,
		}
		if m.ToolCallsJSON != "" {
			var tcs []agent.ToolCall
			if json.Unmarshal([]byte(m.ToolCallsJSON), &tcs) == nil {
				am.ToolCalls = tcs
			}
		}
		history = append(history, am)
	}
	priorCount := len(history)

	// Auto-title on first message.
	if priorCount == 0 && (thread.Title == "" || thread.Title == "新对话") {
		titleSrc := prompt
		if titleSrc == "" {
			titleSrc = "图片诊断对话"
		}
		r := []rune(titleSrc)
		if len(r) > 28 {
			thread.Title = string(r[:28]) + "..."
		} else {
			thread.Title = titleSrc
		}
	}

	sysPrompt := strings.TrimSpace(cfg.SystemPrompt)
	if sysPrompt == "" {
		sysPrompt = DefaultSystemPrompt
	}
	if len(thread.DeviceIDs) > 0 {
		var selectedDevs []ops.OpsDevice
		_ = h.db.WithContext(c.Request.Context()).Where("id IN ?", thread.DeviceIDs).Order("id asc").Find(&selectedDevs).Error
		var lines []string
		for _, d := range selectedDevs {
			st := "离线"
			if h.tunnel != nil && h.tunnel.HasAgentChannel(d.ID) {
				st = "在线"
			}
			lines = append(lines, fmt.Sprintf("- #%d %s (%s, %s/%s, %s)", d.ID, d.Name, d.IP, d.OsName, d.Architecture, st))
		}
		if len(thread.DeviceIDs) == 1 {
			sysPrompt += fmt.Sprintf("\n当前会话绑定的目标设备：\n%s\n调用设备工具时如未指定 device_id 将默认作用于 #%d。", strings.Join(lines, "\n"), thread.DeviceIDs[0])
		} else {
			sysPrompt += fmt.Sprintf("\n当前会话已选定 %d 台目标设备：\n%s\n请按需对这些设备分别调用工具或使用 batch_exec_command 批量执行。", len(thread.DeviceIDs), strings.Join(lines, "\n"))
		}
	} else {
		sysPrompt += "\n当前会话模式为「全部设备」：可通过 list_devices 查询全部可访问设备并按需操作任意目标设备，或使用 batch_exec_command 批量巡检。"
	}

	// Switch response to SSE streaming.
	w := c.Writer
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)

	flusher, _ := w.(http.Flusher)
	var sseMu sync.Mutex
	writeSSE := func(event string, data any) {
		sseMu.Lock()
		defer sseMu.Unlock()
		b, _ := json.Marshal(data)
		fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, b)
		if flusher != nil {
			flusher.Flush()
		}
	}

	runCtx, cancelRun := context.WithCancel(c.Request.Context())
	defer cancelRun()
	permMode := strings.ToLower(strings.TrimSpace(req.PermMode))
	if permMode != "ask" && permMode != "ask_all" {
		permMode = "auto"
	}
	run := newActiveRun(callerUserID(c), permMode, cancelRun)
	h.runMu.Lock()
	if prev := h.runs[thread.ID]; prev != nil {
		prev.cancel()
	}
	h.runs[thread.ID] = run
	h.runMu.Unlock()
	defer func() {
		h.runMu.Lock()
		if h.runs[thread.ID] == run {
			delete(h.runs, thread.ID)
		}
		h.runMu.Unlock()
	}()

	tools := buildTools(cfg, &toolDeps{
		db:                h.db,
		tunnel:            h.tunnel,
		ginCtx:            c,
		defaultDeviceID:   thread.DeviceID,
		selectedDeviceIDs: thread.DeviceIDs,
		canAccess:         h.canAccess,
		filterIDs:         h.filterIDs,
		onTodos: func(raw json.RawMessage) {
			writeSSE("todo", gin.H{"todos": json.RawMessage(raw)})
		},
		ask: func(ctx context.Context, question string, options []askOption) string {
			askID := newInteractionID()
			ch := run.registerAsk(askID)
			defer run.clearAsk(askID)
			writeSSE("ask_request", gin.H{
				"id":       askID,
				"question": question,
				"options":  options,
			})
			select {
			case ans := <-ch:
				return ans
			case <-ctx.Done():
				return ""
			case <-time.After(5 * time.Minute):
				return ""
			}
		},
	})

	effort := cfg.ReasoningEffort
	switch strings.ToLower(strings.TrimSpace(req.ReasoningEffort)) {
	case "off":
		effort = ""
	case "low", "medium", "high":
		effort = strings.ToLower(strings.TrimSpace(req.ReasoningEffort))
	}
	if magic := magicTurnEffort(prompt); magic != "" {
		effort = magic
	}

	var approveFn func(tc agent.ToolCall, args json.RawMessage) (bool, error)
	if permMode != "auto" {
		approveFn = func(tc agent.ToolCall, args json.RawMessage) (bool, error) {
			if run.getPermMode() == "auto" {
				return true, nil
			}
			appID := newInteractionID()
			ch := run.registerApproval(appID)
			defer run.clearApproval(appID)
			writeSSE("approval_request", gin.H{
				"id":      appID,
				"name":    tc.Name,
				"args":    string(args),
				"summary": tc.Summary,
			})
			select {
			case decision := <-ch:
				if decision == "always" {
					run.setPermMode("auto")
					return true, nil
				}
				return decision == "approved", nil
			case <-runCtx.Done():
				return false, runCtx.Err()
			case <-time.After(5 * time.Minute):
				return false, fmt.Errorf("审批超时")
			}
		}
	}

	sess := agent.New(agent.Config{
		API:             cfg.API,
		BaseURL:         cfg.BaseURL,
		APIKey:          cfg.APIKey,
		Model:           cfg.Model,
		MaxOutputTokens: cfg.MaxOutputTokens,
		MaxTurns:        cfg.MaxTurns,
		ReasoningEffort: effort,
		SystemPrompt:    sysPrompt,
		Tools:           tools,
		Approve:         approveFn,
		ApproveAll: func() bool {
			return run.getPermMode() == "ask_all"
		},
	})
	if len(history) > 0 {
		sess.SetHistory(history)
	}

	var totalUsage agent.Usage
	_, runErr := sess.RunTurnWithSteering(runCtx, prompt, req.Images, effort, func(ev agent.Event) {
		switch ev.Type {
		case agent.EventAssistantStart:
			writeSSE("assistant_start", gin.H{"messageId": ev.MessageID})
		case agent.EventUserInput:
			writeSSE("user_input", gin.H{"messageId": ev.MessageID, "text": ev.Text})
		case agent.EventReasoning:
			writeSSE("reasoning", gin.H{"delta": ev.Text})
		case agent.EventTextDelta:
			writeSSE("text_delta", gin.H{"delta": ev.Text})
		case agent.EventToolStart:
			writeSSE("tool_start", gin.H{
				"id":      ev.ToolID,
				"name":    ev.ToolName,
				"args":    string(ev.ToolArgs),
				"summary": ev.Summary,
			})
		case agent.EventToolEnd:
			writeSSE("tool_end", gin.H{
				"id":      ev.ToolID,
				"name":    ev.ToolName,
				"result":  ev.ToolResult,
				"diff":    ev.Diff,
				"isError": ev.IsError,
			})
		case agent.EventTodo:
			writeSSE("todo", gin.H{"todos": json.RawMessage(ev.ToolResult)})
		case agent.EventDone:
			totalUsage = ev.Usage
		}
	}, run.takeSteering)

	// Persist all new messages appended during this turn.
	fullHistory := sess.History()
	if len(fullHistory) > priorCount {
		newMsgs := fullHistory[priorCount:]
		toolNameByID := map[string]string{}
		for _, m := range fullHistory {
			for _, tc := range m.ToolCalls {
				toolNameByID[tc.ID] = tc.Name
			}
		}
		now := time.Now()
		rows := make([]OpsAgentMessage, 0, len(newMsgs))
		for _, m := range newMsgs {
			if m.ContextOnly {
				continue
			}
			var tcsJSON string
			if len(m.ToolCalls) > 0 {
				if b, err := json.Marshal(m.ToolCalls); err == nil {
					tcsJSON = string(b)
				}
			}
			rows = append(rows, OpsAgentMessage{
				ThreadID:      thread.ID,
				Role:          m.Role,
				Content:       m.Content,
				Reasoning:     m.Reasoning,
				ToolCallsJSON: tcsJSON,
				ToolCallID:    m.ToolCallID,
				ToolName:      toolNameByID[m.ToolCallID],
				IsError:       m.Role == "tool" && strings.HasPrefix(m.Content, "error:"),
				CreatedAt:     now,
			})
		}
		if len(rows) > 0 {
			_ = h.db.WithContext(context.Background()).Create(&rows).Error
		}
		thread.Model = cfg.Model
		thread.InputTokens += totalUsage.InputTokens
		thread.OutputTokens += totalUsage.OutputTokens
		thread.UpdatedAt = now
		_ = h.db.WithContext(context.Background()).Save(thread).Error
	}

	if runErr != nil {
		writeSSE("error", gin.H{"message": runErr.Error()})
		return
	}
	writeSSE("done", gin.H{
		"thread": thread,
		"usage":  totalUsage,
	})
}

func (h *Handler) activeRunForThread(c *gin.Context) (*activeRun, uint64, bool) {
	thread, ok := h.loadOwnedThread(c)
	if !ok {
		return nil, 0, false
	}
	h.runMu.Lock()
	run := h.runs[thread.ID]
	h.runMu.Unlock()
	if run == nil {
		response.Fail(c, response.CodeBadRequest, "当前会话没有正在执行的任务")
		return nil, thread.ID, false
	}
	return run, thread.ID, true
}

// Approve resolves a pending tool-approval request for an active run.
// POST /admin/opsAgent/threads/:id/approve
func (h *Handler) Approve(c *gin.Context) {
	run, _, ok := h.activeRunForThread(c)
	if !ok {
		return
	}
	var req struct {
		ID       string `json:"id" binding:"required"`
		Decision string `json:"decision" binding:"required"` // "approved" | "always" | "denied"
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if !run.resolveApproval(req.ID, strings.ToLower(strings.TrimSpace(req.Decision))) {
		response.Fail(c, response.CodeNotFound, "审批请求不存在或已过期")
		return
	}
	response.OK(c, gin.H{"ok": true})
}

// Answer resolves a pending interactive ask request for an active run.
// POST /admin/opsAgent/threads/:id/answer
func (h *Handler) Answer(c *gin.Context) {
	run, _, ok := h.activeRunForThread(c)
	if !ok {
		return
	}
	var req struct {
		ID     string `json:"id" binding:"required"`
		Answer string `json:"answer"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if !run.resolveAsk(req.ID, req.Answer) {
		response.Fail(c, response.CodeNotFound, "提问请求不存在或已过期")
		return
	}
	response.OK(c, gin.H{"ok": true})
}

// Steer enqueues mid-turn guidance consumed at the next settled tool boundary.
// POST /admin/opsAgent/threads/:id/steer
func (h *Handler) Steer(c *gin.Context) {
	run, _, ok := h.activeRunForThread(c)
	if !ok {
		return
	}
	var req struct {
		Message string `json:"message" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.Message) == "" {
		response.Fail(c, response.CodeBadRequest, "请输入引导内容")
		return
	}
	run.enqueueSteering(strings.TrimSpace(req.Message))
	response.OK(c, gin.H{"queued": true})
}

// Stop cancels an active running turn on the thread.
// POST /admin/opsAgent/threads/:id/stop
func (h *Handler) Stop(c *gin.Context) {
	thread, ok := h.loadOwnedThread(c)
	if !ok {
		return
	}
	h.runMu.Lock()
	run := h.runs[thread.ID]
	h.runMu.Unlock()
	if run != nil {
		run.cancel()
	}
	response.OK(c, gin.H{"stopped": true})
}

// Compact summarizes older conversation turns via rdev's pkg/agent Compact engine.
// POST /admin/opsAgent/threads/:id/compact
func (h *Handler) Compact(c *gin.Context) {
	cfg := h.loadConfig(c.Request.Context())
	if !cfg.Enabled || strings.TrimSpace(cfg.BaseURL) == "" || strings.TrimSpace(cfg.Model) == "" {
		response.Fail(c, response.CodeBadRequest, "智能体未开启或未配置模型")
		return
	}
	thread, ok := h.loadOwnedThread(c)
	if !ok {
		return
	}
	var req struct {
		Instructions string `json:"instructions"`
	}
	_ = c.ShouldBindJSON(&req)

	var dbMsgs []OpsAgentMessage
	if err := h.db.WithContext(c.Request.Context()).
		Where("thread_id = ?", thread.ID).
		Order("id asc").
		Find(&dbMsgs).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	history := make([]agent.Message, 0, len(dbMsgs))
	for _, m := range dbMsgs {
		am := agent.Message{
			Role:       m.Role,
			Content:    m.Content,
			Reasoning:  m.Reasoning,
			ToolCallID: m.ToolCallID,
		}
		if m.ToolCallsJSON != "" {
			var tcs []agent.ToolCall
			if json.Unmarshal([]byte(m.ToolCallsJSON), &tcs) == nil {
				am.ToolCalls = tcs
			}
		}
		history = append(history, am)
	}
	sess := agent.New(agent.Config{
		API:             cfg.API,
		BaseURL:         cfg.BaseURL,
		APIKey:          cfg.APIKey,
		Model:           cfg.Model,
		MaxOutputTokens: cfg.MaxOutputTokens,
	})
	sess.SetHistory(history)
	usage, err := sess.Compact(c.Request.Context(), req.Instructions)
	if err != nil {
		response.Fail(c, response.CodeBadRequest, "压缩上下文失败: "+err.Error())
		return
	}
	compacted := sess.History()
	now := time.Now()
	if err := h.db.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("thread_id = ?", thread.ID).Delete(&OpsAgentMessage{}).Error; err != nil {
			return err
		}
		rows := make([]OpsAgentMessage, 0, len(compacted))
		for _, m := range compacted {
			var tcsJSON string
			if len(m.ToolCalls) > 0 {
				if b, err := json.Marshal(m.ToolCalls); err == nil {
					tcsJSON = string(b)
				}
			}
			rows = append(rows, OpsAgentMessage{
				ThreadID:      thread.ID,
				Role:          m.Role,
				Content:       m.Content,
				Reasoning:     m.Reasoning,
				ToolCallsJSON: tcsJSON,
				ToolCallID:    m.ToolCallID,
				CreatedAt:     now,
			})
		}
		if len(rows) > 0 {
			if err := tx.Create(&rows).Error; err != nil {
				return err
			}
		}
		thread.InputTokens = usage.InputTokens
		thread.OutputTokens = usage.OutputTokens
		thread.UpdatedAt = now
		return tx.Save(thread).Error
	}); err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, gin.H{
		"thread":       thread,
		"beforeCount":  len(dbMsgs),
		"afterCount":   len(compacted),
		"usage":        usage,
	})
}
