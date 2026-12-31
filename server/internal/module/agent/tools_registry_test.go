package agentmod

import (
	"encoding/json"
	"sort"
	"testing"

	"auroraops/internal/pkg/agent"
)

func toolNameSet(cfg OpsAgentConfig) map[string]agent.Tool {
	tools := buildTools(cfg, &toolDeps{})
	out := make(map[string]agent.Tool, len(tools))
	for _, tool := range tools {
		out[tool.Name()] = tool
	}
	return out
}

func sortedKeys(m map[string]agent.Tool) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

func TestBuildToolsRegistersByFeatureFlags(t *testing.T) {
	core := []string{"ask", "list_devices", "read_artifact", "subagent", "todo_write", "web_fetch", "web_search"}
	all := toolNameSet(OpsAgentConfig{AllowTelemetry: true, AllowExec: true, AllowFiles: true, AllowCua: true})
	wantAll := append([]string{
		"batch_exec_command", "cua_call", "cua_list_tools", "device_telemetry", "edit_file",
		"exec_command", "glob", "grep", "list_files", "read_file", "write_file",
	}, core...)
	sort.Strings(wantAll)
	if got := sortedKeys(all); len(got) != len(wantAll) || !equalStrings(got, wantAll) {
		t.Fatalf("all-on tools = %v, want %v", got, wantAll)
	}

	// Every device-touching capability off leaves only the five core tools.
	if got := sortedKeys(toolNameSet(OpsAgentConfig{})); !equalStrings(got, core) {
		t.Fatalf("core tools = %v, want %v", got, core)
	}

	onlyExec := toolNameSet(OpsAgentConfig{AllowExec: true})
	if _, ok := onlyExec["exec_command"]; !ok {
		t.Fatal("AllowExec did not register exec_command")
	}
	if _, ok := onlyExec["batch_exec_command"]; !ok {
		t.Fatal("AllowExec did not register batch_exec_command")
	}
	if _, ok := onlyExec["read_file"]; ok {
		t.Fatal("AllowExec unexpectedly registered read_file")
	}
}

func TestToolMetadataAndDangerousFlags(t *testing.T) {
	tools := buildTools(OpsAgentConfig{AllowTelemetry: true, AllowExec: true, AllowFiles: true, AllowCua: true}, &toolDeps{})
	wantDangerous := map[string]bool{
		"exec_command": true, "batch_exec_command": true, "write_file": true, "edit_file": true, "cua_call": true, "subagent": true,
	}
	gotDangerous := map[string]bool{}
	for _, tool := range tools {
		if tool.Name() == "" || tool.Description() == "" {
			t.Errorf("tool %q has empty metadata", tool.Name())
		}
		var schema map[string]any
		if err := json.Unmarshal(tool.Schema(), &schema); err != nil {
			t.Errorf("tool %s has invalid schema: %v", tool.Name(), err)
			continue
		}
		if schema["type"] != "object" {
			t.Errorf("tool %s schema type = %v, want object", tool.Name(), schema["type"])
		}
		if d, ok := tool.(interface{ Dangerous() bool }); ok && d.Dangerous() {
			gotDangerous[tool.Name()] = true
		}
	}
	if len(gotDangerous) != len(wantDangerous) {
		t.Fatalf("dangerous tools = %v, want %v", gotDangerous, wantDangerous)
	}
	for name := range wantDangerous {
		if !gotDangerous[name] {
			t.Errorf("tool %s should be dangerous", name)
		}
	}

	wantReadOnly := map[string]bool{
		"list_devices": true, "device_telemetry": true, "list_files": true, "read_file": true,
		"grep": true, "glob": true, "cua_list_tools": true, "web_fetch": true, "web_search": true, "read_artifact": true,
	}
	for _, tool := range tools {
		cs, ok := tool.(agent.ConcurrencySafeTool)
		isRO := ok && cs.ReadOnly()
		if wantReadOnly[tool.Name()] != isRO {
			t.Errorf("tool %s ReadOnly() = %v, want %v", tool.Name(), isRO, wantReadOnly[tool.Name()])
		}
	}
}

func equalStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}
