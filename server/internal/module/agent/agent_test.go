package agentmod

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"auroraops/internal/middleware"
	"auroraops/internal/module/ops"
	"auroraops/internal/module/tunnel"
	"auroraops/internal/pkg/agent"
	jwtpkg "auroraops/internal/pkg/jwt"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func setupTestEnv(t *testing.T) (*gin.Engine, *gorm.DB) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	gdb, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if err := ops.AutoMigrate(gdb); err != nil {
		t.Fatalf("migrate ops: %v", err)
	}
	tm := tunnel.NewManager()
	h := NewHandler(gdb, tm)

	r := gin.New()
	r.Use(func(c *gin.Context) {
		middleware.SetClaims(c, &jwtpkg.Claims{UserID: 1, Username: "admin", RoleKey: "super"})
		c.Next()
	})
	r.GET("/opsAgent/status", h.Status)
	r.GET("/opsAgent/config", h.GetConfig)
	r.POST("/opsAgent/config", h.SaveConfig)
	r.GET("/opsAgent/threads", h.ListThreads)
	r.POST("/opsAgent/threads", h.CreateThread)
	r.GET("/opsAgent/threads/:id", h.GetThread)
	r.POST("/opsAgent/threads/:id/chat", h.Chat)
	r.GET("/opsAgent/threads/:id/live", h.Live)
	r.POST("/opsAgent/threads/:id/delete", h.DeleteThread)
	return r, gdb
}

func TestAgentDefaultDisabledAndConfigPersistence(t *testing.T) {
	r, _ := setupTestEnv(t)

	// 1. Default status must be disabled (默认关).
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/opsAgent/status", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("status HTTP %d: %s", w.Code, w.Body.String())
	}
	var statusResp struct {
		Code int `json:"code"`
		Data struct {
			Enabled bool `json:"enabled"`
		} `json:"data"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &statusResp)
	if statusResp.Data.Enabled {
		t.Fatalf("expected agent to be disabled by default")
	}

	// 2. Creating thread while disabled must be rejected.
	w = httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/opsAgent/threads", bytes.NewBufferString(`{"title":"test"}`)))
	if !strings.Contains(w.Body.String(), "未开启") {
		t.Fatalf("expected disabled error, got: %s", w.Body.String())
	}

	// 3. Save config enabling agent + API key.
	body := `{"enabled":true,"api":"openai-completions","baseUrl":"https://example.test/v1","apiKey":"sk-secret-12345678","model":"gpt-4o"}`
	w = httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/opsAgent/config", bytes.NewBufferString(body))
	req.Header.Set("Content-Type", "application/json")
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("save config HTTP %d: %s", w.Code, w.Body.String())
	}
	var cfgResp struct {
		Code int `json:"code"`
		Data struct {
			Enabled      bool   `json:"enabled"`
			HasApiKey    bool   `json:"hasApiKey"`
			ApiKeyMasked string `json:"apiKeyMasked"`
			Model        string `json:"model"`
		} `json:"data"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &cfgResp)
	if !cfgResp.Data.Enabled || !cfgResp.Data.HasApiKey || cfgResp.Data.ApiKeyMasked != "sk-s****5678" {
		t.Fatalf("unexpected saved config: %+v", cfgResp.Data)
	}

	// 4. Subsequent save without apiKey preserves existing key.
	body2 := `{"enabled":true,"api":"openai-completions","baseUrl":"https://example.test/v1","model":"gpt-4o-mini"}`
	w = httptest.NewRecorder()
	req2 := httptest.NewRequest(http.MethodPost, "/opsAgent/config", bytes.NewBufferString(body2))
	req2.Header.Set("Content-Type", "application/json")
	r.ServeHTTP(w, req2)
	_ = json.Unmarshal(w.Body.Bytes(), &cfgResp)
	if !cfgResp.Data.HasApiKey || cfgResp.Data.Model != "gpt-4o-mini" {
		t.Fatalf("expected apiKey preserved and model updated: %+v", cfgResp.Data)
	}
}

