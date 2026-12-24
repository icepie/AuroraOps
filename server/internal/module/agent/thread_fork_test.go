package agentmod

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"auroraops/internal/middleware"
	jwtpkg "auroraops/internal/pkg/jwt"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func setupForkEnv(t *testing.T) (*gin.Engine, *gorm.DB, *Handler) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	gdb, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if err := AutoMigrate(gdb); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	h := NewHandler(gdb, nil)
	r := gin.New()
	r.Use(func(c *gin.Context) {
		middleware.SetClaims(c, &jwtpkg.Claims{UserID: 1, Username: "admin", RoleKey: "super"})
		c.Next()
	})
	r.GET("/opsAgent/threads", h.ListThreads)
	r.GET("/opsAgent/threads/:id", h.GetThread)
	r.POST("/opsAgent/threads/:id/update", h.UpdateThread)
	r.POST("/opsAgent/threads/:id/fork", h.ForkThread)
	return r, gdb, h
}

func callJSON(t *testing.T, r *gin.Engine, method, path string, body any) response.Envelope {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		_ = json.NewEncoder(&buf).Encode(body)
	}
	req := httptest.NewRequest(method, path, &buf)
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	var env response.Envelope
	if err := json.Unmarshal(w.Body.Bytes(), &env); err != nil {
		t.Fatalf("decode: %v (%s)", err, w.Body.String())
	}
	return env
}

func TestForkThreadCopiesPrefixAndValidatesTail(t *testing.T) {
	r, gdb, _ := setupForkEnv(t)
	source := OpsAgentThread{UserID: 1, Title: "排障", DeviceID: 7, DeviceIDsJSON: "[7]", Model: "m-1"}
	if err := gdb.Create(&source).Error; err != nil {
		t.Fatalf("create thread: %v", err)
	}
	msgs := []OpsAgentMessage{
		{ThreadID: source.ID, Role: "user", Content: "q1"},
		{ThreadID: source.ID, Role: "assistant", Content: "", ToolCallsJSON: `[{"id":"call_1","name":"read_file","arguments":"{}"}]`},
		{ThreadID: source.ID, Role: "tool", ToolCallID: "call_1", ToolName: "read_file", Content: "ok"},
		{ThreadID: source.ID, Role: "assistant", Content: "final"},
	}
	for i := range msgs {
		if err := gdb.Create(&msgs[i]).Error; err != nil {
			t.Fatalf("create message: %v", err)
		}
	}

	// Forks at the completed assistant answer succeed.
	env := callJSON(t, r, http.MethodPost, fmt.Sprintf("/opsAgent/threads/%d/fork", source.ID), map[string]any{"messageId": msgs[3].ID})
	if env.Code != response.CodeOK {
		t.Fatalf("fork code=%d msg=%s", env.Code, env.Message)
	}
	raw, _ := json.Marshal(env.Data)
	var forked OpsAgentThread
	if err := json.Unmarshal(raw, &forked); err != nil {
		t.Fatalf("decode forked: %v", err)
	}
	if forked.ID == source.ID || forked.Title != "排障（分支）" || forked.Model != "m-1" || forked.DeviceID != 7 {
		t.Fatalf("unexpected forked thread: %+v", forked)
	}
	var copied []OpsAgentMessage
	if err := gdb.Where("thread_id = ?", forked.ID).Order("id asc").Find(&copied).Error; err != nil {
		t.Fatalf("query copied: %v", err)
	}
	if len(copied) != 4 || copied[1].ToolCallID != "" && copied[1].ToolCallsJSON == "" {
		t.Fatalf("copied messages = %+v", copied)
	}
	if copied[2].ToolCallID != "call_1" || copied[3].Content != "final" {
		t.Fatalf("unexpected copied payload: %+v", copied)
	}

	// A fork that ends on a tool call without its result is rejected.
	env = callJSON(t, r, http.MethodPost, fmt.Sprintf("/opsAgent/threads/%d/fork", source.ID), map[string]any{"messageId": msgs[1].ID})
	if env.Code != response.CodeBadRequest {
		t.Fatalf("unfinished tool fork code=%d", env.Code)
	}
	// Forks landing on a bare tool result are rejected.
	env = callJSON(t, r, http.MethodPost, fmt.Sprintf("/opsAgent/threads/%d/fork", source.ID), map[string]any{"messageId": msgs[2].ID})
	if env.Code != response.CodeBadRequest {
		t.Fatalf("orphan tool fork code=%d", env.Code)
	}
	// Unknown message ids are rejected.
	env = callJSON(t, r, http.MethodPost, fmt.Sprintf("/opsAgent/threads/%d/fork", source.ID), map[string]any{"messageId": 99999})
	if env.Code != response.CodeBadRequest {
		t.Fatalf("unknown message fork code=%d", env.Code)
	}
}

