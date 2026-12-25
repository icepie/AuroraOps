package ops

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"auroraops/internal/middleware"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

type wallpaperBatchRequest struct {
	DeviceIDs      []uint64 `json:"deviceIds"`
	Fit            string   `json:"fit"`
	ServerFilePath string   `json:"serverFilePath"`
	WatermarkJSON  string   `json:"watermarkJson"`
	Async          bool     `json:"async"`
	RetryJobID     string   `json:"retryJobId"`
}

type wallpaperSource struct {
	base, logo []byte
	name, fit  string
	rule       *WallpaperWatermarkRule
}

type wallpaperReceipt struct {
	JobID     string                `json:"jobId,omitempty"`
	Status    string                `json:"status"`
	Total     int                   `json:"total"`
	Succeeded int                   `json:"succeeded"`
	Failed    int                   `json:"failed"`
	Results   []scheduledItemResult `json:"results"`
}

func (r *wallpaperReceipt) record(result scheduledItemResult) {
	r.Results = append(r.Results, result)
	if result.OK {
		r.Succeeded++
	} else {
		r.Failed++
	}
}

type wallpaperJob struct {
	owner      int64
	ids        []uint64
	source     *wallpaperSource
	receipt    wallpaperReceipt
	finishedAt time.Time
}

func (h *Handler) expireWallpaperJobs(now time.Time) {
	for id, job := range h.wallpaperJobs {
		if !job.finishedAt.IsZero() && now.Sub(job.finishedAt) >= time.Hour {
			delete(h.wallpaperJobs, id)
		}
	}
}

func (h *Handler) readWallpaperJob(c *gin.Context, id string) (wallpaperJob, bool) {
	claims, ok := middleware.CurrentClaims(c)
	if !ok || claims == nil {
		response.Fail(c, response.CodeUnauthorized, "请重新登录")
		return wallpaperJob{}, false
	}
	h.wallpaperJobsMu.Lock()
	h.expireWallpaperJobs(time.Now())
	job, found := h.wallpaperJobs[id]
	if !found || job.owner != claims.UserID {
		h.wallpaperJobsMu.Unlock()
		response.Fail(c, response.CodeNotFound, "下发回执已过期或不可查询")
		return wallpaperJob{}, false
	}
	snapshot := *job
	snapshot.receipt.Results = append([]scheduledItemResult{}, job.receipt.Results...)
	h.wallpaperJobsMu.Unlock()

	allowed := h.FilterAccessibleDeviceIDs(c, snapshot.ids)
	if c.Writer.Written() {
		return wallpaperJob{}, false
	}
	if len(allowed) != len(snapshot.ids) {
		response.Fail(c, response.CodeForbidden, "当前无权查看这批终端的回执")
		return wallpaperJob{}, false
	}
	return snapshot, true
}

func (h *Handler) GetWallpaperJob(c *gin.Context) {
	if job, ok := h.readWallpaperJob(c, c.Param("jobId")); ok {
		response.OK(c, job.receipt)
	}
}

func (h *Handler) readWallpaperSource(c *gin.Context, req wallpaperBatchRequest) (*wallpaperSource, error) {
	var src io.ReadCloser
	if strings.HasPrefix(c.ContentType(), "multipart/form-data") {
		if file, err := c.FormFile("file"); err == nil {
			src, err = file.Open()
			if err != nil {
				return nil, fmt.Errorf("读取壁纸文件失败")
			}
		}
	}
	if src == nil && strings.TrimSpace(req.ServerFilePath) != "" && h.fileSource != nil {
		var err error
		src, _, _, err = h.fileSource(c.Request.Context(), strings.TrimSpace(req.ServerFilePath))
		if err != nil {
			return nil, err
		}
	}
	if src == nil {
		return nil, fmt.Errorf("请上传壁纸图片或从服务端文件库选择")
	}
	defer src.Close()

	base, err := io.ReadAll(io.LimitReader(src, maxWallpaperBytes+1))
	if err != nil || len(base) == 0 || len(base) > maxWallpaperBytes {
		return nil, fmt.Errorf("壁纸文件读取失败或超过 32 MiB 限制")
	}
	config, format, err := image.DecodeConfig(bytes.NewReader(base))
	if err != nil || !wallpaperDimensionsSupported(config) {
		return nil, fmt.Errorf("请选择有效的 PNG、JPG、WebP 或 BMP 图片，分辨率不超过 4000 万像素")
	}
	name := "wallpaper." + format
	var rawRule WallpaperWatermarkRule
	if strings.TrimSpace(req.WatermarkJSON) != "" && json.Unmarshal([]byte(req.WatermarkJSON), &rawRule) != nil {
		return nil, fmt.Errorf("水印配置无效")
	}
	source := &wallpaperSource{base: base, name: name, fit: req.Fit, rule: parseWatermarkRule(req.WatermarkJSON)}
	if rule := source.rule; rule != nil && (rule.Mode == "logo" || rule.Mode == "both") {
		const logoLimit = 5 << 20
		if rule.LogoServerFilePath != "" {
			source.logo, err = h.readServerFileBytes(c.Request.Context(), rule.LogoServerFilePath)
		} else if logo, fileErr := c.FormFile("logo"); fileErr == nil {
			var reader io.ReadCloser
			reader, err = logo.Open()
			if err == nil {
				defer reader.Close()
				source.logo, err = io.ReadAll(io.LimitReader(reader, logoLimit+1))
			}
		}
		if err != nil || len(source.logo) == 0 || len(source.logo) > logoLimit {
			return nil, fmt.Errorf("无法读取水印标志")
		}
		if _, err := decodeWallpaperImage(source.logo); err != nil {
			return nil, fmt.Errorf("无法解码水印标志: %w", err)
		}
	}
	return source, nil
}

