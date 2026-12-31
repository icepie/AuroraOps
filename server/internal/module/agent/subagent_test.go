package agentmod

import (
	"encoding/json"
	"sort"
	"testing"

	"auroraops/internal/pkg/agent"
)

func namesOf(tools []agent.Tool) []string {
	names := make([]string, 0, len(tools))
	for _, tool := range tools {
		names = append(names, tool.Name())
	}
	sort.Strings(names)
	return names
}

func TestSelectSubagentTools(t *testing.T) {
	all := buildTools(OpsAgentConfig{AllowTelemetry: true, AllowFiles: true, AllowCua: true}, &toolDeps{})

	// Default delegation is the read-only subset.
	def, err := selectSubagentTools(all, nil)
	if err != nil {
		t.Fatalf("default select: %v", err)
	}
	wantDefault := []string{"glob", "grep", "list_devices", "list_files", "read_artifact", "read_file", "web_fetch", "web_search"}
	if got := namesOf(def); !equalStrings(got, wantDefault) {
		t.Fatalf("default tools = %v, want %v", got, wantDefault)
	}
	for _, tool := range def {
		if d, ok := tool.(interface{ Dangerous() bool }); ok && d.Dangerous() {
			t.Fatalf("default delegated tool %s must be read-only", tool.Name())
		}
	}

	// Explicit subset is honored and deduplicated.
	got, err := selectSubagentTools(all, []string{"read_file", "read_file", "write_file"})
	if err != nil {
		t.Fatalf("explicit select: %v", err)
	}
	if names := namesOf(got); len(names) != 2 || names[0] != "read_file" || names[1] != "write_file" {
		t.Fatalf("explicit tools = %v", names)
	}

	// No recursive delegation.
	if _, err := selectSubagentTools(all, []string{"subagent"}); err == nil {
		t.Fatal("subagent must not be delegable")
	}
	// Unknown or empty selections are rejected.
	if _, err := selectSubagentTools(all, []string{"no_such_tool"}); err == nil {
		t.Fatal("unknown tool should fail")
	}
	if _, err := selectSubagentTools(all, []string{}); err == nil {
		t.Fatal("empty tool list should fail")
	}
}

func TestSubagentSchemaAndSummary(t *testing.T) {
	tool := &subagentTool{}
	if tool.Name() != "subagent" || !tool.Dangerous() {
		t.Fatalf("unexpected tool identity: %s dangerous=%v", tool.Name(), tool.Dangerous())
	}
	if !tool.CanRunConcurrently(json.RawMessage(`{"task":"inspect"}`)) {
		t.Fatal("default read-only subagent should be concurrency-safe")
	}
	if tool.CanRunConcurrently(json.RawMessage(`{"task":"run","tools":["exec_command"]}`)) {
		t.Fatal("subagent granted exec_command must not run concurrently")
	}
	if !tool.CanRunConcurrently(json.RawMessage(`{"task":"check","tools":["read_artifact","list_devices"]}`)) {
		t.Fatal("subagent granted only read-only tools should be concurrency-safe")
	}
	var schema map[string]any
	if err := json.Unmarshal(tool.Schema(), &schema); err != nil {
		t.Fatalf("schema: %v", err)
	}
	req, _ := schema["required"].([]any)
	if len(req) != 1 || req[0] != "task" {
		t.Fatalf("schema required = %v", req)
	}
	long := ""
	for i := 0; i < 120; i++ {
		long += "x"
	}
	raw, _ := json.Marshal(map[string]any{"task": "   " + long + "  ", "tools": []string{"read_file"}})
	summary := tool.Summary(raw)
	if summary == "" || len([]rune(summary)) > 81+len(" [read_file]") {
		t.Fatalf("summary = %q", summary)
	}
}
