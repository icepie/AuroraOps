package desktop

import (
	"errors"
	"image"

	"auroraops-client/internal/agentproto"
)

type desktopCapturer interface {
	Bounds() image.Rectangle
	Capture() (image.Image, error)
	Close() error
}

var errDesktopCapturerUnavailable = errors.New("desktop capturer unavailable")

func reusableDesktopRGBA(dst *image.RGBA, width, height int) *image.RGBA {
	if dst != nil && dst.Bounds().Dx() == width && dst.Bounds().Dy() == height {
		return dst
	}
	return image.NewRGBA(image.Rect(0, 0, width, height))
}

// Capturer captures RGBA/image frames from the native display server.
type Capturer interface {
	Bounds() image.Rectangle
	Capture() (image.Image, error)
	Close() error
}

// InputEvent is a normalized remote mouse or keyboard event.
type InputEvent struct {
	Type     string `json:"type"` // "mouse_move" | "mouse_down" | "mouse_up" | "wheel" | "key_down" | "key_up" | "text_input" | "release_all"
	X        int    `json:"x,omitempty"`
	Y        int    `json:"y,omitempty"`
	Button   int    `json:"button,omitempty"`
	DeltaX   int    `json:"deltaX,omitempty"`
	DeltaY   int    `json:"deltaY,omitempty"`
	Key      string `json:"key,omitempty"`
	Code     string `json:"code,omitempty"`
	Text     string `json:"text,omitempty"`
	CtrlKey  bool   `json:"ctrlKey,omitempty"`
	AltKey   bool   `json:"altKey,omitempty"`
	ShiftKey bool   `json:"shiftKey,omitempty"`
	MetaKey  bool   `json:"metaKey,omitempty"`
}

// Input applies remote mouse/keyboard events to the host OS.
type Input interface {
	Backend() string
	SetBounds(bounds image.Rectangle)
	Apply(event InputEvent) error
	Close() error
}

type inputAdapter struct {
	inner desktopInput
}

func (a *inputAdapter) Backend() string { return a.inner.Backend() }
func (a *inputAdapter) SetBounds(bounds image.Rectangle) {
	if b, ok := a.inner.(desktopInputBounds); ok {
		b.SetBounds(bounds)
	}
}
func (a *inputAdapter) Apply(ev InputEvent) error {
	return a.inner.Apply(desktopInputEvent{
		Type:     ev.Type,
		X:        ev.X,
		Y:        ev.Y,
		Button:   ev.Button,
		DeltaX:   ev.DeltaX,
		DeltaY:   ev.DeltaY,
		Key:      ev.Key,
		Code:     ev.Code,
		Text:     ev.Text,
		CtrlKey:  ev.CtrlKey,
		AltKey:   ev.AltKey,
		ShiftKey: ev.ShiftKey,
		MetaKey:  ev.MetaKey,
	})
}
func (a *inputAdapter) Close() error { return a.inner.Close() }

// Sources lists available display capture sources on the host.
func Sources() []agentproto.DesktopSource {
	return desktopSources()
}

// OpenCapturer opens the best native screen capturer (empty sourceID = primary/auto).
func OpenCapturer(sourceID string) (Capturer, error) {
	return newDesktopCapturer(sourceID)
}

// OpenInput opens the best native mouse/keyboard input injector.
func OpenInput(backend string) (Input, error) {
	in, err := newDesktopInput(backend)
	if err != nil {
		return nil, err
	}
	return &inputAdapter{inner: newStatefulDesktopInput(in)}, nil
}
