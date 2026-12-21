package telemetry

import "auroraops-client/internal/agentproto"

// CollectGPUInfo detects installed GPUs using the platform-native collector.
func CollectGPUInfo() []agentproto.HostGPUInfo {
	c := newGPUCollector()
	if c == nil {
		return nil
	}
	return c.info()
}
