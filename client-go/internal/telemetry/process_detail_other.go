//go:build !linux && !darwin && !windows

package telemetry

import (
	"context"

	"auroraops-client/internal/agentproto"
)

func collectProcessConnections(_ context.Context, _ int32) ([]int, []agentproto.HostProcessConnection, int) {
	return nil, nil, 0
}

func collectProcessAwakeReasons(_ context.Context, _ int32) []string {
	return nil
}
