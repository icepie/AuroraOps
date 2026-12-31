package agentmod

import (
	"encoding/json"
	"strings"
)

// ToolUIHint describes an optional workspace linkage hint emitted alongside
// Agent SSE events so the web console can follow the active device/panel
// (e.g. switching to Desktop in read-only observe mode during CUA calls or
// opening/refreshing a file preview tab on file edits).
type ToolUIHint struct {
	Panel    string `json:"panel"`
	DeviceID uint64 `json:"deviceId,omitempty"`
	Path     string `json:"path,omitempty"`
	CuaTool  string `json:"cuaTool,omitempty"`
	ViewOnly bool   `json:"viewOnly,omitempty"`
	Refresh  bool   `json:"refresh,omitempty"`
}

const (
	uiHintPhaseApproval  = "approval"
	uiHintPhaseToolStart = "tool_start"
	uiHintPhaseToolEnd   = "tool_end"
)

// deriveToolUIHint maps a tool call and phase to an optional workspace UI hint.
// Device IDs are always resolved through deps.resolveDeviceID so unauthorized
// or ambiguous device references never leak into SSE events.
func deriveToolUIHint(toolName string, rawArgs json.RawMessage, deps *toolDeps, phase string, isError bool) *ToolUIHint {
	if deps == nil {
		return nil
	}
	var base struct {
		DeviceID uint64 `json:"device_id"`
		Path     string `json:"path"`
		Tool     string `json:"tool"`
	}
	_ = json.Unmarshal(rawArgs, &base)

	resolve := func() (uint64, bool) {
		id, err := deps.resolveDeviceID(base.DeviceID)
		if err != nil || id == 0 {
			return 0, false
		}
		return id, true
	}

	switch toolName {
	case "cua_call", "cua_list_tools":
		if phase == uiHintPhaseToolEnd {
			return nil
		}
		devID, ok := resolve()
		if !ok {
			return nil
		}
		cuaTool := ""
		if toolName == "cua_call" {
			cuaTool = normalizeCuaToolName(base.Tool)
		} else {
			cuaTool = "list_tools"
		}
		return &ToolUIHint{
			Panel:    "desktop",
			DeviceID: devID,
			CuaTool:  cuaTool,
			ViewOnly: true,
		}

	case "read_file":
		if phase == uiHintPhaseToolEnd {
			return nil
		}
		path := strings.TrimSpace(base.Path)
		if path == "" {
			return nil
		}
		devID, ok := resolve()
		if !ok {
			return nil
		}
		return &ToolUIHint{
			Panel:    "file",
			DeviceID: devID,
			Path:     path,
		}

	case "write_file", "edit_file":
		path := strings.TrimSpace(base.Path)
		if path == "" {
			return nil
		}
		devID, ok := resolve()
		if !ok {
			return nil
		}
		if phase == uiHintPhaseToolEnd {
			if isError {
				return nil
			}
			return &ToolUIHint{
				Panel:    "file",
				DeviceID: devID,
				Path:     path,
				Refresh:  true,
			}
		}
		return &ToolUIHint{
			Panel:    "file",
			DeviceID: devID,
			Path:     path,
		}

	case "list_files":
		if phase == uiHintPhaseToolEnd {
			return nil
		}
		devID, ok := resolve()
		if !ok {
			return nil
		}
		return &ToolUIHint{
			Panel:    "files",
			DeviceID: devID,
			Path:     strings.TrimSpace(base.Path),
		}

	case "device_telemetry":
		if phase == uiHintPhaseToolEnd {
			return nil
		}
		devID, ok := resolve()
		if !ok {
			return nil
		}
		return &ToolUIHint{
			Panel:    "telemetry",
			DeviceID: devID,
		}

	default:
		return nil
	}
}
