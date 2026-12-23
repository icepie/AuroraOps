package ops

import (
	"context"
	"encoding/json"
	"fmt"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"auroraops/internal/middleware"
	"auroraops/internal/module/system"
	"auroraops/internal/module/tunnel"
	"auroraops/internal/pkg/agentproto"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

type Handler struct {
	db                      *gorm.DB
	tunnel                  *tunnel.Manager
	superRoleKey            string
	locationMu              sync.Mutex
	wallpaperDir            string
	wallpaperSecret         []byte
	fileSource              FileSourceFunc
	wallpaperEnforceRunning atomic.Bool
	tamperMu                sync.Mutex
	uninstallTokens         map[string]uninstallPrepareEntry
}

func NewHandler(db *gorm.DB, tm *tunnel.Manager) *Handler {
	return &Handler{db: db, tunnel: tm, superRoleKey: "super"}
}

func (h *Handler) WithSuperRoleKey(key string) *Handler {
	if strings.TrimSpace(key) != "" {
		h.superRoleKey = strings.TrimSpace(key)
	}
	return h
}

// RecordAgentHeartbeat updates heartbeat_at (and optional host profile fields) when an enrolled agent reports in.
func (h *Handler) RecordAgentHeartbeat(ctx context.Context, deviceID uint64, prof *agentproto.HostProfile) {
	if h == nil || h.db == nil || deviceID == 0 {
		return
	}
	now := time.Now()
	updates := map[string]interface{}{
		"heartbeat_at":        now,
		"monitor_reported_at": now,
	}
	if prof != nil {
		if strings.TrimSpace(prof.Hostname) != "" {
			updates["hostname"] = strings.TrimSpace(prof.Hostname)
		}
		if strings.TrimSpace(prof.OSName) != "" {
			updates["os_name"] = strings.TrimSpace(prof.OSName)
		}
		if strings.TrimSpace(prof.Arch) != "" {
			updates["architecture"] = strings.TrimSpace(prof.Arch)
		}
		if strings.TrimSpace(prof.Kernel) != "" {
			updates["kernel_version"] = strings.TrimSpace(prof.Kernel)
		}
		if len(prof.LocalIPs) > 0 && strings.TrimSpace(prof.LocalIPs[0]) != "" {
			updates["ip"] = strings.TrimSpace(prof.LocalIPs[0])
		}
		if strings.TrimSpace(prof.ClientVersion) != "" {
			updates["client_version"] = strings.TrimSpace(prof.ClientVersion)
		}
	}
	_ = h.db.WithContext(ctx).Model(&OpsDevice{}).Where("id = ?", deviceID).Updates(updates).Error
}

func parsePage(c *gin.Context) (int, int) {
	page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
	pageSize, _ := strconv.Atoi(c.DefaultQuery("pageSize", "10"))
	if page <= 0 {
		page = 1
	}
	if pageSize <= 0 || pageSize > 200 {
		pageSize = 10
	}
	return page, pageSize
}

type optionItem struct {
	Label string      `json:"label"`
	Value interface{} `json:"value"`
}

// ---------- OpsDevice ----------

type deviceListItem struct {
	OpsDevice
	Online       bool   `json:"online"`
	GroupName    string `json:"groupName"`
	LocationName string `json:"locationName"`
	LocationPath string `json:"locationPath"`
}

type deviceDetail struct {
	OpsDevice
	GroupName    string `json:"groupName"`
	LocationName string `json:"locationName"`
	LocationPath string `json:"locationPath"`
}

func (h *Handler) DeviceList(c *gin.Context) {
	page, pageSize := parsePage(c)
	ctx := c.Request.Context()
	q := h.db.WithContext(ctx).Model(&OpsDevice{})
	if ids, ok := h.departmentFilter(c); !ok {
		return
	} else if ids != nil {
		q = q.Where("department_id IN ?", ids)
	}
	if name := strings.TrimSpace(c.Query("name")); name != "" {
		q = q.Where("name LIKE ? OR hostname LIKE ? OR ip LIKE ?", "%"+name+"%", "%"+name+"%", "%"+name+"%")
	}
	if gid := strings.TrimSpace(c.Query("groupId")); gid != "" && gid != "0" {
		q = q.Where("group_id = ?", gid)
	}
	if lid := strings.TrimSpace(c.Query("locationId")); lid != "" && lid != "0" {
		locID, err := strconv.ParseUint(lid, 10, 64)
		if err != nil || locID == 0 {
			response.Fail(c, response.CodeBadRequest, "无效的位置ID")
			return
		}
		ids, err := h.locationSubtreeIDs(ctx, locID)
		if err != nil {
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
		q = q.Where("location_id IN ?", ids)
	}
	if status := strings.TrimSpace(c.Query("status")); status != "" {
		q = q.Where("status = ?", status)
	}

	var total int64
	if err := q.Count(&total).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	var devices []OpsDevice
	if err := q.Order("sort ASC, id DESC").Offset((page - 1) * pageSize).Limit(pageSize).Find(&devices).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}

	groupNames := h.loadGroupNames(c)
	locMeta := h.loadLocationMeta(ctx)
	items := make([]deviceListItem, 0, len(devices))
	for _, d := range devices {
		online := h.onlineStatus(d.ID, d.HeartbeatAt)
		lm := locMeta[d.LocationID]
		items = append(items, deviceListItem{
			OpsDevice:    d,
			Online:       online,
			GroupName:    groupNames[d.GroupID],
			LocationName: lm.Name,
			LocationPath: lm.Path,
		})
	}
	response.OK(c, response.NewPageData(items, page, pageSize, total))
}

func (h *Handler) DeviceView(c *gin.Context) {
	id, err := strconv.ParseUint(c.Query("id"), 10, 64)
	if err != nil || id == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的设备ID")
		return
	}
	ctx := c.Request.Context()
	d, ok := h.loadScopedDevice(c, id)
	if !ok {
		return
	}
	groupNames := h.loadGroupNames(c)
	locMeta := h.loadLocationMeta(ctx)
	lm := locMeta[d.LocationID]
	response.OK(c, deviceDetail{
		OpsDevice:    *d,
		GroupName:    groupNames[d.GroupID],
		LocationName: lm.Name,
		LocationPath: lm.Path,
	})
}

