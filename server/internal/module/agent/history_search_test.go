package agentmod

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"auroraops/internal/middleware"
	jwtpkg "auroraops/internal/pkg/jwt"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func setupHistorySearch(t *testing.T) (*gin.Engine, *gorm.DB) {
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
	r.GET("/opsAgent/history/search", h.SearchHistory)
	return r, gdb
}

func TestHistorySearchOwnershipAndSnippet(t *testing.T) {
	r, gdb := setupHistorySearch(t)
	own := OpsAgentThread{UserID: 1, Title: "排障会话"}
	other := OpsAgentThread{UserID: 2, Title: "别人的会话"}
	if err := gdb.Create(&own).Error; err != nil {
		t.Fatalf("create thread: %v", err)
	}
	if err := gdb.Create(&other).Error; err != nil {
		t.Fatalf("create other thread: %v", err)
	}
	messages := []OpsAgentMessage{
		{ThreadID: own.ID, Role: "user", Content: "请检查 nginx 是否 100% 正常"},
		{ThreadID: own.ID, Role: "assistant", Content: "已检查 nginx，一切正常"},
		{ThreadID: own.ID, Role: "tool", Content: "nginx tool output"},
		{ThreadID: other.ID, Role: "assistant", Content: "别人的 nginx 消息"},
	}
	for i := range messages {
		if err := gdb.Create(&messages[i]).Error; err != nil {
			t.Fatalf("create message: %v", err)
		}
	}

	do := func(target string) response.Envelope {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, target, nil)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		var env response.Envelope
		if err := json.Unmarshal(w.Body.Bytes(), &env); err != nil {
			t.Fatalf("decode: %v (%s)", err, w.Body.String())
		}
		return env
	}

	env := do("/opsAgent/history/search?q=NGINX")
	if env.Code != response.CodeOK {
		t.Fatalf("code = %d, message = %s", env.Code, env.Message)
	}
	raw, _ := json.Marshal(env.Data)
	var data struct {
		Hits []HistoryHit `json:"hits"`
	}
	if err := json.Unmarshal(raw, &data); err != nil {
		t.Fatalf("decode hits: %v", err)
	}
	if len(data.Hits) != 2 {
		t.Fatalf("hits = %d, want 2 (%s)", len(data.Hits), raw)
	}
	for _, hit := range data.Hits {
		if hit.Thread != "1" || hit.Title != "排障会话" {
			t.Fatalf("unexpected hit %+v", hit)
		}
		if strings.Contains(hit.Snippet, "别人") || hit.Role == "tool" {
			t.Fatalf("leaked or tool hit: %+v", hit)
		}
	}

	// Wildcards in the query must be literal, not match-all.
	if env := do("/opsAgent/history/search?q=%25"); env.Code != response.CodeOK {
		t.Fatalf("wildcard query code = %d", env.Code)
	} else {
		raw, _ := json.Marshal(env.Data)
		_ = json.Unmarshal(raw, &data)
		if len(data.Hits) != 1 || !strings.Contains(data.Hits[0].Snippet, "100%") {
			t.Fatalf("literal %% hits = %+v", data.Hits)
		}
	}

	// Filtering to a thread the caller does not own is rejected.
	if env := do("/opsAgent/history/search?q=nginx&thread=2"); env.Code != response.CodeForbidden {
		t.Fatalf("foreign thread code = %d", env.Code)
	}
	if env := do("/opsAgent/history/search?q="); env.Code != response.CodeOK {
		t.Fatalf("empty query code = %d", env.Code)
	}
}

func TestHistorySnippetWindow(t *testing.T) {
	long := strings.Repeat("a", 200) + "TARGET" + strings.Repeat("b", 200)
	out := historySnippet(long, "target")
	if !strings.Contains(out, "TARGET") || !strings.HasPrefix(out, "…") || !strings.HasSuffix(out, "…") {
		t.Fatalf("unexpected snippet: %q", out)
	}
	if got := historySnippet("plain\ntext", "missing"); got != "plain text" {
		t.Fatalf("fallback snippet = %q", got)
	}
}
