package inventory

import (
	"fmt"
	"strings"

	"auroraops-client/internal/telemetry"
)

func collectHostGPUs(now string) Section[[]GPUInfo] {
	raw := telemetry.CollectGPUInfo()
	gpus := make([]GPUInfo, 0, len(raw))
	for i, g := range raw {
		name := strings.TrimSpace(g.Name)
		if name == "" {
			continue
		}
		key := strings.TrimSpace(g.ID)
		if key == "" {
			key = fmt.Sprintf("gpu:%d", i)
		}
		var memBytes uint64
		if g.MemTotalMB > 0 {
			memBytes = uint64(g.MemTotalMB * 1024 * 1024)
		}
		gpus = append(gpus, GPUInfo{
			GPUKey:      key,
			Name:        name,
			MemoryBytes: memBytes,
			Cores:       g.Cores,
			Source:      "native:gpu",
			Quality:     QualityObserved,
		})
	}
	return Section[[]GPUInfo]{
		Quality:    QualityObserved,
		Source:     "native:gpu",
		ObservedAt: now,
		Value:      &gpus,
	}
}