func (h *Handler) DeviceEdit(c *gin.Context, authorizeDepartment func(*gin.Context, int64) (bool, error)) {
	var req struct {
		OpsDevice
		DepartmentID   *int64 `json:"departmentId"`
		DepartmentOnly bool   `json:"departmentOnly"`
		NameOnly       bool   `json:"nameOnly"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if req.NameOnly {
		if req.ID == 0 {
			response.Fail(c, response.CodeBadRequest, "必须指定设备")
			return
		}
		trimmedName := strings.TrimSpace(req.Name)
		if trimmedName == "" {
			response.Fail(c, response.CodeBadRequest, "设备名称不能为空")
			return
		}
		if utf8.RuneCountInString(trimmedName) > 128 {
			response.Fail(c, response.CodeBadRequest, "设备名称不能超过 128 个字符")
			return
		}
		ctx := c.Request.Context()
		if _, ok := h.loadScopedDevice(c, req.ID); !ok {
			return
		}
		if err := h.db.WithContext(ctx).Model(&OpsDevice{}).Where("id = ?", req.ID).Update("name", trimmedName).Error; err != nil {
			response.Fail(c, response.CodeInternal, "保存设备名称失败")
			return
		}
		if h.db.WithContext(ctx).Migrator().HasTable("aurora_device_enrollment") {
			_ = h.db.WithContext(ctx).
				Table("aurora_device_enrollment").
				Where("device_id = ?", req.ID).
				Updates(map[string]interface{}{
					"profile_version": gorm.Expr("profile_version + 1"),
					"updated_at":      time.Now(),
				}).Error
		}
		response.OK(c, gin.H{"id": req.ID, "name": trimmedName})
		return
	}
	if !req.DepartmentOnly && strings.TrimSpace(req.Name) == "" {
		response.Fail(c, response.CodeBadRequest, "设备名称不能为空")
		return
	}
	if req.Status == 0 {
		req.Status = StatusEnabled
	}
	ctx := c.Request.Context()
	if !req.DepartmentOnly && req.LocationID > 0 {
		h.locationMu.Lock()
		defer h.locationMu.Unlock()
		ok, err := h.locationExists(ctx, req.LocationID)
		if err != nil {
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
		if !ok {
			response.Fail(c, response.CodeBadRequest, "所选位置不存在")
			return
		}
	}
	if req.DepartmentOnly && (req.ID == 0 || req.DepartmentID == nil) {
		response.Fail(c, response.CodeBadRequest, "必须指定设备与部门")
		return
	}
	if req.DepartmentID != nil {
		system.DeviceDepartmentMu.Lock()
		defer system.DeviceDepartmentMu.Unlock()
		if *req.DepartmentID != 0 {
			ids, err := system.DeviceDepartmentIDs(ctx, h.db, *req.DepartmentID)
			if err != nil {
				response.Fail(c, response.CodeInternal, err.Error())
				return
			}
			if len(ids) == 0 {
				response.Fail(c, response.CodeBadRequest, "所选部门不存在或已停用")
				return
			}
		}
		allowed, err := authorizeDepartment(c, *req.DepartmentID)
		if err != nil {
			response.Fail(c, response.CodeInternal, "无法验证部门权限")
			return
		}
		if !allowed {
			response.Fail(c, response.CodeForbidden, "无权分配到所选部门")
			return
		}
		req.OpsDevice.DepartmentID = *req.DepartmentID
	}
	if req.DepartmentOnly {
		result := h.db.WithContext(ctx).Model(&OpsDevice{}).Where("id = ?", req.ID).Update("department_id", *req.DepartmentID)
		if result.Error != nil {
			response.Fail(c, response.CodeInternal, "保存设备部门失败")
			return
		}
		if result.RowsAffected == 0 {
			var count int64
			if err := h.db.WithContext(ctx).Model(&OpsDevice{}).Where("id = ?", req.ID).Count(&count).Error; err != nil {
				response.Fail(c, response.CodeInternal, "读取设备失败")
				return
			}
			if count == 0 {
				response.Fail(c, response.CodeNotFound, "设备不存在")
				return
			}
		}
		response.OK(c, gin.H{"id": req.ID})
		return
	}
	if req.ID == 0 {
		if err := h.db.WithContext(ctx).Create(&req.OpsDevice).Error; err != nil {
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
	} else {
		if _, ok := h.loadScopedDevice(c, req.ID); !ok {
			return
		}
		updates := map[string]interface{}{
			"group_id":       req.GroupID,
			"location_id":    req.LocationID,
			"name":           req.Name,
			"hostname":       req.Hostname,
			"ip":             req.IP,
			"mac_address":    req.MacAddress,
			"device_type":    req.DeviceType,
			"os_name":        req.OsName,
			"architecture":   req.Architecture,
			"kernel_version": req.KernelVersion,
			"client_version": req.ClientVersion,
			"location":       req.Location,
			"sort":           req.Sort,
			"remark":         req.Remark,
			"status":         req.Status,
		}
		if req.DepartmentID != nil {
			updates["department_id"] = *req.DepartmentID
		}
		if err := h.db.WithContext(ctx).Model(&OpsDevice{}).Where("id = ?", req.ID).Updates(updates).Error; err != nil {
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
	}
	response.OK(c, gin.H{"id": req.ID})
}

type uintIDReq struct {
	ID uint64 `json:"id" binding:"required"`
}

type statusReq struct {
	ID     uint64 `json:"id" binding:"required"`
	Status int    `json:"status" binding:"required"`
}

func (h *Handler) DeviceDelete(c *gin.Context) {
	var req uintIDReq
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if _, ok := h.loadScopedDevice(c, req.ID); !ok {
		return
	}
	if err := h.db.WithContext(c.Request.Context()).Delete(&OpsDevice{}, req.ID).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, nil)
}

func (h *Handler) DeviceMaxSort(c *gin.Context) {
	var maxSort int
	h.db.WithContext(c.Request.Context()).Model(&OpsDevice{}).Select("COALESCE(MAX(sort), 0)").Scan(&maxSort)
	response.OK(c, gin.H{"sort": maxSort + 10})
}

func (h *Handler) DeviceStatus(c *gin.Context) {
	var req statusReq
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if _, ok := h.loadScopedDevice(c, req.ID); !ok {
		return
	}
	if err := h.db.WithContext(c.Request.Context()).Model(&OpsDevice{}).Where("id = ?", req.ID).Update("status", req.Status).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, nil)
}

func (h *Handler) DeviceOption(c *gin.Context) {
	q := h.db.WithContext(c.Request.Context()).Where("status = ?", StatusEnabled)
	if ids, ok := h.departmentFilter(c); !ok {
		return
	} else if ids != nil {
		q = q.Where("department_id IN ?", ids)
	}
	var devices []OpsDevice
	q.Select("id, name").Order("sort ASC, id ASC").Find(&devices)
	opts := make([]optionItem, 0, len(devices))
	for _, d := range devices {
		opts = append(opts, optionItem{Label: d.Name, Value: d.ID})
	}
	response.OK(c, opts)
}

func (h *Handler) DeviceWake(c *gin.Context) {
	var req uintIDReq
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	d, ok := h.loadScopedDevice(c, req.ID)
	if !ok {
		return
	}
	targets, err := SendWakeOnLAN(d.MacAddress, d.IP)
	if err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	response.OK(c, gin.H{"deviceId": d.ID, "macAddress": d.MacAddress, "targets": targets})
}

type batchPowerReq struct {
	Action string   `json:"action" binding:"required"`
	IDs    []uint64 `json:"ids" binding:"required"`
}

type batchPowerItemResult struct {
	DeviceID   uint64   `json:"deviceId"`
	DeviceName string   `json:"deviceName"`
	OK         bool     `json:"ok"`
	Code       string   `json:"code"`
	Message    string   `json:"message"`
	Targets    []string `json:"targets,omitempty"`
}

func batchWorkerLimit() int {
	return min(64, max(16, runtime.GOMAXPROCS(0)*4))
}

func (h *Handler) BatchPower(c *gin.Context) {
	var req batchPowerReq
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "请求参数不完整")
		return
	}
	action := strings.ToLower(strings.TrimSpace(req.Action))
	if action != "wol" && action != "reboot" && action != "shutdown" {
		response.Fail(c, response.CodeBadRequest, "不支持的批量电源操作类型")
		return
	}
	seen := make(map[uint64]struct{}, len(req.IDs))
	uniqueIDs := make([]uint64, 0, len(req.IDs))
	for _, id := range req.IDs {
		if id == 0 {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		uniqueIDs = append(uniqueIDs, id)
	}
	if len(uniqueIDs) == 0 {
		response.Fail(c, response.CodeBadRequest, "请至少选择一台有效设备")
		return
	}
	if len(uniqueIDs) > 100 {
		response.Fail(c, response.CodeBadRequest, "单次批量操作最多支持 100 台设备")
		return
	}

	ctx := c.Request.Context()
	q := h.db.WithContext(ctx).Model(&OpsDevice{}).Where("id IN ?", uniqueIDs)
	if deptIDs, ok := h.departmentFilter(c); !ok {
		return
	} else if deptIDs != nil {
		q = q.Where("department_id IN ?", deptIDs)
	}

	var devices []OpsDevice
	if err := q.Find(&devices).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	byID := make(map[uint64]OpsDevice, len(devices))
	for _, d := range devices {
		byID[d.ID] = d
	}

	results := make([]batchPowerItemResult, len(uniqueIDs))
	sem := make(chan struct{}, batchWorkerLimit())
	var wg sync.WaitGroup

	for idx, id := range uniqueIDs {
		d, exists := byID[id]
		if !exists {
			results[idx] = batchPowerItemResult{
				DeviceID: id,
				OK:       false,
				Code:     "not_found",
				Message:  "设备不存在或不在当前账号权限范围内",
			}
			continue
		}
		wg.Add(1)
		go func(pos int, dev OpsDevice) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()

			switch action {
			case "wol":
				targets, err := SendWakeOnLAN(dev.MacAddress, dev.IP)
				if err != nil {
					results[pos] = batchPowerItemResult{
						DeviceID:   dev.ID,
						DeviceName: dev.Name,
						OK:         false,
						Code:       "wol_failed",
						Message:    err.Error(),
					}
					return
				}
				results[pos] = batchPowerItemResult{
					DeviceID:   dev.ID,
					DeviceName: dev.Name,
					OK:         true,
					Code:       "sent",
					Message:    "已发送网络唤醒魔术包",
					Targets:    targets,
				}
			case "reboot", "shutdown":
				if h.tunnel == nil || !h.tunnel.HasAgentChannel(dev.ID) {
					results[pos] = batchPowerItemResult{
						DeviceID:   dev.ID,
						DeviceName: dev.Name,
						OK:         false,
						Code:       "offline",
						Message:    "设备当前未建立在线控制通道，无法下发电源指令",
					}
					return
				}
				rpcCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
				resp, err := h.tunnel.SendRPC(rpcCtx, dev.ID, agentproto.Frame{
					Type:   agentproto.FramePowerCommand,
					Action: action,
				})
				cancel()
				if err != nil {
					results[pos] = batchPowerItemResult{
						DeviceID:   dev.ID,
						DeviceName: dev.Name,
						OK:         false,
						Code:       "rpc_failed",
						Message:    err.Error(),
					}
					return
				}
				if resp.Error != "" {
					results[pos] = batchPowerItemResult{
						DeviceID:   dev.ID,
						DeviceName: dev.Name,
						OK:         false,
						Code:       "rejected",
						Message:    resp.Error,
					}
					return
				}
				msg := "已下发重启指令"
				if action == "shutdown" {
					msg = "已下发关机指令"
				}
				results[pos] = batchPowerItemResult{
					DeviceID:   dev.ID,
					DeviceName: dev.Name,
					OK:         true,
					Code:       "accepted",
					Message:    msg,
				}
			}
		}(idx, d)
	}
	wg.Wait()

	succeeded := 0
	for _, r := range results {
		if r.OK {
			succeeded++
		}
	}

	response.OK(c, gin.H{
		"action":    action,
		"total":     len(results),
		"succeeded": succeeded,
		"failed":    len(results) - succeeded,
		"results":   results,
	})
}

type batchExecReq struct {
	IDs        []uint64 `json:"ids"`
	Command    string   `json:"command"`
	TimeoutSec int      `json:"timeoutSec"`
}

type batchExecItemResult struct {
	DeviceID   uint64 `json:"deviceId"`
	DeviceName string `json:"deviceName"`
	OK         bool   `json:"ok"`
	Code       string `json:"code"`
	Message    string `json:"message"`
	ExitCode   int    `json:"exitCode"`
	Stdout     string `json:"stdout,omitempty"`
	Stderr     string `json:"stderr,omitempty"`
	DurationMs int64  `json:"durationMs"`
	Truncated  bool   `json:"truncated,omitempty"`
}

// BatchExec dispatches a non-interactive shell command concurrently to up to 100 enrolled devices.
func (h *Handler) BatchExec(c *gin.Context) {
	var req batchExecReq
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "请求参数格式无效")
		return
	}
	command := strings.TrimSpace(req.Command)
	if command == "" {
		response.Fail(c, response.CodeBadRequest, "请输入要执行的命令")
		return
	}
	timeoutSec := req.TimeoutSec
	if timeoutSec <= 0 {
		timeoutSec = 30
	}
	if timeoutSec > 120 {
		timeoutSec = 120
	}

	seen := make(map[uint64]struct{}, len(req.IDs))
	uniqueIDs := make([]uint64, 0, len(req.IDs))
	for _, id := range req.IDs {
		if id == 0 {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		uniqueIDs = append(uniqueIDs, id)
	}
	if len(uniqueIDs) == 0 {
		response.Fail(c, response.CodeBadRequest, "请至少选择一台有效设备")
		return
	}
	if len(uniqueIDs) > 100 {
		response.Fail(c, response.CodeBadRequest, "单次批量命令最多支持 100 台设备")
		return
	}

	ctx := c.Request.Context()
	q := h.db.WithContext(ctx).Model(&OpsDevice{}).Where("id IN ?", uniqueIDs)
	if deptIDs, ok := h.departmentFilter(c); !ok {
		return
	} else if deptIDs != nil {
		q = q.Where("department_id IN ?", deptIDs)
	}

	var devices []OpsDevice
	if err := q.Find(&devices).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	byID := make(map[uint64]OpsDevice, len(devices))
	for _, d := range devices {
		byID[d.ID] = d
	}

	payloadRaw, _ := json.Marshal(map[string]any{
		"command":    command,
		"timeoutSec": timeoutSec,
	})

	results := make([]batchExecItemResult, len(uniqueIDs))
	sem := make(chan struct{}, batchWorkerLimit())
	var wg sync.WaitGroup

	for idx, id := range uniqueIDs {
		d, exists := byID[id]
		if !exists {
			results[idx] = batchExecItemResult{
				DeviceID: id,
				OK:       false,
				Code:     "not_found",
				Message:  "设备不存在或不在当前账号权限范围内",
				ExitCode: -1,
			}
			continue
		}
		wg.Add(1)
		go func(pos int, dev OpsDevice) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()

			if h.tunnel == nil || !h.tunnel.HasAgentChannel(dev.ID) {
				results[pos] = batchExecItemResult{
					DeviceID:   dev.ID,
					DeviceName: dev.Name,
					OK:         false,
					Code:       "offline",
					Message:    "设备当前未建立在线控制通道",
					ExitCode:   -1,
				}
				return
			}
			rpcCtx, cancel := context.WithTimeout(ctx, time.Duration(timeoutSec+5)*time.Second)
			resp, err := h.tunnel.SendRPC(rpcCtx, dev.ID, agentproto.Frame{
				Type:    agentproto.FrameExecCommand,
				Payload: payloadRaw,
			})
			cancel()
			if err != nil {
				results[pos] = batchExecItemResult{
					DeviceID:   dev.ID,
					DeviceName: dev.Name,
					OK:         false,
					Code:       "rpc_failed",
					Message:    err.Error(),
					ExitCode:   -1,
				}
				return
			}
			var out struct {
				ExitCode   int    `json:"exitCode"`
				Stdout     string `json:"stdout"`
				Stderr     string `json:"stderr"`
				Truncated  bool   `json:"truncated"`
				TimedOut   bool   `json:"timedOut"`
				DurationMs int64  `json:"durationMs"`
			}
			_ = json.Unmarshal(resp.Payload, &out)
			ok := resp.Error == "" && !out.TimedOut && out.ExitCode == 0
			code := "ok"
			msg := fmt.Sprintf("退出码 %d（耗时 %d ms）", out.ExitCode, out.DurationMs)
			if out.TimedOut {
				code = "timeout"
				msg = "命令执行超时"
			} else if resp.Error != "" {
				code = "error"
				msg = resp.Error
			} else if out.ExitCode != 0 {
				code = "nonzero"
			}
			results[pos] = batchExecItemResult{
				DeviceID:   dev.ID,
				DeviceName: dev.Name,
				OK:         ok,
				Code:       code,
				Message:    msg,
				ExitCode:   out.ExitCode,
				Stdout:     out.Stdout,
				Stderr:     out.Stderr,
				DurationMs: out.DurationMs,
				Truncated:  out.Truncated,
			}
		}(idx, d)
	}
	wg.Wait()

	succeeded := 0
	for _, r := range results {
		if r.OK {
			succeeded++
		}
	}
	response.OK(c, gin.H{
		"command":   command,
		"total":     len(results),
		"succeeded": succeeded,
		"failed":    len(results) - succeeded,
		"results":   results,
	})
}

type sessionCreateReq struct {
	DeviceID uint64 `json:"deviceId" binding:"required"`
	Cols     int    `json:"cols"`
	Rows     int    `json:"rows"`
}

func (h *Handler) TerminalCreate(c *gin.Context) {
	var req sessionCreateReq
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if !h.checkDeviceAccessIfScoped(c, req.DeviceID) {
		return
	}
	var userID int64
	if claims, ok := middleware.CurrentClaims(c); ok && claims != nil {
		userID = claims.UserID
	}
	sess := h.tunnel.CreateSessionForUser(tunnel.SessionTerminal, req.DeviceID, userID)
	response.OK(c, gin.H{
		"sessionId": sess.ID,
		"deviceId":  sess.DeviceID,
		"wsPath":    fmt.Sprintf("/admin/opsDevice/terminal/ws?sessionId=%s", sess.ID),
	})
}

func (h *Handler) DesktopCreate(c *gin.Context) {
	var req struct {
		DeviceID  uint64 `json:"deviceId" binding:"required"`
		Protocol  string `json:"protocol"`
		Transport string `json:"transport"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if !h.checkDeviceAccessIfScoped(c, req.DeviceID) {
		return
	}
	var userID int64
	if claims, ok := middleware.CurrentClaims(c); ok && claims != nil {
		userID = claims.UserID
	}
	var dev OpsDevice
	_ = h.db.WithContext(c.Request.Context()).Select("id, desktop_protocol").First(&dev, req.DeviceID).Error

	globalCfg := h.LoadDesktopConfig(c.Request.Context())
	hasAirhand := h.tunnel.HasAirhandDesktopTunnel(req.DeviceID)
	hasWeylus := h.tunnel.HasGPUDesktopTunnel(req.DeviceID)

	supportedProtocols := make([]string, 0, 3)
	if hasAirhand {
		supportedProtocols = append(supportedProtocols, DesktopProtocolAirhand)
	}
	if hasWeylus {
		supportedProtocols = append(supportedProtocols, DesktopProtocolWeylus)
	}
	supportedProtocols = append(supportedProtocols, DesktopProtocolMjpeg)

	desktopProtocol := resolveDesktopProtocol(req.Protocol, dev.DesktopProtocol, globalCfg, hasAirhand, hasWeylus)
	sess := h.tunnel.CreateSessionForUser(tunnel.SessionDesktop, req.DeviceID, userID)

	transportPref := req.Transport
	if transportPref == "" {
		transportPref = globalCfg.TransportMode
	}
	airhandTransport := ""
	airhandWsPath := ""
	if hasAirhand {
		airhandTransport = h.tunnel.AirhandTransportForDevice(req.DeviceID, transportPref)
		airhandWsPath = fmt.Sprintf("/admin/opsDevice/desktop/airhand-ws?sessionId=%s&transport=%s", sess.ID, transportPref)
	}
	gpuWsPath := ""
	if hasWeylus {
		gpuWsPath = fmt.Sprintf("/admin/opsDevice/desktop/gpu-ws?sessionId=%s", sess.ID)
	}
	response.OK(c, gin.H{
		"sessionId":          sess.ID,
		"deviceId":           sess.DeviceID,
		"wsPath":             fmt.Sprintf("/admin/opsDevice/desktop/ws?sessionId=%s", sess.ID),
		"gpuWsPath":          gpuWsPath,
		"airhandWsPath":      airhandWsPath,
		"airhandTransport":   airhandTransport,
		"desktopProtocol":    desktopProtocol,
		"supportedProtocols": supportedProtocols,
		"desktopConfig":      globalCfg,
	})
}

// ---------- OpsDeviceGroup ----------

func (h *Handler) GroupList(c *gin.Context) {
	var list []OpsDeviceGroup
	if err := h.db.WithContext(c.Request.Context()).Order("sort ASC, id ASC").Find(&list).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, gin.H{"list": list})
}

