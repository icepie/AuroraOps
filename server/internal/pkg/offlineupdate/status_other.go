//go:build !linux

package offlineupdate

import (
	"context"
	"errors"
)

func (h *HTTPHandler) verifyStagedSlot(context.Context) (StagedStatus, error) {
	return StagedStatus{}, errors.New("local quarantine is supported only on Linux")
}
