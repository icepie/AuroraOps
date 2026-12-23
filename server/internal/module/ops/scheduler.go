package ops

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"strconv"
	"strings"
	"sync"
	"time"

	"auroraops/internal/middleware"
	"auroraops/internal/pkg/agentproto"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

// OpsScheduledTask persists recurring or one-shot scheduled power/command jobs.
type OpsScheduledTask struct {
	ID            uint64     `gorm:"column:id;primaryKey;autoIncrement" json:"id"`
	Name          string     `gorm:"column:name;size:128;not null" json:"name"`
	Action        string     `gorm:"column:action;size:32;not null" json:"action"` // wol | shutdown | reboot | exec
	ScheduleType  string     `gorm:"column:schedule_type;size:24;not null;default:daily" json:"scheduleType"` // daily | weekly | once
	RunTime       string     `gorm:"column:run_time;size:16;not null;default:08:00" json:"runTime"`            // HH:MM
	Weekdays      string     `gorm:"column:weekdays;size:32;not null;default:1,2,3,4,5" json:"weekdays"`      // 0=Sun..6=Sat
	RunAt         *time.Time `gorm:"column:run_at" json:"runAt,omitempty"`                                    // for once
	DeviceIDsJSON string     `gorm:"column:device_ids_json;type:text" json:"-"`
	DeviceIDs     []uint64   `gorm:"-" json:"deviceIds"`
	Command       string     `gorm:"column:command;type:text" json:"command"`
	Enabled       bool       `gorm:"column:enabled;not null;default:true" json:"enabled"`
	NextRunAt     *time.Time `gorm:"column:next_run_at;index" json:"nextRunAt,omitempty"`
	LastRunAt     *time.Time `gorm:"column:last_run_at" json:"lastRunAt,omitempty"`
	LastSummary   string     `gorm:"column:last_summary;size:255" json:"lastSummary"`
	CreatedBy     string     `gorm:"column:created_by;size:64" json:"createdBy"`
	CreatedAt     time.Time  `gorm:"column:created_at;autoCreateTime" json:"createdAt"`
	UpdatedAt     time.Time  `gorm:"column:updated_at;autoUpdateTime" json:"updatedAt"`
}

func (OpsScheduledTask) TableName() string { return "hg_ops_scheduled_task" }

func (t *OpsScheduledTask) hydrate() {
	if t.DeviceIDsJSON != "" {
		_ = json.Unmarshal([]byte(t.DeviceIDsJSON), &t.DeviceIDs)
	}
	if t.DeviceIDs == nil {
		t.DeviceIDs = []uint64{}
	}
}

// OpsScheduledRun stores per-run execution summaries for a scheduled task.
type OpsScheduledRun struct {
	ID          uint64    `gorm:"column:id;primaryKey;autoIncrement" json:"id"`
	TaskID      uint64    `gorm:"column:task_id;index;not null" json:"taskId"`
	TaskName    string    `gorm:"column:task_name;size:128" json:"taskName"`
	Action      string    `gorm:"column:action;size:32" json:"action"`
	Trigger     string    `gorm:"column:trigger;size:24" json:"trigger"` // schedule | manual
	Total       int       `gorm:"column:total" json:"total"`
	Succeeded   int       `gorm:"column:succeeded" json:"succeeded"`
	Failed      int       `gorm:"column:failed" json:"failed"`
	DetailsJSON string    `gorm:"column:details_json;type:text" json:"detailsJson"`
	CreatedAt   time.Time `gorm:"column:created_at;autoCreateTime" json:"createdAt"`
}

func (OpsScheduledRun) TableName() string { return "hg_ops_scheduled_run" }

func (h *Handler) MigrateScheduler() error {
	if h == nil || h.db == nil {
		return nil
	}
	return h.db.AutoMigrate(&OpsScheduledTask{}, &OpsScheduledRun{})
}