func (h *Handler) GroupView(c *gin.Context) {
	id, err := strconv.ParseUint(c.Query("id"), 10, 64)
	if err != nil || id == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的分组ID")
		return
	}
	var g OpsDeviceGroup
	if err := h.db.WithContext(c.Request.Context()).First(&g, id).Error; err != nil {
		response.Fail(c, response.CodeNotFound, "分组不存在")
		return
	}
	response.OK(c, g)
}

func (h *Handler) GroupEdit(c *gin.Context) {
	var req OpsDeviceGroup
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if strings.TrimSpace(req.Name) == "" {
		response.Fail(c, response.CodeBadRequest, "分组名称不能为空")
		return
	}
	if req.Status == 0 {
		req.Status = StatusEnabled
	}
	if req.ID == 0 {
		if err := h.db.WithContext(c.Request.Context()).Create(&req).Error; err != nil {
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
	} else {
		if err := h.db.WithContext(c.Request.Context()).Model(&OpsDeviceGroup{}).Where("id = ?", req.ID).Updates(map[string]interface{}{
			"name":   req.Name,
			"sort":   req.Sort,
			"remark": req.Remark,
			"status": req.Status,
		}).Error; err != nil {
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
	}
	response.OK(c, gin.H{"id": req.ID})
}

func (h *Handler) GroupDelete(c *gin.Context) {
	var req uintIDReq
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if err := h.db.WithContext(c.Request.Context()).Delete(&OpsDeviceGroup{}, req.ID).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, nil)
}

func (h *Handler) GroupMaxSort(c *gin.Context) {
	var maxSort int
	h.db.WithContext(c.Request.Context()).Model(&OpsDeviceGroup{}).Select("COALESCE(MAX(sort), 0)").Scan(&maxSort)
	response.OK(c, gin.H{"sort": maxSort + 10})
}

func (h *Handler) GroupStatus(c *gin.Context) {
	var req statusReq
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	if err := h.db.WithContext(c.Request.Context()).Model(&OpsDeviceGroup{}).Where("id = ?", req.ID).Update("status", req.Status).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, nil)
}

