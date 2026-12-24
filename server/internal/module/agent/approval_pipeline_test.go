package agentmod

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"auroraops/internal/middleware"
	jwtpkg "auroraops/internal/pkg/jwt"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

// scripted tool-call SSE provider: round 1 calls write_file, round 2 finishes.
func writeFileScriptedProvider(t *testing.T) (*httptest.Server, *atomic.Int32) {
	t.Helper()
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		round := int(hits.Add(1)) - 1
		w.Header().Set("Content-Type", "text/event-stream")
		switch round {
		case 0:
			args := `{"device_id":1,"path":"/tmp/x.txt","content":"hi"}`
			chunk := map[string]any{"choices": []any{map[string]any{
				"index": 0, "delta": map[string]any{"tool_calls": []any{map[string]any{
					"index": 0, "id": "call_1", "type": "function",
					"function": map[string]any{"name": "write_file", "arguments": args},
				}}}, "finish_reason": "tool_calls",
			}}}
			raw, _ := json.Marshal(chunk)
			fmt.Fprintf(w, "data: %s\n\ndata: [DONE]\n\n", raw)
		case 1:
			chunk := map[string]any{"choices": []any{map[string]any{
				"index": 0, "delta": map[string]any{"content": "处理完成"},
				"finish_reason": "stop",
			}}, "usage": map[string]any{"prompt_tokens": 5, "completion_tokens": 3}}
			raw, _ := json.Marshal(chunk)
			fmt.Fprintf(w, "data: %s\n\ndata: [DONE]\n\n", raw)
		default:
			t.Errorf("unexpected provider request %d", round+1)
			http.Error(w, "unexpected", http.StatusInternalServerError)
		}
	}))
	return srv, &hits
}

func setupApprovalEnv(t *testing.T, baseURL string) (*gin.Engine, *gorm.DB, *Handler, OpsAgentThread) {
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
	// Enable the agent with a scripted provider that allows file tools.
	cfg := defaultAgentConfig()
	cfg.Enabled = true
	cfg.BaseURL = baseURL
	cfg.APIKey = "sk-test"
	cfg.Model = "mock-model"
	cfg.AllowFiles = true
	if err := gdb.Create(&cfg).Error; err != nil {
		t.Fatalf("seed config: %v", err)
	}
	th := OpsAgentThread{UserID: 1, Title: "审批链路"}
	if err := gdb.Create(&th).Error; err != nil {
		t.Fatalf("create thread: %v", err)
	}
	r := gin.New()
	r.Use(func(c *gin.Context) {
		middleware.SetClaims(c, &jwtpkg.Claims{UserID: 1, Username: "u", RoleKey: "super"})
		c.Next()
	})
	r.POST("/opsAgent/threads/:id/chat", h.Chat)
	r.POST("/opsAgent/threads/:id/approve", h.Approve)
	r.POST("/opsAgent/threads/:id/answer", h.Answer)
	return r, gdb, h, th
}

func TestApprovalPipelineDenyAndAllow(t *testing.T) {
	for _, tc := range []struct {
		name     string
		decision string
	}{
		{name: "deny", decision: "denied"},
		{name: "allow", decision: "approved"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			provider, hits := writeFileScriptedProvider(t)
			defer provider.Close()
			r, _, h, th := setupApprovalEnv(t, provider.URL)

			body := `{"message":"写个文件","permMode":"ask"}`
			w := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodPost, fmt.Sprintf("/opsAgent/threads/%d/chat", th.ID), strings.NewReader(body))
			req.Header.Set("Content-Type", "application/json")
			done := make(chan struct{})
			go func() {
				r.ServeHTTP(w, req)
				close(done)
			}()

			// Wait for the approval request to be registered, then resolve it
			// through the public approve endpoint.
			var appID string
			deadline := time.Now().Add(5 * time.Second)
			for time.Now().Before(deadline) && appID == "" {
				h.runMu.Lock()
				run := h.runs[th.ID]
				h.runMu.Unlock()
				if run != nil {
					run.mu.Lock()
					for id := range run.approvals {
						appID = id
						break
					}
					run.mu.Unlock()
				}
				if appID == "" {
					time.Sleep(5 * time.Millisecond)
				}
			}
			if appID == "" {
				select {
				case <-done:
					t.Fatalf("chat finished without asking for approval:\n%s", w.Body.String())
				default:
					t.Fatal("timed out waiting for approval_request")
				}
			}

			// Approve request through the handler (same router, owner claims).
			approve := callJSON(t, r, http.MethodPost, fmt.Sprintf("/opsAgent/threads/%d/approve", th.ID), map[string]string{
				"id": appID, "decision": tc.decision,
			})
			if approve.Code != 0 {
				t.Fatalf("approve code=%d msg=%s", approve.Code, approve.Message)
			}

			select {
			case <-done:
			case <-time.After(5 * time.Second):
				t.Fatal("chat did not finish after approval resolution")
			}
			sse := w.Body.String()
			if !strings.Contains(sse, "event: approval_request") || !strings.Contains(sse, "event: approval_resolved") {
				t.Fatalf("missing approval events:\n%s", sse)
			}
			if !strings.Contains(sse, tc.decision) {
				t.Fatalf("approval decision %q not echoed in stream:\n%s", tc.decision, sse)
			}
			hasDenied := strings.Contains(sse, "denied by user")
			if tc.decision == "denied" && !hasDenied {
				t.Fatalf("denied tool result missing from stream:\n%s", sse)
			}
			if tc.decision == "approved" && hasDenied {
				t.Fatalf("approved run still contains denied result:\n%s", sse)
			}
			if !strings.Contains(sse, "event: done") || !strings.Contains(sse, "处理完成") {
				t.Fatalf("run did not complete after tool phase:\n%s", sse)
			}
			if hits.Load() != 2 {
				t.Fatalf("provider hits = %d, want 2", hits.Load())
			}
			// Persisted transcript: user, assistant tool call, tool result, final assistant.
			var msgs []OpsAgentMessage
			h.db.Where("thread_id = ?", th.ID).Order("id asc").Find(&msgs)
			if len(msgs) < 3 {
				t.Fatalf("persisted messages = %d (%+v)", len(msgs), msgs)
			}
			foundToolResult := false
			for _, m := range msgs {
				if m.Role == "tool" && m.ToolName == "write_file" {
					foundToolResult = true
					if tc.decision == "denied" && !strings.Contains(m.Content, "denied by user") {
						t.Fatalf("persisted denied tool result = %q", m.Content)
					}
				}
			}
			if !foundToolResult {
				t.Fatalf("write_file tool result not persisted: %+v", msgs)
			}
		})
	}
}
