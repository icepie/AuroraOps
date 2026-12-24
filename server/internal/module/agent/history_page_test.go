package agentmod

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"

	"auroraops/internal/pkg/response"
)

func TestGetThreadPagination(t *testing.T) {
	r, gdb, _ := setupForkEnv(t)
	th := OpsAgentThread{UserID: 1, Title: "分页"}
	if err := gdb.Create(&th).Error; err != nil {
		t.Fatalf("create thread: %v", err)
	}
	ids := make([]uint64, 0, 5)
	for i := 0; i < 5; i++ {
		m := OpsAgentMessage{ThreadID: th.ID, Role: "user", Content: fmt.Sprintf("m%d", i)}
		if err := gdb.Create(&m).Error; err != nil {
			t.Fatalf("create message: %v", err)
		}
		ids = append(ids, m.ID)
	}

	type page struct {
		Messages []OpsAgentMessage `json:"messages"`
		HasMore  bool              `json:"hasMore"`
	}
	decode := func(env response.Envelope) page {
		t.Helper()
		if env.Code != response.CodeOK {
			t.Fatalf("code=%d msg=%s", env.Code, env.Message)
		}
		raw, _ := json.Marshal(env.Data)
		var p page
		if err := json.Unmarshal(raw, &p); err != nil {
			t.Fatalf("decode: %v", err)
		}
		return p
	}

	// Latest page: last two messages in ascending order.
	p := decode(callJSON(t, r, http.MethodGet, fmt.Sprintf("/opsAgent/threads/%d?limit=2", th.ID), nil))
	if len(p.Messages) != 2 || p.Messages[0].ID != ids[3] || p.Messages[1].ID != ids[4] || !p.HasMore {
		t.Fatalf("latest page = %+v", p)
	}
	// Cursor walks backwards.
	p = decode(callJSON(t, r, http.MethodGet, fmt.Sprintf("/opsAgent/threads/%d?limit=2&before=%d", th.ID, ids[3]), nil))
	if len(p.Messages) != 2 || p.Messages[0].ID != ids[1] || p.Messages[1].ID != ids[2] || !p.HasMore {
		t.Fatalf("older page = %+v", p)
	}
	p = decode(callJSON(t, r, http.MethodGet, fmt.Sprintf("/opsAgent/threads/%d?limit=2&before=%d", th.ID, ids[1]), nil))
	if len(p.Messages) != 1 || p.Messages[0].ID != ids[0] || p.HasMore {
		t.Fatalf("oldest page = %+v", p)
	}
	// Legacy call without limit still returns everything.
	p = decode(callJSON(t, r, http.MethodGet, fmt.Sprintf("/opsAgent/threads/%d", th.ID), nil))
	if len(p.Messages) != 5 || p.HasMore {
		t.Fatalf("legacy page = %+v", p)
	}
	// Invalid parameters are rejected.
	if env := callJSON(t, r, http.MethodGet, fmt.Sprintf("/opsAgent/threads/%d?limit=abc", th.ID), nil); env.Code != response.CodeBadRequest {
		t.Fatalf("bad limit code=%d", env.Code)
	}
	if env := callJSON(t, r, http.MethodGet, fmt.Sprintf("/opsAgent/threads/%d?before=xyz", th.ID), nil); env.Code != response.CodeBadRequest {
		t.Fatalf("bad cursor code=%d", env.Code)
	}
}