func (h *Handler) GroupOption(c *gin.Context) {
	var groups []OpsDeviceGroup
	h.db.WithContext(c.Request.Context()).Where("status = ?", StatusEnabled).Order("sort ASC, id ASC").Find(&groups)
	opts := make([]optionItem, 0, len(groups))
	for _, g := range groups {
		opts = append(opts, optionItem{Label: g.Name, Value: g.ID})
	}
	response.OK(c, opts)
}

// ---------- OpsAsset ----------

type assetListItem struct {
	OpsAsset
	DeviceName   string `json:"deviceName"`
	LocationPath string `json:"locationPath"`
}

func (h *Handler) AssetList(c *gin.Context) {
	page, pageSize := parsePage(c)
	ctx := c.Request.Context()
	q := h.db.WithContext(ctx).Model(&OpsAsset{})
	if ids, ok := h.departmentFilter(c); !ok {
		return
	} else if ids != nil {
		devices := h.db.WithContext(ctx).Model(&OpsDevice{}).Select("id").Where("department_id IN ?", ids)
		q = q.Where("department_id IN ? OR device_id IN (?)", ids, devices)
	}
	if did := strings.TrimSpace(c.Query("deviceId")); did != "" && did != "0" {
		q = q.Where("device_id = ?", did)
	}
	if lid := strings.TrimSpace(c.Query("locationId")); lid != "" && lid != "0" {
		locID, err := strconv.ParseUint(lid, 10, 64)
		if err != nil || locID == 0 {
			response.Fail(c, response.CodeBadRequest, "无效的位置ID")
			return
		}
		ids, err := h.locationSubtreeIDs(ctx, locID)
		if err != nil {
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
		var deviceIDs []uint64
		if err := h.db.WithContext(ctx).Model(&OpsDevice{}).Where("location_id IN ?", ids).Pluck("id", &deviceIDs).Error; err != nil {
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
		if len(deviceIDs) > 0 {
			q = q.Where("location_id IN ? OR device_id IN ?", ids, deviceIDs)
		} else {
			q = q.Where("location_id IN ?", ids)
		}
	}
	if at := strings.TrimSpace(c.Query("assetType")); at != "" && at != "all" {
		q = q.Where("asset_type = ?", at)
	}
	if lc := strings.TrimSpace(c.Query("lifecycleStatus")); lc != "" && lc != "all" {
		q = q.Where("lifecycle_status = ?", NormalizeLifecycleStatus(lc))
	}
	kw := strings.TrimSpace(c.Query("assetName"))
	if kw == "" {
		kw = strings.TrimSpace(c.Query("keyword"))
	}
	if kw != "" {
		like := "%" + kw + "%"
		q = q.Where("asset_name LIKE ? OR asset_code LIKE ? OR brand LIKE ? OR model LIKE ? OR serial_no LIKE ? OR custodian LIKE ?", like, like, like, like, like, like)
	}
	switch strings.TrimSpace(c.Query("warrantyStatus")) {
	case "expired":
		today := time.Now().Format("2006-01-02")
		q = q.Where("warranty_expire_at <> '' AND warranty_expire_at < ?", today)
	case "expiring_30d":
		today := time.Now().Format("2006-01-02")
		soon := time.Now().AddDate(0, 0, 30).Format("2006-01-02")
		q = q.Where("warranty_expire_at >= ? AND warranty_expire_at <= ?", today, soon)
	case "valid":
		soon := time.Now().AddDate(0, 0, 30).Format("2006-01-02")
		q = q.Where("warranty_expire_at > ?", soon)
	}

	var total int64
	if err := q.Count(&total).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	var list []OpsAsset
	if err := q.Order("sort ASC, id DESC").Offset((page - 1) * pageSize).Limit(pageSize).Find(&list).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	devIDs := make([]uint64, 0, len(list))
	for _, a := range list {
		if a.DeviceID > 0 {
			devIDs = append(devIDs, a.DeviceID)
		}
	}
	devNames := map[uint64]string{}
	if len(devIDs) > 0 {
		var devs []OpsDevice
		if err := h.db.WithContext(ctx).Select("id, name, hostname").Where("id IN ?", devIDs).Find(&devs).Error; err == nil {
			for _, d := range devs {
				if strings.TrimSpace(d.Name) != "" {
					devNames[d.ID] = d.Name
				} else {
					devNames[d.ID] = d.Hostname
				}
			}
		}
	}
	locMeta := h.loadLocationMeta(ctx)
	items := make([]assetListItem, 0, len(list))
	for _, a := range list {
		items = append(items, assetListItem{
			OpsAsset:     a,
			DeviceName:   devNames[a.DeviceID],
			LocationPath: locMeta[a.LocationID].Path,
		})
	}
	response.OK(c, response.NewPageData(items, page, pageSize, total))
}

func (h *Handler) AssetView(c *gin.Context) {
	id, err := strconv.ParseUint(c.Query("id"), 10, 64)
	if err != nil || id == 0 {
		response.Fail(c, response.CodeBadRequest, "无效的资产ID")
		return
	}
	allowed, scoped, ok := h.callerAllowedDepartments(c)
	if !ok {
		return
	}
	var a OpsAsset
	if err := h.db.WithContext(c.Request.Context()).First(&a, id).Error; err != nil {
		response.Fail(c, response.CodeNotFound, "资产不存在")
		return
	}
	if scoped && !containsInt64(allowed, a.DepartmentID) {
		response.Fail(c, response.CodeForbidden, "无权访问该部门资产")
		return
	}
	response.OK(c, a)
}

func (h *Handler) AssetEdit(c *gin.Context) {
	var req OpsAsset
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	req.AssetName = strings.TrimSpace(req.AssetName)
	req.AssetCode = strings.TrimSpace(req.AssetCode)
	req.AssetType = strings.TrimSpace(req.AssetType)
	req.Brand = strings.TrimSpace(req.Brand)
	req.Model = strings.TrimSpace(req.Model)
	req.SerialNo = strings.TrimSpace(req.SerialNo)
	req.Custodian = strings.TrimSpace(req.Custodian)
	req.LifecycleStatus = NormalizeLifecycleStatus(req.LifecycleStatus)
	req.ObservedItemKey = strings.TrimSpace(req.ObservedItemKey)
	req.Supplier = strings.TrimSpace(req.Supplier)
	req.PurchaseDate = strings.TrimSpace(req.PurchaseDate)
	req.WarrantyExpireAt = strings.TrimSpace(req.WarrantyExpireAt)
	req.Remark = strings.TrimSpace(req.Remark)
	if req.AssetName == "" {
		response.Fail(c, response.CodeBadRequest, "资产名称不能为空")
		return
	}
	if req.Status == 0 {
		req.Status = StatusEnabled
	}
	if strings.TrimSpace(req.Source) == "" {
		req.Source = "manual"
	}
	if req.DeviceID > 0 && strings.EqualFold(req.AssetType, "host") && req.ObservedItemKey == "" {
		req.IsPrimary = true
	}
	ctx := c.Request.Context()
	allowed, scoped, ok := h.callerAllowedDepartments(c)
	if !ok {
		return
	}
	if req.LocationID > 0 {
		h.locationMu.Lock()
		defer h.locationMu.Unlock()
		ok, err := h.locationExists(ctx, req.LocationID)
		if err != nil {
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
		if !ok {
			response.Fail(c, response.CodeBadRequest, "所选位置不存在")
			return
		}
	}
	if req.ID == 0 {
		if scoped {
			if req.DepartmentID == 0 && len(allowed) == 1 {
				req.DepartmentID = allowed[0]
			}
			if !containsInt64(allowed, req.DepartmentID) {
				response.Fail(c, response.CodeForbidden, "无权在该部门下新增资产")
				return
			}
		}
		if req.IsPrimary && req.DeviceID > 0 {
			_ = h.db.WithContext(ctx).Model(&OpsAsset{}).
				Where("device_id = ? AND is_primary = ?", req.DeviceID, true).
				Update("is_primary", false).Error
		}
		if err := h.db.WithContext(ctx).Create(&req).Error; err != nil {
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
	} else {
		var existing OpsAsset
		if err := h.db.WithContext(ctx).First(&existing, req.ID).Error; err != nil {
			response.Fail(c, response.CodeNotFound, "资产不存在")
			return
		}
		if scoped && (!containsInt64(allowed, existing.DepartmentID) || !containsInt64(allowed, req.DepartmentID)) {
			response.Fail(c, response.CodeForbidden, "无权修改该部门资产")
			return
		}
		if req.IsPrimary && req.DeviceID > 0 {
			_ = h.db.WithContext(ctx).Model(&OpsAsset{}).
				Where("device_id = ? AND is_primary = ? AND id <> ?", req.DeviceID, true, req.ID).
				Update("is_primary", false).Error
		}
		updates := map[string]any{
			"device_id":          req.DeviceID,
			"department_id":      req.DepartmentID,
			"location_id":        req.LocationID,
			"asset_code":         req.AssetCode,
			"asset_type":         req.AssetType,
			"unique_key":         req.UniqueKey,
			"observed_item_key":  req.ObservedItemKey,
			"asset_name":         req.AssetName,
			"brand":              req.Brand,
			"model":              req.Model,
			"serial_no":          req.SerialNo,
			"specification":      req.Specification,
			"custodian":          req.Custodian,
			"lifecycle_status":   req.LifecycleStatus,
			"is_primary":         req.IsPrimary,
			"supplier":           req.Supplier,
			"purchase_price":     req.PurchasePrice,
			"purchase_date":      req.PurchaseDate,
			"warranty_expire_at": req.WarrantyExpireAt,
			"sort":               req.Sort,
			"remark":             req.Remark,
			"status":             req.Status,
		}
		if err := h.db.WithContext(ctx).Model(&OpsAsset{}).Where("id = ?", req.ID).Updates(updates).Error; err != nil {
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
	}
	response.OK(c, gin.H{"id": req.ID})
}

func (h *Handler) AssetDelete(c *gin.Context) {
	var req uintIDReq
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	allowed, scoped, ok := h.callerAllowedDepartments(c)
	if !ok {
		return
	}
	if scoped {
		var existing OpsAsset
		if err := h.db.WithContext(c.Request.Context()).First(&existing, req.ID).Error; err != nil {
			response.Fail(c, response.CodeNotFound, "资产不存在")
			return
		}
		if !containsInt64(allowed, existing.DepartmentID) {
			response.Fail(c, response.CodeForbidden, "无权删除该部门资产")
			return
		}
	}
	if err := h.db.WithContext(c.Request.Context()).Delete(&OpsAsset{}, req.ID).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, nil)
}

func (h *Handler) AssetMaxSort(c *gin.Context) {
	var maxSort int
	h.db.WithContext(c.Request.Context()).Model(&OpsAsset{}).Select("COALESCE(MAX(sort), 0)").Scan(&maxSort)
	response.OK(c, gin.H{"sort": maxSort + 10})
}

func (h *Handler) AssetStatus(c *gin.Context) {
	var req statusReq
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, err.Error())
		return
	}
	allowed, scoped, ok := h.callerAllowedDepartments(c)
	if !ok {
		return
	}
	if scoped {
		var existing OpsAsset
		if err := h.db.WithContext(c.Request.Context()).First(&existing, req.ID).Error; err != nil {
			response.Fail(c, response.CodeNotFound, "资产不存在")
			return
		}
		if !containsInt64(allowed, existing.DepartmentID) {
			response.Fail(c, response.CodeForbidden, "无权更新该部门资产状态")
			return
		}
	}
	if err := h.db.WithContext(c.Request.Context()).Model(&OpsAsset{}).Where("id = ?", req.ID).Update("status", req.Status).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	response.OK(c, nil)
}

// ---------- OpsHardware Overview ----------

type hardwareOverviewRow struct {
	DepartmentID       int64      `json:"departmentId"`
	DeviceID           uint64     `json:"deviceId"`
	DeviceName         string     `json:"deviceName"`
	Hostname           string     `json:"hostname"`
	IP                 string     `json:"ip"`
	Online             bool       `json:"online"`
	LocationID         uint64     `json:"locationId"`
	LocationName       string     `json:"locationName"`
	LocationPath       string     `json:"locationPath"`
	OsName             string     `json:"osName"`
	Architecture       string     `json:"architecture"`
	CPU                string     `json:"cpu"`
	GPU                string     `json:"gpu"`
	Memory             string     `json:"memory"`
	Disk               string     `json:"disk"`
	Motherboard        string     `json:"motherboard"`
	NIC                string     `json:"nic"`
	Monitor            string     `json:"monitor"`
	PeripheralsSummary string     `json:"peripheralsSummary"`
	PeripheralCount    int        `json:"peripheralCount"`
	Completeness       string     `json:"completeness"`
	LastCollectedAt    *time.Time `json:"lastCollectedAt"`
	UnackedChangeCount int64      `json:"unackedChangeCount"`
	ManualAssetCount   int        `json:"manualAssetCount"`
	Assets             []OpsAsset `json:"assets"`
}

func (h *Handler) HardwareOverview(c *gin.Context) {
	page, pageSize := parsePage(c)
	ctx := c.Request.Context()
	q := h.db.WithContext(ctx).Model(&OpsDevice{})
	if ids, ok := h.departmentFilter(c); !ok {
		return
	} else if ids != nil {
		q = q.Where("department_id IN ?", ids)
	}
	if raw := strings.TrimSpace(c.Query("deviceId")); raw != "" {
		id, err := strconv.ParseUint(raw, 10, 64)
		if err != nil || id == 0 {
			response.Fail(c, response.CodeBadRequest, "无效的设备ID")
			return
		}
		q = q.Where("id = ?", id)
	}
	if kw := strings.TrimSpace(c.Query("name")); kw != "" {
		q = q.Where("name LIKE ? OR hostname LIKE ? OR ip LIKE ?", "%"+kw+"%", "%"+kw+"%", "%"+kw+"%")
	}
	if lid := strings.TrimSpace(c.Query("locationId")); lid != "" && lid != "0" {
		locID, err := strconv.ParseUint(lid, 10, 64)
		if err != nil || locID == 0 {
			response.Fail(c, response.CodeBadRequest, "无效的位置ID")
			return
		}
		ids, err := h.locationSubtreeIDs(ctx, locID)
		if err != nil {
			response.Fail(c, response.CodeInternal, err.Error())
			return
		}
		q = q.Where("location_id IN ?", ids)
	}

	var total int64
	if err := q.Count(&total).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}
	var devices []OpsDevice
	if err := q.Order("sort ASC, id DESC").Offset((page - 1) * pageSize).Limit(pageSize).Find(&devices).Error; err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return
	}

	deviceIDs := make([]uint64, 0, len(devices))
	for _, d := range devices {
		deviceIDs = append(deviceIDs, d.ID)
	}
	assetsByDevice := make(map[uint64][]OpsAsset)
	type observedRow struct {
		DeviceID       uint64 `gorm:"column:device_id"`
		Category       string `gorm:"column:category"`
		DisplayName    string `gorm:"column:display_name"`
		SpecSummary    string `gorm:"column:spec_summary"`
		AttributesJSON string `gorm:"column:attributes_json"`
	}
	type latestSnapRow struct {
		DeviceID     uint64    `gorm:"column:device_id"`
		Completeness string    `gorm:"column:completeness"`
		CollectedAt  time.Time `gorm:"column:collected_at"`
	}
	type unackedRow struct {
		DeviceID uint64 `gorm:"column:device_id"`
		Cnt      int64  `gorm:"column:cnt"`
	}
	observedByDevice := make(map[uint64][]observedRow)
	latestSnapByDevice := make(map[uint64]latestSnapRow)
	unackedByDevice := make(map[uint64]int64)
	if len(deviceIDs) > 0 {
		var assets []OpsAsset
		h.db.WithContext(ctx).
			Where("device_id IN ? AND status = ?", deviceIDs, StatusEnabled).
			Order("sort ASC, id ASC").
			Find(&assets)
		for _, a := range assets {
			assetsByDevice[a.DeviceID] = append(assetsByDevice[a.DeviceID], a)
		}
		if h.db.WithContext(ctx).Migrator().HasTable("aurora_inventory_item") {
			var obs []observedRow
			_ = h.db.WithContext(ctx).
				Table("aurora_inventory_item").
				Select("device_id, category, display_name, spec_summary, attributes_json").
				Where("device_id IN ? AND state = ?", deviceIDs, "active").
				Order("category ASC, id ASC").
				Find(&obs).Error
			for _, item := range obs {
				observedByDevice[item.DeviceID] = append(observedByDevice[item.DeviceID], item)
			}
		}
		if h.db.WithContext(ctx).Migrator().HasTable("aurora_inventory_snapshot") {
			var snaps []latestSnapRow
			_ = h.db.WithContext(ctx).
				Table("aurora_inventory_snapshot").
				Select("device_id, completeness, collected_at").
				Where("id IN (SELECT MAX(id) FROM aurora_inventory_snapshot WHERE device_id IN ? GROUP BY device_id)", deviceIDs).
				Find(&snaps).Error
			for _, sn := range snaps {
				latestSnapByDevice[sn.DeviceID] = sn
			}
		}
		if h.db.WithContext(ctx).Migrator().HasTable("aurora_inventory_change") {
			var unacked []unackedRow
			_ = h.db.WithContext(ctx).
				Table("aurora_inventory_change").
				Select("device_id, COUNT(*) AS cnt").
				Where("device_id IN ? AND (ack_status = '' OR ack_status = 'unacked')", deviceIDs).
				Group("device_id").
				Find(&unacked).Error
			for _, u := range unacked {
				unackedByDevice[u.DeviceID] = u.Cnt
			}
		}
	}

	locMeta := h.loadLocationMeta(ctx)
	rows := make([]hardwareOverviewRow, 0, len(devices))
	for _, d := range devices {
		lm := locMeta[d.LocationID]
		row := hardwareOverviewRow{
			DeviceID:           d.ID,
			DepartmentID:       d.DepartmentID,
			DeviceName:         d.Name,
			Hostname:           d.Hostname,
			IP:                 d.IP,
			Online:             h.onlineStatus(d.ID, d.HeartbeatAt),
			LocationID:         d.LocationID,
			LocationName:       lm.Name,
			LocationPath:       lm.Path,
			OsName:             d.OsName,
			Architecture:       d.Architecture,
			UnackedChangeCount: unackedByDevice[d.ID],
			ManualAssetCount:   len(assetsByDevice[d.ID]),
			Assets:             assetsByDevice[d.ID],
		}
		if sn, ok := latestSnapByDevice[d.ID]; ok {
			row.Completeness = sn.Completeness
			ts := sn.CollectedAt
			row.LastCollectedAt = &ts
		}
		for _, a := range row.Assets {
			label := strings.TrimSpace(a.Model)
			if label == "" {
				label = strings.TrimSpace(a.AssetName)
			}
			switch strings.ToLower(strings.TrimSpace(a.AssetType)) {
			case "cpu", "processor":
				row.CPU = appendSummary(row.CPU, label)
			case "gpu", "graphics":
				row.GPU = appendSummary(row.GPU, label)
			case "memory", "ram":
				row.Memory = appendSummary(row.Memory, label)
			case "disk", "storage", "nvme", "ssd", "hdd":
				row.Disk = appendSummary(row.Disk, label)
			}
		}

		// Merge automatic observed inventory items for any category without manual ledger override.
		var obsCPU, obsGPU, obsMemPhys, obsMemOS, obsDisk, obsBoard, obsNIC, obsMon string
		var cntOptical, cntPrinter, cntUSBStorage, cntUSBOther int
		for _, item := range observedByDevice[d.ID] {
			spec := strings.TrimSpace(item.SpecSummary)
			if spec == "" {
				spec = strings.TrimSpace(item.DisplayName)
			}
			switch item.Category {
			case "cpu":
				obsCPU = appendSummary(obsCPU, spec)
			case "gpu":
				obsGPU = appendSummary(obsGPU, spec)
			case "memory_physical":
				obsMemPhys = appendSummary(obsMemPhys, spec)
			case "memory_os":
				obsMemOS = appendSummary(obsMemOS, spec)
			case "motherboard":
				obsBoard = appendSummary(obsBoard, spec)
			case "nic":
				if !strings.Contains(item.AttributesJSON, `"isVirtual":true`) {
					obsNIC = appendSummary(obsNIC, strings.TrimPrefix(strings.TrimSpace(item.DisplayName), "网卡 "))
				}
			case "monitor":
				obsMon = appendSummary(obsMon, strings.TrimPrefix(strings.TrimSpace(item.DisplayName), "显示器 "))
			case "optical_drive":
				cntOptical++
			case "printer":
				if !strings.Contains(item.AttributesJSON, `"isVirtual":true`) {
					cntPrinter++
				}
			case "usb_storage":
				cntUSBStorage++
			case "usb_device":
				cntUSBOther++
			case "disk":
				name := strings.TrimPrefix(strings.TrimSpace(item.DisplayName), "磁盘 ")
				if name != "" && spec != "" && !strings.Contains(spec, name) {
					obsDisk = appendSummary(obsDisk, name+" ("+spec+")")
				} else {
					obsDisk = appendSummary(obsDisk, spec)
				}
			}
		}
		if row.CPU == "" {
			row.CPU = obsCPU
		}
		if row.GPU == "" {
			row.GPU = obsGPU
		}
		if row.Memory == "" {
			if obsMemPhys != "" {
				row.Memory = obsMemPhys
			} else {
				row.Memory = obsMemOS
			}
		}
		if row.Disk == "" {
			row.Disk = obsDisk
		}
		row.Motherboard = obsBoard
		row.NIC = obsNIC
		row.Monitor = obsMon
		row.PeripheralsSummary, row.PeripheralCount = formatPeripheralsSummary(cntOptical, cntPrinter, cntUSBStorage, cntUSBOther)

		// Live telemetry host profile fallback when inventory snapshot hasn't arrived yet.
		if h.tunnel != nil && (row.CPU == "" || row.GPU == "" || row.Memory == "" || row.Disk == "") {
			snap := h.tunnel.Telemetry().Snapshot(d.ID, false)
			if snap.Profile != nil {
				if row.CPU == "" && strings.TrimSpace(snap.Profile.CPUModel) != "" {
					cpuLabel := strings.TrimSpace(snap.Profile.CPUModel)
					if snap.Profile.CPUCores > 0 {
						cpuLabel = fmt.Sprintf("%s (%d 核)", cpuLabel, snap.Profile.CPUCores)
					}
					row.CPU = cpuLabel
				}
				if row.GPU == "" && len(snap.Profile.GPUs) > 0 {
					for _, g := range snap.Profile.GPUs {
						name := strings.TrimSpace(g.Name)
						if name == "" {
							continue
						}
						if g.MemTotalMB >= 1024 {
							name = fmt.Sprintf("%s (%.0f GiB)", name, g.MemTotalMB/1024)
						}
						row.GPU = appendSummary(row.GPU, name)
					}
				}
				if row.Memory == "" && snap.Profile.MemoryTotal > 0 {
					row.Memory = fmt.Sprintf("%.1f GiB", float64(snap.Profile.MemoryTotal)/(1024*1024*1024))
				}
			}
			if row.Disk == "" && snap.Latest != nil && len(snap.Latest.Disks) > 0 {
				var totalBytes uint64
				for _, dk := range snap.Latest.Disks {
					totalBytes += dk.Total
				}
				if totalBytes > 0 {
					row.Disk = fmt.Sprintf("%.0f GiB (%d 挂载点)", float64(totalBytes)/(1024*1024*1024), len(snap.Latest.Disks))
				}
			}
		}
		rows = append(rows, row)
	}
	response.OK(c, response.NewPageData(rows, page, pageSize, total))
}

