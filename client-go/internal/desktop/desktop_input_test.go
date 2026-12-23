package desktop

import "testing"

type mockDesktopInput struct {
	events []desktopInputEvent
	closed bool
}

func (m *mockDesktopInput) Backend() string { return "mock" }
func (m *mockDesktopInput) Apply(ev desktopInputEvent) error {
	m.events = append(m.events, ev)
	return nil
}
func (m *mockDesktopInput) Close() error {
	m.closed = true
	return nil
}

func TestStatefulDesktopInputReleaseAllAndTextInput(t *testing.T) {
	mock := &mockDesktopInput{}
	in := newStatefulDesktopInput(mock)

	_ = in.Apply(desktopInputEvent{Type: "key_down", Code: "ControlLeft", Key: "Control"})
	_ = in.Apply(desktopInputEvent{Type: "key_down", Code: "KeyC", Key: "c"})
	_ = in.Apply(desktopInputEvent{Type: "mouse_down", Button: 0, X: 10, Y: 20})
	_ = in.Apply(desktopInputEvent{Type: "text_input", Text: "你好AuroraOps"})
	mock.events = nil

	if err := in.Apply(desktopInputEvent{Type: "release_all"}); err != nil {
		t.Fatalf("release_all failed: %v", err)
	}
	if len(mock.events) != 3 {
		t.Fatalf("expected 3 release events (KeyC, ControlLeft, mouse 0), got %d: %+v", len(mock.events), mock.events)
	}
	// Non-modifier KeyC must be released before modifier ControlLeft.
	if mock.events[0].Type != "key_up" || mock.events[0].Code != "KeyC" {
		t.Fatalf("expected non-modifier key_up first, got %+v", mock.events[0])
	}
	if mock.events[1].Type != "key_up" || mock.events[1].Code != "ControlLeft" {
		t.Fatalf("expected modifier key_up second, got %+v", mock.events[1])
	}
	if mock.events[2].Type != "mouse_up" || mock.events[2].Button != 0 {
		t.Fatalf("expected mouse_up last, got %+v", mock.events[2])
	}
	_ = in.Close()
	if !mock.closed {
		t.Fatalf("expected underlying input to be closed")
	}
}
