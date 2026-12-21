//go:build linux && !amd64 && !arm64

package telemetry

import "auroraops-client/internal/agentproto"

type nvmlCollector struct{}

func newNVMLCollector() *nvmlCollector { return nil }

func (n *nvmlCollector) info() []agentproto.HostGPUInfo { return nil }

func (n *nvmlCollector) collect() []agentproto.HostGPUMetric { return nil }

func (n *nvmlCollector) collectProcessGPU() map[int32]float64 { return nil }