func (h *Handler) BatchWallpaper(c *gin.Context) {
	var req wallpaperBatchRequest
	if strings.HasPrefix(c.ContentType(), "multipart/form-data") {
		if c.Request.Body != nil {
			c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxWallpaperBytes+(7<<20))
		}
		if err := c.Request.ParseMultipartForm(8 << 20); err != nil {
			response.Fail(c, response.CodeBadRequest, "无法读取上传内容，请检查文件大小和格式")
			return
		}
		defer c.Request.MultipartForm.RemoveAll()
		ids := c.PostForm("deviceIds")
		if ids != "" && json.Unmarshal([]byte(ids), &req.DeviceIDs) != nil {
			response.Fail(c, response.CodeBadRequest, "目标终端参数无效")
			return
		}
		req.Fit = c.DefaultPostForm("fit", "fill")
		req.ServerFilePath = c.PostForm("serverFilePath")
		req.WatermarkJSON = c.PostForm("watermarkJson")
		req.Async = c.PostForm("async") == "true"
	} else if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, response.CodeBadRequest, "请求参数无效")
		return
	}

	var source *wallpaperSource
	if req.RetryJobID != "" {
		original, ok := h.readWallpaperJob(c, req.RetryJobID)
		if !ok {
			return
		}
		if original.receipt.Status != "completed" {
			response.Fail(c, response.CodeBadRequest, "请等待原批次结束")
			return
		}
		requested := make(map[uint64]bool, len(req.DeviceIDs))
		for _, id := range req.DeviceIDs {
			requested[id] = true
		}
		req.DeviceIDs = nil
		for _, result := range original.receipt.Results {
			if !result.OK && (len(requested) == 0 || requested[result.DeviceID]) && h.tunnel != nil && h.tunnel.HasAgentChannel(result.DeviceID) {
				req.DeviceIDs = append(req.DeviceIDs, result.DeviceID)
			}
		}
		if len(req.DeviceIDs) == 0 {
			response.Fail(c, response.CodeBadRequest, "没有已恢复在线的失败终端")
			return
		}
		source, req.Async = original.source, true
	}

	ids := make([]uint64, 0, len(req.DeviceIDs))
	seen := make(map[uint64]bool, len(req.DeviceIDs))
	for _, id := range req.DeviceIDs {
		if id != 0 && !seen[id] {
			ids = append(ids, id)
			seen[id] = true
		}
	}
	if len(ids) == 0 {
		response.Fail(c, response.CodeBadRequest, "请至少选择一台目标设备")
		return
	}
	allowed, scoped, ok := h.callerAllowedDepartments(c)
	if !ok {
		return
	}
	q := h.db.WithContext(c.Request.Context()).Where("id IN ?", ids)
	if scoped {
		q = q.Where("department_id IN ?", allowed)
	}
	var devices []OpsDevice
	if err := q.Find(&devices).Error; err != nil {
		response.Fail(c, response.CodeInternal, "无法读取目标终端")
		return
	}
	if scoped && len(devices) == 0 {
		response.Fail(c, response.CodeForbidden, "无权操作所选设备")
		return
	}
	if req.Async && len(devices) != len(ids) {
		response.Fail(c, response.CodeBadRequest, "部分目标终端已不可用，请刷新后重新选择")
		return
	}
	if source == nil {
		var err error
		source, err = h.readWallpaperSource(c, req)
		if err != nil {
			response.Fail(c, response.CodeBadRequest, err.Error())
			return
		}
	}
	baseURL := resolveWallpaperBaseURL(c)
	if !req.Async {
		receipt := wallpaperReceipt{Total: len(ids), Status: "completed", Results: make([]scheduledItemResult, len(ids))}
		var mu sync.Mutex
		h.runWallpaperBatch(c.Request.Context(), source, baseURL, ids, devices, func(idx int, result scheduledItemResult) {
			mu.Lock()
			defer mu.Unlock()
			receipt.Results[idx] = result
			if result.OK {
				receipt.Succeeded++
			} else {
				receipt.Failed++
			}
		})
		response.OK(c, receipt)
		return
	}
	h.startWallpaperBatch(c, source, baseURL, ids, devices)
}

