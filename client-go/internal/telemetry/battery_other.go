//go:build !linux && !windows && !darwin

package telemetry

import "auroraops-client/internal/agentproto"

func collectBattery() *agentproto.HostBattery {
	return nil
}