func TestAgentStreamingChatAndPersistence(t *testing.T) {
	r, gdb := setupTestEnv(t)
	gdb.Create(&ops.OpsDevice{Name: "TestNode-01", Hostname: "node01", IP: "10.0.0.5", OsName: "Linux"})

	// Mock OpenAI SSE server.
	mockLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"你好，\"}}]}\n\n")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"智能体已就绪。\"},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":12,\"completion_tokens\":8}}\n\n")
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer mockLLM.Close()

	// Enable config pointing to mock LLM.
	saveReq := httptest.NewRequest(http.MethodPost, "/opsAgent/config", bytes.NewBufferString(fmt.Sprintf(
		`{"enabled":true,"api":"openai-completions","baseUrl":%q,"apiKey":"sk-test","model":"mock-gpt"}`,
		mockLLM.URL,
	)))
	saveReq.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, saveReq)

	// Create thread.
	w = httptest.NewRecorder()
	createReq := httptest.NewRequest(http.MethodPost, "/opsAgent/threads", bytes.NewBufferString(`{"title":"新对话"}`))
	createReq.Header.Set("Content-Type", "application/json")
	r.ServeHTTP(w, createReq)
	var thResp struct {
		Data OpsAgentThread `json:"data"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &thResp)
	if thResp.Data.ID == 0 {
		t.Fatalf("failed to create thread: %s", w.Body.String())
	}

	// Stream chat.
	chatReq := httptest.NewRequest(http.MethodPost, fmt.Sprintf("/opsAgent/threads/%d/chat", thResp.Data.ID), bytes.NewBufferString(`{"message":"测试连通"}`))
	chatReq.Header.Set("Content-Type", "application/json")
	w = httptest.NewRecorder()
	r.ServeHTTP(w, chatReq)
	if w.Code != http.StatusOK {
		t.Fatalf("chat HTTP %d: %s", w.Code, w.Body.String())
	}
	sse := w.Body.String()
	if !strings.Contains(sse, "event: text_delta") || !strings.Contains(sse, "智能体已就绪") || !strings.Contains(sse, "event: done") {
		t.Fatalf("unexpected SSE stream:\n%s", sse)
	}

	// Verify messages persisted.
	w = httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/opsAgent/threads/%d", thResp.Data.ID), nil))
	var getResp struct {
		Data struct {
			Messages []OpsAgentMessage `json:"messages"`
		} `json:"data"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &getResp)
	if len(getResp.Data.Messages) != 2 {
		t.Fatalf("expected 2 persisted messages (user + assistant), got %d", len(getResp.Data.Messages))
	}
	if getResp.Data.Messages[1].Content != "你好，智能体已就绪。" {
		t.Fatalf("unexpected assistant content: %q", getResp.Data.Messages[1].Content)
	}
}

func TestToolCallJSONRoundTrip(t *testing.T) {
	orig := []agent.ToolCall{
		{ID: "call_1", Name: "cua_call", Arguments: `{"tool":"screenshot","device_id":2}`},
	}
	b, err := json.Marshal(orig)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var decoded []agent.ToolCall
	if err := json.Unmarshal(b, &decoded); err != nil {
		t.Fatalf("unmarshal wire: %v", err)
	}
	if len(decoded) != 1 || decoded[0].ID != "call_1" || decoded[0].Name != "cua_call" || decoded[0].Arguments != orig[0].Arguments {
		t.Fatalf("wire round-trip mismatch: %+v", decoded)
	}

	// Also verify legacy flat shape decodes cleanly.
	var flat []agent.ToolCall
	if err := json.Unmarshal([]byte(`[{"id":"call_2","name":"list_devices","arguments":"{}"}]`), &flat); err != nil {
		t.Fatalf("unmarshal flat: %v", err)
	}
	if len(flat) != 1 || flat[0].Name != "list_devices" || flat[0].Arguments != "{}" {
		t.Fatalf("flat decode mismatch: %+v", flat)
	}
}