func appendSummary(cur, add string) string {
	if add == "" {
		return cur
	}
	if cur == "" {
		return add
	}
	return cur + " / " + add
}

func (h *Handler) loadGroupNames(c *gin.Context) map[uint64]string {
	var groups []OpsDeviceGroup
	h.db.WithContext(c.Request.Context()).Find(&groups)
	m := make(map[uint64]string, len(groups))
	for _, g := range groups {
		m[g.ID] = g.Name
	}
	return m
}

func (h *Handler) callerAllowedDepartments(c *gin.Context) ([]int64, bool, bool) {
	claims, ok := middleware.CurrentClaims(c)
	if !ok || claims == nil {
		return nil, false, true
	}
	if h.superRoleKey != "" && claims.RoleKey == h.superRoleKey {
		return nil, false, true
	}
	if claims.DeptID <= 0 {
		// Accounts without an assigned department have no subtree restriction when explicitly granted ops routes.
		return nil, false, true
	}
	ids, err := system.DeviceDepartmentIDs(c.Request.Context(), h.db, claims.DeptID)
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return nil, true, false
	}
	if ids == nil {
		ids = []int64{}
	}
	return ids, true, true
}

func (h *Handler) CanAccessDevice(c *gin.Context, id uint64) bool {
	return h.checkDeviceAccessIfScoped(c, id)
}

