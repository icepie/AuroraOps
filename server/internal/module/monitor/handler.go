// Package monitor serves bounded AuroraOps process, container, and host runtime metrics.
package monitor

import (
	"context"
	"math"
	"runtime"
	"sync"
	"time"

	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

const (
	collectEvery    = 5 * time.Second
	historyWindow   = 20 * time.Minute
	historyCapacity = int(historyWindow/collectEvery) + 1
)

type metricPoint struct {
	SampleTime             time.Time `json:"sampleTime"`
	CPUPercent             *float64  `json:"cpuPercent"`
	SystemCPUPercent       *float64  `json:"systemCpuPercent"`
	MemoryBytes            *uint64   `json:"memoryBytes"`
	MemoryUsedPercent      *float64  `json:"memoryUsedPercent"`
	DiskUsedBytes          *uint64   `json:"diskUsedBytes"`
	ReceivedBytesPerSecond *float64  `json:"receivedBytesPerSecond"`
	SentBytesPerSecond     *float64  `json:"sentBytesPerSecond"`
	Load1                  *float64  `json:"load1"`
	LoadRatio              *float64  `json:"loadRatio"`
}

type metricSnapshot struct {
	at          time.Time
	cpuSeconds  *float64
	rss, limit  *uint64
	used, total *uint64
	rx, tx      *uint64
	alloc       uint64
	heapInuse   uint64
	sysBytes    uint64
	numGC       uint32
	goroutines  int
	logicalCPUs int
	sys         systemSample
}

type rollingHistory struct {
	points [historyCapacity]metricPoint
	next   int
	count  int
}

func (h *rollingHistory) add(point metricPoint) {
	h.points[h.next] = point
	h.next = (h.next + 1) % historyCapacity
	if h.count < historyCapacity {
		h.count++
	}
}

func (h *rollingHistory) copyWithin(now time.Time) []metricPoint {
	out := make([]metricPoint, 0, h.count)
	first := (h.next - h.count + historyCapacity) % historyCapacity
	oldest := now.Add(-historyWindow)
	for i := 0; i < h.count; i++ {
		point := h.points[(first+i)%historyCapacity]
		if !point.SampleTime.Before(oldest) {
			out = append(out, point)
		}
	}
	return out
}

type Handler struct {
	started  time.Time
	dataPath string
	once     sync.Once
	mu       sync.RWMutex
	last     metricSnapshot
	point    metricPoint
	history  rollingHistory
	updated  chan struct{}
}

func NewHandler(dataPath ...string) *Handler {
	h := &Handler{started: time.Now(), dataPath: ".", updated: make(chan struct{})}
	if len(dataPath) > 0 && dataPath[0] != "" {
		h.dataPath = dataPath[0]
	}
	return h
}

// Start records a real sample immediately and continues collecting on the
// application lifecycle, regardless of connected clients or request volume.
func (h *Handler) Start(ctx context.Context) {
	h.once.Do(func() {
		if ctx.Err() != nil {
			return
		}
		h.collect()
		go func() {
			ticker := time.NewTicker(collectEvery)
			defer ticker.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
					if ctx.Err() == nil {
						h.collect()
					}
				}
			}
		}()
	})
}

func (h *Handler) read() metricSnapshot {
	var mem runtime.MemStats
	runtime.ReadMemStats(&mem)
	processBytes, limit, cpu, cpuOK := platformCounters()
	used, total, received, sent := platformIO(h.dataPath)
	sys := platformSystem(limit)
	s := metricSnapshot{
		at: time.Now(), rss: processBytes, limit: limit,
		used: used, total: total, rx: received, tx: sent,
		alloc: mem.Alloc, heapInuse: mem.HeapInuse, sysBytes: mem.Sys, numGC: mem.NumGC,
		goroutines: runtime.NumGoroutine(), logicalCPUs: runtime.GOMAXPROCS(0),
		sys: sys,
	}
	if cpuOK {
		s.cpuSeconds = &cpu
	}
	return s
}

func rate(current, previous *uint64, elapsed float64) *float64 {
	if elapsed <= 0 || current == nil || previous == nil || *current < *previous {
		return nil
	}
	value := float64(*current-*previous) / elapsed
	return &value
}

func round2(v float64) float64 {
	return math.Round(v*100) / 100
}

func percentOf(used, total *uint64) *float64 {
	if used == nil || total == nil || *total == 0 {
		return nil
	}
	p := round2(float64(*used) * 100 / float64(*total))
	if p > 100 {
		p = 100
	}
	return &p
}

func loadRatioOf(load1 *float64, cores int) *float64 {
	if load1 == nil || cores <= 0 {
		return nil
	}
	r := round2((*load1 / float64(cores)) * 100)
	return &r
}

func cpuUsagePercent(prev, curr *cpuTicks) *float64 {
	if prev == nil || curr == nil || curr.total <= prev.total || curr.idle < prev.idle {
		return nil
	}
	deltaTotal := curr.total - prev.total
	deltaIdle := curr.idle - prev.idle
	if deltaTotal <= 0 {
		return nil
	}
	if deltaIdle > deltaTotal {
		deltaIdle = deltaTotal
	}
	pct := round2((deltaTotal - deltaIdle) * 100 / deltaTotal)
	return &pct
}

