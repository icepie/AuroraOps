// Package monitor serves bounded AuroraOps process and Linux namespace metrics.
package monitor

import (
	"context"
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
	MemoryBytes            *uint64   `json:"memoryBytes"`
	DiskUsedBytes          *uint64   `json:"diskUsedBytes"`
	ReceivedBytesPerSecond *float64  `json:"receivedBytesPerSecond"`
	SentBytesPerSecond     *float64  `json:"sentBytesPerSecond"`
}

type metricSnapshot struct {
	at          time.Time
	cpuSeconds  *float64
	rss, limit  *uint64
	used, total *uint64
	rx, tx      *uint64
	alloc       uint64
	goroutines  int
	logicalCPUs int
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
	s := metricSnapshot{
		at: time.Now(), rss: processBytes, limit: limit,
		used: used, total: total, rx: received, tx: sent,
		alloc: mem.Alloc, goroutines: runtime.NumGoroutine(), logicalCPUs: runtime.GOMAXPROCS(0),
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

func sample(previous, latest metricSnapshot) metricPoint {
	point := metricPoint{SampleTime: latest.at.UTC(), MemoryBytes: latest.rss, DiskUsedBytes: latest.used}
	if previous.at.IsZero() || !latest.at.After(previous.at) {
		return point
	}
	elapsed := latest.at.Sub(previous.at).Seconds()
	if latest.cpuSeconds != nil && previous.cpuSeconds != nil && *latest.cpuSeconds >= *previous.cpuSeconds {
		percent := (*latest.cpuSeconds - *previous.cpuSeconds) * 100 / elapsed
		point.CPUPercent = &percent
	}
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
	}
	scope := "process"
	if s.limit != nil {
		scope = "container"
	}
	return gin.H{
		"scope": scope, "sampleTime": s.at.UTC(),
		"uptimeSeconds": int64(s.at.Sub(h.started).Seconds()), "goVersion": runtime.Version(),
		"platform":   runtime.GOOS + "/" + runtime.GOARCH,
		"goRoutines": s.goroutines, "logicalCPUs": s.logicalCPUs,
		"memory":  gin.H{"processBytes": s.rss, "allocBytes": s.alloc, "limitBytes": s.limit},
		"cpu":     gin.H{"processSeconds": s.cpuSeconds, "usagePercent": point.CPUPercent},
		"disk":    gin.H{"usedBytes": s.used, "totalBytes": s.total},
		"network": gin.H{"receivedBytes": s.rx, "sentBytes": s.tx},
		"history": history,
	}, updated
}