func computeNextRun(t OpsScheduledTask, now time.Time) *time.Time {
	if !t.Enabled {
		return nil
	}
	loc := now.Location()
	switch t.ScheduleType {
	case "once":
		if t.RunAt == nil || !t.RunAt.After(now) {
			return nil
		}
		v := t.RunAt.In(loc)
		return &v
	case "daily", "weekly":
		parts := strings.Split(strings.TrimSpace(t.RunTime), ":")
		hour, min := 8, 0
		if len(parts) >= 2 {
			if h, err := strconv.Atoi(parts[0]); err == nil && h >= 0 && h <= 23 {
				hour = h
			}
			if m, err := strconv.Atoi(parts[1]); err == nil && m >= 0 && m <= 59 {
				min = m
			}
		}
		allowed := map[time.Weekday]bool{}
		if t.ScheduleType == "daily" {
			for d := time.Sunday; d <= time.Saturday; d++ {
				allowed[d] = true
			}
		} else {
			for _, tok := range strings.Split(t.Weekdays, ",") {
				if n, err := strconv.Atoi(strings.TrimSpace(tok)); err == nil && n >= 0 && n <= 6 {
					allowed[time.Weekday(n)] = true
				}
			}
			if len(allowed) == 0 {
				allowed[time.Monday] = true
			}
		}
		for dayOffset := 0; dayOffset <= 8; dayOffset++ {
			day := now.AddDate(0, 0, dayOffset)
			cand := time.Date(day.Year(), day.Month(), day.Day(), hour, min, 0, 0, loc)
			if !cand.After(now) {
				continue
			}
			if allowed[cand.Weekday()] {
				return &cand
			}
		}
	}
	return nil
}

// StartScheduler runs a lightweight 30-second background loop for scheduled power/command tasks.
func (h *Handler) StartScheduler(ctx context.Context) {
	if h == nil || h.db == nil {
		return
	}
	_ = h.MigrateScheduler()
	go func() {
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case now := <-ticker.C:
				h.tickScheduledTasks(ctx, now)
			}
		}
	}()
}

func (h *Handler) tickScheduledTasks(ctx context.Context, now time.Time) {
	var due []OpsScheduledTask
	if err := h.db.WithContext(ctx).
		Where("enabled = ? AND next_run_at IS NOT NULL AND next_run_at <= ?", true, now).
		Find(&due).Error; err != nil || len(due) == 0 {
		return
	}
	for _, task := range due {
		task.hydrate()
		// Advance next_run_at BEFORE launching async execution to prevent duplicate firing if execution > 30s.
		next := computeNextRun(task, now.Add(time.Second))
		claimUpdates := map[string]any{"next_run_at": next}
		if task.ScheduleType == "once" {
			claimUpdates["enabled"] = false
			claimUpdates["next_run_at"] = nil
		}
		res := h.db.WithContext(ctx).Model(&OpsScheduledTask{}).
			Where("id = ? AND enabled = ? AND next_run_at IS NOT NULL AND next_run_at <= ?", task.ID, true, now).
			Updates(claimUpdates)
		if res.Error != nil || res.RowsAffected == 0 {
			continue
		}
		go h.executeScheduledTask(ctx, task, "schedule")
	}
}

type scheduledItemResult struct {
	DeviceID   uint64 `json:"deviceId"`
	DeviceName string `json:"deviceName"`
	OK         bool   `json:"ok"`
	Message    string `json:"message"`
}

