//go:build linux

package desktop

import (
	"fmt"

	"auroraops-client/internal/agentproto"
)

func platformDesktopInputOptions() []agentproto.DesktopInputBackend {
	var options []agentproto.DesktopInputBackend
	if x11InputAvailable() {
		options = append(options, agentproto.DesktopInputBackend{ID: "x11-xtest", Label: "X11 XTEST", Kinds: []string{"mouse", "keyboard"}})
	}
	if uinputAvailable() {
		options = append(options, agentproto.DesktopInputBackend{ID: "uinput", Label: "Linux uinput", Kinds: []string{"mouse", "keyboard", "touch", "pen"}})
	}
	return options
}

func newDesktopInput(backend string) (desktopInput, error) {
	switch backend {
	case "", "auto", "x11-xtest":
		return newX11DesktopInput()
	case "uinput":
		return newUInputDesktopInput()
	default:
		return nil, fmt.Errorf("unsupported desktop input backend %q", backend)
	}
}
