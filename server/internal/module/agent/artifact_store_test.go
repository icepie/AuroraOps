package agentmod

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func TestRunArtifactStoreBudgetAndReadArtifact(t *testing.T) {
	store := newRunArtifactStore()
	deps := &toolDeps{artifacts: store}
	tool := &readArtifactTool{deps: deps}

	// Short output stays verbatim without creating an artifact.
	short := "line 1\nline 2"
	if got := store.BudgetText("exec", short, 1024); got != short {
		t.Fatalf("short output should pass through verbatim, got %q", got)
	}

	// Oversized output gets head+tail preview and stores full content in art_01.
	var sb strings.Builder
	for i := 1; i <= 300; i++ {
		if i == 150 {
			sb.WriteString("line 150: FATAL_DISK_IO_ERROR on /dev/nvme0n1\n")
		} else {
			fmt.Fprintf(&sb, "line %03d: normal telemetry sample payload padding abcdefghijklmnopqrstuvwxyz\n", i)
		}
	}
	big := sb.String()
	preview := store.BudgetText("exec_command", big, 1200)
	if !strings.Contains(preview, "art_01") || !strings.Contains(preview, "read_artifact") {
		t.Fatalf("expected artifact hint in preview, got %q", preview)
	}
	if !strings.Contains(preview, "line 001:") || !strings.Contains(preview, "line 300:") {
		t.Fatalf("expected head and tail preserved in preview, got %q", preview)
	}

	// Keyword lookup via read_artifact finds the middle error line.
	res, err := tool.Execute(context.Background(), json.RawMessage(`{"id":"art_01","keyword":"FATAL_DISK_IO_ERROR"}`))
	if err != nil {
		t.Fatalf("read_artifact keyword failed: %v", err)
	}
	if !strings.Contains(res, "150: line 150: FATAL_DISK_IO_ERROR") {
		t.Fatalf("expected line 150 match, got %q", res)
	}

	// Paginated line range read works accurately.
	page, err := tool.Execute(context.Background(), json.RawMessage(`{"id":"art_01","offset_line":149,"limit":3}`))
	if err != nil {
		t.Fatalf("read_artifact page failed: %v", err)
	}
	if !strings.Contains(page, "149: line 149:") || !strings.Contains(page, "151: line 151:") {
		t.Fatalf("unexpected paginated slice: %q", page)
	}

	// Missing artifact ID returns an error.
	if _, err := tool.Execute(context.Background(), json.RawMessage(`{"id":"art_99"}`)); err == nil {
		t.Fatal("expected error for missing artifact")
	}
}

func TestRunArtifactStoreEvictsOldEntriesByCap(t *testing.T) {
	store := &RunArtifactStore{
		maxCount: 2,
		maxBytes: 1024,
		items:    make(map[string]storedArtifact),
	}
	a1 := store.Put("a", "one")
	a2 := store.Put("b", "two")
	a3 := store.Put("c", "three")
	if _, ok := store.Get(a1.ID); ok {
		t.Fatalf("expected %s to be evicted", a1.ID)
	}
	if _, ok := store.Get(a2.ID); !ok {
		t.Fatalf("expected %s to remain", a2.ID)
	}
	if _, ok := store.Get(a3.ID); !ok {
		t.Fatalf("expected %s to remain", a3.ID)
	}
}