func sample(previous, latest metricSnapshot) metricPoint {
	cores := latest.sys.cpuCores
	if cores <= 0 {
		cores = latest.logicalCPUs
	}
	point := metricPoint{
		SampleTime:        latest.at.UTC(),
		MemoryBytes:       latest.rss,
		MemoryUsedPercent: percentOf(latest.sys.memUsed, latest.sys.memTotal),
		DiskUsedBytes:     latest.used,
		Load1:             latest.sys.load1,
		LoadRatio:         loadRatioOf(latest.sys.load1, cores),
	}
	if previous.at.IsZero() || !latest.at.After(previous.at) {
		return point
	}
	elapsed := latest.at.Sub(previous.at).Seconds()
	if latest.cpuSeconds != nil && previous.cpuSeconds != nil && *latest.cpuSeconds >= *previous.cpuSeconds {
		percent := (*latest.cpuSeconds - *previous.cpuSeconds) * 100 / elapsed
		point.CPUPercent = &percent
	}
	point.SystemCPUPercent = cpuUsagePercent(previous.sys.cpuTicks, latest.sys.cpuTicks)
	point.ReceivedBytesPerSecond = rate(latest.rx, previous.rx, elapsed)
	point.SentBytesPerSecond = rate(latest.tx, previous.tx, elapsed)
	return point
}

func (h *Handler) collect() {
	s := h.read()
	h.mu.Lock()
	h.point = sample(h.last, s)
	h.last = s
	h.history.add(h.point)
	close(h.updated)
	h.updated = make(chan struct{})
	h.mu.Unlock()
}

func (h *Handler) Service(c *gin.Context) {
	data, _ := h.snapshot(true)
	response.OK(c, data)
}

func (h *Handler) snapshot(httpFallback bool) (gin.H, <-chan struct{}) {
	h.mu.RLock()
	s, point, history, updated := h.last, h.point, h.history.copyWithin(time.Now()), h.updated
	h.mu.RUnlock()
	// Tests or embedders can call the handler without starting collection.
	// This provides a current snapshot but never creates synthetic history.
	if s.at.IsZero() {
		if !httpFallback {
			return nil, updated
		}
		s = h.read()
		point = sample(metricSnapshot{}, s)
	}
	scope := "process"
	if s.limit != nil {
		scope = "container"
	}
	var diskFree *uint64
	if s.total != nil && s.used != nil && *s.total >= *s.used {
		free := *s.total - *s.used
		diskFree = &free
	}
	cores := s.sys.cpuCores
	if cores <= 0 {
		cores = s.logicalCPUs
	}
	return gin.H{
		"scope":         scope,
		"sampleTime":    s.at.UTC(),
		"startTime":     h.started.UTC(),
		"uptimeSeconds": int64(s.at.Sub(h.started).Seconds()),
		"goVersion":     runtime.Version(),
		"platform":      runtime.GOOS + "/" + runtime.GOARCH,
		"goRoutines":    s.goroutines,
		"logicalCPUs":   s.logicalCPUs,
		"memory": gin.H{
			"processBytes": s.rss,
			"allocBytes":   s.alloc,
			"limitBytes":   s.limit,
			"heapInuse":    s.heapInuse,
			"sysBytes":     s.sysBytes,
			"numGC":        s.numGC,
		},
		"cpu": gin.H{
			"processSeconds": s.cpuSeconds,
			"usagePercent":   point.CPUPercent,
		},
		"disk": gin.H{
			"usedBytes":   s.used,
			"totalBytes":  s.total,
			"freeBytes":   diskFree,
			"usedPercent": percentOf(s.used, s.total),
		},
		"network": gin.H{
			"receivedBytes": s.rx,
			"sentBytes":     s.tx,
		},
		"host": gin.H{
			"nodeName":      s.sys.hostname,
			"os":            s.sys.osName,
			"arch":          runtime.GOARCH,
			"kernelVersion": s.sys.kernelVersion,
			"cpuModel":      s.sys.cpuModel,
			"cpuCores":      cores,
			"processCount":  s.sys.processCount,
			"load1":         s.sys.load1,
			"load5":         s.sys.load5,
			"load15":        s.sys.load15,
			"loadRatio":     point.LoadRatio,
		},
		"system": gin.H{
			"cpuPercent":           point.SystemCPUPercent,
			"memoryTotalBytes":     s.sys.memTotal,
			"memoryUsedBytes":      s.sys.memUsed,
			"memoryAvailableBytes": s.sys.memAvailable,
			"memoryUsedPercent":    point.MemoryUsedPercent,
			"receiveRateBps":       point.ReceivedBytesPerSecond,
			"sendRateBps":          point.SentBytesPerSecond,
		},
		"history": history,
	}, updated
}
