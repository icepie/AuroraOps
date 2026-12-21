//go:build !windows && !linux && !darwin

package desktop

import (
	"fmt"

	"auroraops-client/internal/agentproto"
)

func platformDesktopInputOptions() []agentproto.DesktopInputBackend { return nil }

func newDesktopInput(backend string) (desktopInput, error) {
	return nil, fmt.Errorf("desktop input is not supported on this platform")
}