func (h *Handler) startWallpaperBatch(c *gin.Context, source *wallpaperSource, baseURL string, ids []uint64, devices []OpsDevice) {
	claims, ok := middleware.CurrentClaims(c)
	if !ok || claims == nil {
		response.Fail(c, response.CodeUnauthorized, "请重新登录")
		return
	}
	var randomID [16]byte
	if _, err := rand.Read(randomID[:]); err != nil {
		response.Fail(c, response.CodeInternal, "无法创建壁纸下发任务")
		return
	}
	id := hex.EncodeToString(randomID[:])
	initial := wallpaperReceipt{JobID: id, Status: "running", Total: len(ids), Results: []scheduledItemResult{}}
	job := &wallpaperJob{owner: claims.UserID, ids: ids, source: source, receipt: initial}

	h.wallpaperJobsMu.Lock()
	h.expireWallpaperJobs(time.Now())
	active, size, ownerBusy := 0, 0, false
	sources := map[*wallpaperSource]bool{}
	for _, existing := range h.wallpaperJobs {
		if existing.finishedAt.IsZero() {
			active++
			ownerBusy = ownerBusy || existing.owner == job.owner
		}
		sources[existing.source] = true
	}
	sources[source] = true
	for retained := range sources {
		size += len(retained.base) + len(retained.logo)
	}
	if ownerBusy || active >= 4 || size > 128<<20 || len(h.wallpaperJobs) >= 128 {
		h.wallpaperJobsMu.Unlock()
		response.Fail(c, http.StatusConflict, "壁纸下发任务繁忙，请稍后重试")
		return
	}
	if h.wallpaperJobs == nil {
		h.wallpaperJobs = make(map[string]*wallpaperJob)
	}
	h.wallpaperJobs[id] = job
	h.wallpaperJobsMu.Unlock()

	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 12*time.Minute)
		defer cancel()
		h.runWallpaperBatch(ctx, source, baseURL, ids, devices, func(_ int, result scheduledItemResult) {
			h.wallpaperJobsMu.Lock()
			job.receipt.record(result)
			h.wallpaperJobsMu.Unlock()
		})
		h.wallpaperJobsMu.Lock()
		job.receipt.Status = "completed"
		job.finishedAt = time.Now()
		h.wallpaperJobsMu.Unlock()
	}()
	response.OK(c, initial)
}

func (h *Handler) runWallpaperBatch(ctx context.Context, source *wallpaperSource, baseURL string, ids []uint64, devices []OpsDevice, record func(int, scheduledItemResult)) {
	byID := make(map[uint64]OpsDevice, len(devices))
	for _, device := range devices {
		byID[device.ID] = device
	}

	stage := func(data []byte, filename string) (string, string, error) {
		return h.stageWallpaperFromReader(bytes.NewReader(data), filename)
	}
	var sharedName, sharedExt string
	var sharedErr error
	rule := source.rule
	if rule == nil {
		sharedName, sharedExt, sharedErr = stage(source.base, source.name)
	} else if !rule.hasDynamicVariables() {
		var rendered []byte
		rendered, sharedErr = RenderWallpaperWithWatermark(source.base, *rule, rule.Text, source.logo)
		if sharedErr == nil {
			sharedName, sharedExt, sharedErr = stage(rendered, "wallpaper.png")
		}
	}

	var wg sync.WaitGroup
	workers := min(16, len(ids))
	if rule != nil && rule.hasDynamicVariables() {
		workers = min(workers, 2)
	}
	for worker := 0; worker < workers; worker++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for index := worker; index < len(ids); index += workers {
				id := ids[index]
				device, exists := byID[id]
				result := scheduledItemResult{DeviceID: id, DeviceName: device.Name}
				switch {
				case !exists:
					result.Message = "设备不存在"
				case ctx.Err() != nil:
					result.Message = "下发超时"
				case h.tunnel == nil || !h.tunnel.HasAgentChannel(id):
					result.Message = "设备离线"
				case sharedErr != nil:
					result.Message = sharedErr.Error()
				default:
					name, ext := sharedName, sharedExt
					if name == "" && rule != nil {
						dept, location := h.lookupDeviceMetaNames(ctx, device)
						watermark := ResolveWatermarkText(rule.Text, device, dept, location)
						rendered, err := RenderWallpaperWithWatermark(source.base, *rule, watermark, source.logo)
						if err == nil {
							name, ext, err = stage(rendered, "wallpaper.png")
						}
						if err != nil {
							result.Message = err.Error()
							record(index, result)
							continue
						}
					}
					exp := time.Now().Add(15 * time.Minute).Unix()
					url := h.resolveDeviceWallpaperURL(id, baseURL, name, exp, h.signWallpaper(name, exp))
					result = h.applyWallpaperToDevice(ctx, device, url, ext, source.fit)
				}
				record(index, result)
			}
		}()
	}
	wg.Wait()
}