func (h *Handler) FilterAccessibleDeviceIDs(c *gin.Context, ids []uint64) []uint64 {
	if len(ids) == 0 {
		return nil
	}
	allowed, scoped, ok := h.callerAllowedDepartments(c)
	if !ok {
		return nil
	}
	if !scoped {
		return ids
	}
	if len(allowed) == 0 {
		return nil
	}
	var devs []OpsDevice
	if err := h.db.WithContext(c.Request.Context()).
		Select("id").
		Where("id IN ? AND department_id IN ?", ids, allowed).
		Find(&devs).Error; err != nil {
		return nil
	}
	out := make([]uint64, 0, len(devs))
	for _, d := range devs {
		out = append(out, d.ID)
	}
	return out
}

func containsInt64(list []int64, target int64) bool {
	for _, item := range list {
		if item == target {
			return true
		}
	}
	return false
}

func (h *Handler) checkDeviceAccessIfScoped(c *gin.Context, id uint64) bool {
	_, scoped, ok := h.callerAllowedDepartments(c)
	if !ok {
		return false
	}
	if !scoped {
		return true
	}
	_, allowed := h.loadScopedDevice(c, id)
	return allowed
}

func (h *Handler) loadScopedDevice(c *gin.Context, id uint64) (*OpsDevice, bool) {
	var d OpsDevice
	if err := h.db.WithContext(c.Request.Context()).First(&d, id).Error; err != nil {
		response.Fail(c, response.CodeNotFound, "设备不存在")
		return nil, false
	}
	allowed, scoped, ok := h.callerAllowedDepartments(c)
	if !ok {
		return nil, false
	}
	if scoped {
		found := false
		for _, deptID := range allowed {
			if deptID == d.DepartmentID {
				found = true
				break
			}
		}
		if !found {
			response.Fail(c, response.CodeForbidden, "无权访问该部门设备")
			return nil, false
		}
	}
	return &d, true
}

func (h *Handler) departmentFilter(c *gin.Context) ([]int64, bool) {
	allowed, scoped, ok := h.callerAllowedDepartments(c)
	if !ok {
		return nil, false
	}
	raw := strings.TrimSpace(c.Query("departmentId"))
	if raw == "" || raw == "0" {
		if scoped {
			return allowed, true
		}
		return nil, true
	}
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || id <= 0 {
		response.Fail(c, response.CodeBadRequest, "无效的部门ID")
		return nil, false
	}
	ids, err := system.DeviceDepartmentIDs(c.Request.Context(), h.db, id)
	if err != nil {
		response.Fail(c, response.CodeInternal, err.Error())
		return nil, false
	}
	if ids == nil {
		ids = []int64{}
	}
	if scoped {
		allowedSet := make(map[int64]bool, len(allowed))
		for _, a := range allowed {
			allowedSet[a] = true
		}
		intersect := make([]int64, 0, len(ids))
		for _, candidate := range ids {
			if allowedSet[candidate] {
				intersect = append(intersect, candidate)
			}
		}
		return intersect, true
	}
	return ids, true
}
