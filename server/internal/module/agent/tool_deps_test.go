package agentmod

import "testing"

func TestResolveDeviceIDScopes(t *testing.T) {
	// Explicit device id must be in both the run's selected scope and allowlist.
	d := &toolDeps{
		selectedDeviceIDs: []uint64{1, 2},
		allowedDeviceIDs:  map[uint64]bool{1: true, 2: true, 3: true},
	}
	if id, err := d.resolveDeviceID(1); err != nil || id != 1 {
		t.Fatalf("explicit allowed id = %d, %v", id, err)
	}
	if _, err := d.resolveDeviceID(3); err == nil {
		t.Fatal("id outside selected scope must be rejected")
	}
	// Multiple selected devices require an explicit id.
	if _, err := d.resolveDeviceID(0); err == nil {
		t.Fatal("multi-device run must require explicit device_id")
	}
	// No selection: one target device is the implicit default.
	single := &toolDeps{selectedDeviceIDs: []uint64{7}, allowedDeviceIDs: map[uint64]bool{7: true}}
	if id, err := single.resolveDeviceID(0); err != nil || id != 7 {
		t.Fatalf("single selected fallback = %d, %v", id, err)
	}
	// Empty selection falls back to defaultDeviceID, still gated by the allowlist.
	fallback := &toolDeps{defaultDeviceID: 5, allowedDeviceIDs: map[uint64]bool{5: true}}
	if id, err := fallback.resolveDeviceID(0); err != nil || id != 5 {
		t.Fatalf("default fallback = %d, %v", id, err)
	}
	denied := &toolDeps{defaultDeviceID: 5, allowedDeviceIDs: map[uint64]bool{1: true}}
	if _, err := denied.resolveDeviceID(0); err == nil {
		t.Fatal("default device outside allowlist must be rejected")
	}
	// No device at all produces a clear error instead of id 0.
	empty := &toolDeps{}
	if _, err := empty.resolveDeviceID(0); err == nil {
		t.Fatal("missing device must fail")
	}
}

func TestCanUseDeviceChecksSelectionAndSnapshot(t *testing.T) {
	d := &toolDeps{
		selectedDeviceIDs: []uint64{2},
		allowedDeviceIDs:  map[uint64]bool{1: true, 2: true},
	}
	if !d.canUseDevice(2) {
		t.Fatal("selected + allowed device should be usable")
	}
	if d.canUseDevice(1) {
		t.Fatal("device outside the selected scope must be rejected")
	}
	// The allowlist snapshot captured at run start wins even for selected ids.
	snapshot := &toolDeps{
		selectedDeviceIDs: []uint64{2},
		allowedDeviceIDs:  map[uint64]bool{},
	}
	if snapshot.canUseDevice(2) {
		t.Fatal("device missing from the allowlist snapshot must be rejected")
	}
}
