//go:build !linux && !darwin && !windows

package telemetry

import "auroraops-client/internal/agentproto"

func enrichMemoryPlatform(_ *agentproto.HostMetrics) {}
