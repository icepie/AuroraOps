//go:build !linux && !windows && !darwin

package telemetry

import "auroraops-client/internal/agentproto"

type gpuCollector struct{}

func newGPUCollector() *gpuCollector { return &gpuCollector{} }

func (g *gpuCollector) info() []agentproto.HostGPUInfo { return nil }

func (g *gpuCollector) collect() []agentproto.HostGPUMetric { return nil }

func (g *gpuCollector) collectProcessGPU() map[int32]float64 { return nil }
