// Package monitor serves bounded AuroraOps process and Linux cgroup metrics.
package monitor

import (
	"runtime"
	"sync"
	"time"

	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

type Handler struct {
	started time.Time
	mu      sync.Mutex
	lastAt  time.Time
	lastCPU float64
}

func NewHandler() *Handler { return &Handler{started: time.Now()} }

func (h *Handler) Service(c *gin.Context) {
	var mem runtime.MemStats
	runtime.ReadMemStats(&mem)
	now := time.Now()
	processBytes, limit, cpu, cpuOK := platformCounters()
	var percent, cpuSeconds *float64
	if cpuOK {
		cpuSeconds = &cpu
		h.mu.Lock()
		if elapsed := now.Sub(h.lastAt).Seconds(); !h.lastAt.IsZero() && elapsed >= .25 && cpu >= h.lastCPU {
			usage := (cpu - h.lastCPU) * 100 / elapsed
			percent = &usage
		}
		if h.lastAt.IsZero() || now.Sub(h.lastAt) >= 250*time.Millisecond {
			h.lastAt, h.lastCPU = now, cpu
		}
		h.mu.Unlock()
	}
	scope := "process"
	if limit != nil {
		scope = "container"
	}
	response.OK(c, gin.H{
		"scope": scope, "sampleTime": now.UTC(),
		"uptimeSeconds": int64(now.Sub(h.started).Seconds()), "goVersion": runtime.Version(),
		"platform":   runtime.GOOS + "/" + runtime.GOARCH,
		"goRoutines": runtime.NumGoroutine(), "logicalCPUs": runtime.GOMAXPROCS(0),
		"memory": gin.H{"processBytes": processBytes, "allocBytes": mem.Alloc, "limitBytes": limit},
		"cpu":    gin.H{"processSeconds": cpuSeconds, "usagePercent": percent},
	})
}