func TestForkOwnershipAndPinOrdering(t *testing.T) {
	r, gdb, h := setupForkEnv(t)
	own := OpsAgentThread{UserID: 1, Title: "帮我", Model: "m"}
	older := OpsAgentThread{UserID: 1, Title: "旧会话", Model: "m"}
	foreign := OpsAgentThread{UserID: 2, Title: "别人的", Model: "m"}
	for _, th := range []*OpsAgentThread{&own, &older, &foreign} {
		if err := gdb.Create(th).Error; err != nil {
			t.Fatalf("create thread: %v", err)
		}
	}
	var m OpsAgentMessage
	m = OpsAgentMessage{ThreadID: own.ID, Role: "user", Content: "hi"}
	if err := gdb.Create(&m).Error; err != nil {
		t.Fatalf("create msg: %v", err)
	}

	if env := callJSON(t, r, http.MethodPost, fmt.Sprintf("/opsAgent/threads/%d/fork", foreign.ID), map[string]any{"messageId": m.ID}); env.Code == response.CodeOK {
		t.Fatal("fork of foreign thread must fail")
	}

	// Running thread cannot be forked.
	h.runs[own.ID] = newActiveRun(1, own.ID, "auto", func() {})
	if env := callJSON(t, r, http.MethodPost, fmt.Sprintf("/opsAgent/threads/%d/fork", own.ID), map[string]any{"messageId": m.ID}); env.Code == response.CodeOK {
		t.Fatal("fork of running thread must fail")
	}
	delete(h.runs, own.ID)

	// Pin the older thread and confirm it floats to the top of the list.
	env := callJSON(t, r, http.MethodPost, fmt.Sprintf("/opsAgent/threads/%d/update", older.ID), map[string]any{"pinned": true})
	if env.Code != response.CodeOK {
		t.Fatalf("pin code=%d msg=%s", env.Code, env.Message)
	}
	env = callJSON(t, r, http.MethodGet, "/opsAgent/threads", nil)
	raw, _ := json.Marshal(env.Data)
	var list struct {
		List []OpsAgentThread `json:"list"`
	}
	if err := json.Unmarshal(raw, &list); err != nil {
		t.Fatalf("decode list: %v", err)
	}
	if len(list.List) != 2 || list.List[0].ID != older.ID || list.List[0].PinnedAt == 0 {
		t.Fatalf("pin ordering: %+v", list.List)
	}
	// Unpin clears the timestamp.
	env = callJSON(t, r, http.MethodPost, fmt.Sprintf("/opsAgent/threads/%d/update", older.ID), map[string]any{"pinned": false})
	raw, _ = json.Marshal(env.Data)
	var unpinned OpsAgentThread
	_ = json.Unmarshal(raw, &unpinned)
	if unpinned.PinnedAt != 0 {
		t.Fatalf("unpin failed: %+v", unpinned)
	}
}

func TestForkBeforeUserMessageForEdit(t *testing.T) {
	r, gdb, _ := setupForkEnv(t)
	source := OpsAgentThread{UserID: 1, Title: "编辑重发"}
	if err := gdb.Create(&source).Error; err != nil {
		t.Fatalf("create thread: %v", err)
	}
	msgs := []OpsAgentMessage{
		{ThreadID: source.ID, Role: "user", Content: "第一问"},
		{ThreadID: source.ID, Role: "assistant", Content: "第一答"},
		{ThreadID: source.ID, Role: "user", Content: "想修改的第二问"},
		{ThreadID: source.ID, Role: "assistant", Content: "第二答"},
	}
	for i := range msgs {
		if err := gdb.Create(&msgs[i]).Error; err != nil {
			t.Fatalf("create message: %v", err)
		}
	}
	// "before" on a user message copies only the earlier context.
	env := callJSON(t, r, http.MethodPost, fmt.Sprintf("/opsAgent/threads/%d/fork", source.ID), map[string]any{
		"messageId": msgs[2].ID, "mode": "before",
	})
	if env.Code != response.CodeOK {
		t.Fatalf("edit fork code=%d msg=%s", env.Code, env.Message)
	}
	raw, _ := json.Marshal(env.Data)
	var forked OpsAgentThread
	if err := json.Unmarshal(raw, &forked); err != nil {
		t.Fatalf("decode: %v", err)
	}
	var copied []OpsAgentMessage
	gdb.Where("thread_id = ?", forked.ID).Order("id asc").Find(&copied)
	if len(copied) != 2 || copied[0].Content != "第一问" || copied[1].Content != "第一答" {
		t.Fatalf("copied = %+v", copied)
	}
	// "before" requires a user message.
	env = callJSON(t, r, http.MethodPost, fmt.Sprintf("/opsAgent/threads/%d/fork", source.ID), map[string]any{
		"messageId": msgs[3].ID, "mode": "before",
	})
	if env.Code != response.CodeBadRequest {
		t.Fatalf("before on assistant code=%d", env.Code)
	}
	// Invalid mode is rejected.
	env = callJSON(t, r, http.MethodPost, fmt.Sprintf("/opsAgent/threads/%d/fork", source.ID), map[string]any{
		"messageId": msgs[2].ID, "mode": "weird",
	})
	if env.Code != response.CodeBadRequest {
		t.Fatalf("invalid mode code=%d", env.Code)
	}
}
