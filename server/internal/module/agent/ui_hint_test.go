package agentmod

import (
	"encoding/json"
	"testing"
)

func TestDeriveToolUIHint(t *testing.T) {
	deps := &toolDeps{
		defaultDeviceID:   7,
		selectedDeviceIDs: []uint64{7, 9},
		allowedDeviceIDs:  map[uint64]bool{7: true, 9: true},
	}
	singleDeps := &toolDeps{
		defaultDeviceID:   7,
		selectedDeviceIDs: []uint64{7},
		allowedDeviceIDs:  map[uint64]bool{7: true},
	}

	t.Run("cua_call maps to desktop observeOnly and normalizes tool name", func(t *testing.T) {
		h := deriveToolUIHint("cua_call", json.RawMessage(`{"device_id":9,"tool":"screenshot"}`), deps, uiHintPhaseApproval, false)
		if h == nil {
			t.Fatal("expected uiHint")
		}
		if h.Panel != "desktop" || h.DeviceID != 9 || !h.ViewOnly || h.CuaTool != "get_desktop_state" {
			t.Fatalf("unexpected hint: %+v", h)
		}
		if end := deriveToolUIHint("cua_call", json.RawMessage(`{"device_id":9,"tool":"click"}`), deps, uiHintPhaseToolEnd, false); end != nil {
			t.Fatalf("expected nil on cua_call tool_end, got %+v", end)
		}
	})

	t.Run("cua_list_tools maps to desktop observeOnly", func(t *testing.T) {
		h := deriveToolUIHint("cua_list_tools", json.RawMessage(`{}`), singleDeps, uiHintPhaseToolStart, false)
		if h == nil || h.Panel != "desktop" || h.DeviceID != 7 || !h.ViewOnly || h.CuaTool != "list_tools" {
			t.Fatalf("unexpected hint: %+v", h)
		}
	})

	t.Run("write_file and edit_file emit file preview and refresh on successful tool_end", func(t *testing.T) {
		for _, name := range []string{"write_file", "edit_file"} {
			args := json.RawMessage(`{"path":"/etc/hosts"}`)
			start := deriveToolUIHint(name, args, singleDeps, uiHintPhaseToolStart, false)
			if start == nil || start.Panel != "file" || start.Path != "/etc/hosts" || start.Refresh {
				t.Fatalf("%s start hint = %+v", name, start)
			}
			endOK := deriveToolUIHint(name, args, singleDeps, uiHintPhaseToolEnd, false)
			if endOK == nil || endOK.Panel != "file" || endOK.Path != "/etc/hosts" || !endOK.Refresh {
				t.Fatalf("%s end ok hint = %+v", name, endOK)
			}
			endErr := deriveToolUIHint(name, args, singleDeps, uiHintPhaseToolEnd, true)
			if endErr != nil {
				t.Fatalf("%s end error should not emit refresh hint, got %+v", name, endErr)
			}
		}
	})

	t.Run("read_file list_files and device_telemetry", func(t *testing.T) {
		rf := deriveToolUIHint("read_file", json.RawMessage(`{"path":"/tmp/a.log"}`), singleDeps, uiHintPhaseToolStart, false)
		if rf == nil || rf.Panel != "file" || rf.Path != "/tmp/a.log" || rf.DeviceID != 7 {
			t.Fatalf("read_file hint = %+v", rf)
		}
		if empty := deriveToolUIHint("read_file", json.RawMessage(`{"path":"  "}`), singleDeps, uiHintPhaseToolStart, false); empty != nil {
			t.Fatalf("empty path should return nil, got %+v", empty)
		}
		lf := deriveToolUIHint("list_files", json.RawMessage(`{"path":"/var/log"}`), singleDeps, uiHintPhaseToolStart, false)
		if lf == nil || lf.Panel != "files" || lf.Path != "/var/log" {
			t.Fatalf("list_files hint = %+v", lf)
		}
		tel := deriveToolUIHint("device_telemetry", json.RawMessage(`{}`), singleDeps, uiHintPhaseToolStart, false)
		if tel == nil || tel.Panel != "telemetry" || tel.DeviceID != 7 {
			t.Fatalf("device_telemetry hint = %+v", tel)
		}
	})

	t.Run("unauthorized or ambiguous device returns nil", func(t *testing.T) {
		if h := deriveToolUIHint("cua_call", json.RawMessage(`{"device_id":999,"tool":"click"}`), deps, uiHintPhaseToolStart, false); h != nil {
			t.Fatalf("unauthorized device should return nil, got %+v", h)
		}
		if h := deriveToolUIHint("cua_call", json.RawMessage(`{"tool":"click"}`), deps, uiHintPhaseToolStart, false); h != nil {
			t.Fatalf("ambiguous multi-device without explicit id should return nil, got %+v", h)
		}
	})

	t.Run("exec_command and non-visual tools return nil", func(t *testing.T) {
		for _, name := range []string{"exec_command", "batch_exec_command", "list_devices", "grep", "glob", "web_search", "subagent"} {
			if h := deriveToolUIHint(name, json.RawMessage(`{"device_id":7}`), singleDeps, uiHintPhaseToolStart, false); h != nil {
				t.Fatalf("%s should not emit uiHint, got %+v", name, h)
			}
		}
	})
}