func (h *Handler) executeScheduledTask(ctx context.Context, task OpsScheduledTask, trigger string) OpsScheduledRun {
	task.hydrate()
	var devices []OpsDevice
	if len(task.DeviceIDs) > 0 {
		_ = h.db.WithContext(ctx).Where("id IN ?", task.DeviceIDs).Find(&devices).Error
	}
	byID := make(map[uint64]OpsDevice, len(devices))
	for _, d := range devices {
		byID[d.ID] = d
	}

	results := make([]scheduledItemResult, len(task.DeviceIDs))
	var wg sync.WaitGroup
	sem := make(chan struct{}, 16)
	for i, id := range task.DeviceIDs {
		wg.Add(1)
		go func(idx int, devID uint64) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			dev, ok := byID[devID]
			if !ok {
				results[idx] = scheduledItemResult{DeviceID: devID, OK: false, Message: "设备不存在"}
				return
			}
			results[idx] = h.runScheduledActionForDevice(ctx, task, dev)
		}(i, id)
	}
	wg.Wait()

	var succ, fail int
	for _, r := range results {
		if r.OK {
			succ++
		} else {
			fail++
		}
	}
	detailsRaw, _ := json.Marshal(results)
	now := time.Now()
	summary := fmt.Sprintf("成功 %d / %d，失败 %d", succ, len(results), fail)
	run := OpsScheduledRun{
		TaskID:      task.ID,
		TaskName:    task.Name,
		Action:      task.Action,
		Trigger:     trigger,
		Total:       len(results),
		Succeeded:   succ,
		Failed:      fail,
		DetailsJSON: string(detailsRaw),
	}
	_ = h.db.WithContext(ctx).Create(&run).Error

	next := computeNextRun(task, now.Add(time.Second))
	updates := map[string]any{
		"last_run_at":  &now,
		"last_summary": summary,
		"next_run_at":  next,
	}
	if task.ScheduleType == "once" && trigger == "schedule" {
		updates["enabled"] = false
		updates["next_run_at"] = nil
	}
	_ = h.db.WithContext(ctx).Model(&OpsScheduledTask{}).Where("id = ?", task.ID).Updates(updates).Error
	slog.Info("scheduled task executed", "taskId", task.ID, "name", task.Name, "action", task.Action, "summary", summary)
	return run
}

func (h *Handler) runScheduledActionForDevice(ctx context.Context, task OpsScheduledTask, dev OpsDevice) scheduledItemResult {
	switch task.Action {
	case "wol":
		mac := strings.TrimSpace(dev.MacAddress)
		if mac == "" {
			return scheduledItemResult{DeviceID: dev.ID, DeviceName: dev.Name, OK: false, Message: "设备未配置 MAC 地址"}
		}
		if _, err := SendWakeOnLAN(mac, dev.IP); err != nil {
			return scheduledItemResult{DeviceID: dev.ID, DeviceName: dev.Name, OK: false, Message: err.Error()}
		}
		return scheduledItemResult{DeviceID: dev.ID, DeviceName: dev.Name, OK: true, Message: "已发送 WOL 魔术包 (" + mac + ")"}
	case "shutdown", "reboot":
		if h.tunnel == nil || !h.tunnel.HasAgentChannel(dev.ID) {
			return scheduledItemResult{DeviceID: dev.ID, DeviceName: dev.Name, OK: false, Message: "设备离线"}
		}
		rpcCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
		resp, err := h.tunnel.SendRPC(rpcCtx, dev.ID, agentproto.Frame{
			Type:   agentproto.FramePowerCommand,
			Action: task.Action,
		})
		cancel()
		if err != nil {
			return scheduledItemResult{DeviceID: dev.ID, DeviceName: dev.Name, OK: false, Message: err.Error()}
		}
		if resp.Error != "" {
			return scheduledItemResult{DeviceID: dev.ID, DeviceName: dev.Name, OK: false, Message: resp.Error}
		}
		return scheduledItemResult{DeviceID: dev.ID, DeviceName: dev.Name, OK: true, Message: "已通过原生电源通道下发指令"}
	case "exec":
		if h.tunnel == nil || !h.tunnel.HasAgentChannel(dev.ID) {
			return scheduledItemResult{DeviceID: dev.ID, DeviceName: dev.Name, OK: false, Message: "设备离线"}
		}
		payloadRaw, _ := json.Marshal(map[string]any{"command": task.Command, "timeoutSec": 60})
		rpcCtx, cancel := context.WithTimeout(ctx, 65*time.Second)
		resp, err := h.tunnel.SendRPC(rpcCtx, dev.ID, agentproto.Frame{Type: agentproto.FrameExecCommand, Payload: payloadRaw})
		cancel()
		if err != nil {
			return scheduledItemResult{DeviceID: dev.ID, DeviceName: dev.Name, OK: false, Message: err.Error()}
		}
		var out struct {
			ExitCode int    `json:"exitCode"`
			Error    string `json:"error"`
		}
		_ = json.Unmarshal(resp.Payload, &out)
		if resp.Error != "" || out.Error != "" || out.ExitCode != 0 {
			msg := strings.TrimSpace(out.Error)
			if msg == "" {
				msg = strings.TrimSpace(resp.Error)
			}
			if msg == "" {
				msg = fmt.Sprintf("退出码 %d", out.ExitCode)
			}
			return scheduledItemResult{DeviceID: dev.ID, DeviceName: dev.Name, OK: false, Message: msg}
		}
		return scheduledItemResult{DeviceID: dev.ID, DeviceName: dev.Name, OK: true, Message: "执行成功"}
	default:
		return scheduledItemResult{DeviceID: dev.ID, DeviceName: dev.Name, OK: false, Message: "不支持的任务类型"}
	}
}

// ScheduleList lists all scheduled tasks.
func (h *Handler) ScheduleList(c *gin.Context) {
	var list []OpsScheduledTask
	if err := h.db.WithContext(c.Request.Context()).Order("id DESC").Find(&list).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	for i := range list {
		list[i].hydrate()
	}
	response.OK(c, gin.H{"list": list})
}

// ScheduleSave creates or updates a scheduled task.
func (h *Handler) ScheduleSave(c *gin.Context) {
	var req struct {
		ID           uint64   `json:"id"`
		Name         string   `json:"name"`
		Action       string   `json:"action"`
		ScheduleType string   `json:"scheduleType"`
		RunTime      string   `json:"runTime"`
		Weekdays     string   `json:"weekdays"`
		RunAt        string   `json:"runAt"`
		DeviceIDs    []uint64 `json:"deviceIds"`
		Command      string   `json:"command"`
		Enabled      *bool    `json:"enabled"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "参数格式错误")
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		response.Fail(c, response.CodeBadRequest, "请填写任务名称")
		return
	}
	switch req.Action {
	case "wol", "shutdown", "reboot", "exec":
	default:
		response.Fail(c, response.CodeBadRequest, "任务类型须为 wol / shutdown / reboot / exec")
		return
	}
	if req.Action == "exec" && strings.TrimSpace(req.Command) == "" {
		response.Fail(c, response.CodeBadRequest, "定时命令任务必须填写命令内容")
		return
	}
	if len(req.DeviceIDs) == 0 {
		response.Fail(c, response.CodeBadRequest, "请至少选择一台目标设备")
		return
	}
	schedType := strings.TrimSpace(req.ScheduleType)
	if schedType == "" {
		schedType = "daily"
	}
	var runAt *time.Time
	if schedType == "once" && strings.TrimSpace(req.RunAt) != "" {
		if parsed, err := time.ParseInLocation("2006-01-02T15:04", strings.TrimSpace(req.RunAt), time.Local); err == nil {
			runAt = &parsed
		} else if parsed, err := time.Parse(time.RFC3339, strings.TrimSpace(req.RunAt)); err == nil {
			runAt = &parsed
		}
	}
	enabled := true
	if req.Enabled != nil {
		enabled = *req.Enabled
	}
	idsJSON, _ := json.Marshal(req.DeviceIDs)
	createdBy := ""
	if claims, ok := middleware.CurrentClaims(c); ok && claims != nil {
		createdBy = claims.Username
	}
	task := OpsScheduledTask{
		ID:            req.ID,
		Name:          name,
		Action:        req.Action,
		ScheduleType:  schedType,
		RunTime:       strings.TrimSpace(req.RunTime),
		Weekdays:      strings.TrimSpace(req.Weekdays),
		RunAt:         runAt,
		DeviceIDsJSON: string(idsJSON),
		DeviceIDs:     req.DeviceIDs,
		Command:       strings.TrimSpace(req.Command),
		Enabled:       enabled,
		CreatedBy:     createdBy,
	}
	if task.RunTime == "" {
		task.RunTime = "08:00"
	}
	if task.Weekdays == "" {
		task.Weekdays = "1,2,3,4,5"
	}
	task.NextRunAt = computeNextRun(task, time.Now())

	if req.ID > 0 {
		updates := map[string]any{
			"name":            task.Name,
			"action":          task.Action,
			"schedule_type":   task.ScheduleType,
			"run_time":        task.RunTime,
			"weekdays":        task.Weekdays,
			"run_at":          task.RunAt,
			"device_ids_json": task.DeviceIDsJSON,
			"command":         task.Command,
			"enabled":         task.Enabled,
			"next_run_at":     task.NextRunAt,
		}
		if err := h.db.WithContext(c.Request.Context()).Model(&OpsScheduledTask{}).Where("id = ?", req.ID).Updates(updates).Error; err != nil {
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
		_ = h.db.WithContext(c.Request.Context()).First(&task, req.ID).Error
	} else {
		if err := h.db.WithContext(c.Request.Context()).Create(&task).Error; err != nil {
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
	}
	task.hydrate()
	response.OK(c, task)
}

// ScheduleToggle enables or disables a scheduled task.
func (h *Handler) ScheduleToggle(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 64)
	if err != nil || id == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的任务 ID")
		return
	}
	var task OpsScheduledTask
	if err := h.db.WithContext(c.Request.Context()).First(&task, id).Error; err != nil {
		response.Fail(c, response.CodeNotFound, "未找到该定时任务")
		return
	}
	task.Enabled = !task.Enabled
	task.NextRunAt = computeNextRun(task, time.Now())
	if err := h.db.WithContext(c.Request.Context()).Model(&OpsScheduledTask{}).Where("id = ?", id).Updates(map[string]any{
		"enabled":     task.Enabled,
		"next_run_at": task.NextRunAt,
	}).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	task.hydrate()
	response.OK(c, task)
}

// ScheduleRunNow triggers a scheduled task immediately.
func (h *Handler) ScheduleRunNow(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 64)
	if err != nil || id == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的任务 ID")
		return
	}
	var task OpsScheduledTask
	if err := h.db.WithContext(c.Request.Context()).First(&task, id).Error; err != nil {
		response.Fail(c, response.CodeNotFound, "未找到该定时任务")
		return
	}
	run := h.executeScheduledTask(c.Request.Context(), task, "manual")
	response.OK(c, run)
}

// ScheduleDelete deletes a scheduled task and its run logs.
func (h *Handler) ScheduleDelete(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 64)
	if err != nil || id == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的任务 ID")
		return
	}
	_ = h.db.WithContext(c.Request.Context()).Delete(&OpsScheduledRun{}, "task_id = ?", id).Error
	_ = h.db.WithContext(c.Request.Context()).Delete(&OpsScheduledTask{}, "id = ?", id).Error
	response.OK(c, gin.H{"id": id})
}

// ScheduleRuns returns recent execution logs for a scheduled task.
func (h *Handler) ScheduleRuns(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 64)
	if err != nil || id == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的任务 ID")
		return
	}
	var runs []OpsScheduledRun
	if err := h.db.WithContext(c.Request.Context()).Where("task_id = ?", id).Order("id DESC").Limit(20).Find(&runs).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, gin.H{"list": runs})
}
