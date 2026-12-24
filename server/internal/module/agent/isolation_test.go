package agentmod

import (
	"bytes"
	"encoding/json"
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

func isolationRouter(h *Handler, userID int64) *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(func(c *gin.Context) {
		middleware.SetClaims(c, &jwtpkg.Claims{UserID: userID, Username: "u", RoleKey: "super"})
		c.Next()
	})
	r.GET("/opsAgent/threads/:id/queue", h.QueueList)
	r.POST("/opsAgent/threads/:id/steer", h.Steer)
	r.POST("/opsAgent/threads/:id/queue/remove", h.QueueRemove)
	r.POST("/opsAgent/threads/:id/queue/update", h.QueueUpdate)
	r.POST("/opsAgent/threads/:id/queue/promote", h.QueuePromote)
	r.POST("/opsAgent/threads/:id/queue/reorder", h.QueueReorder)
	r.POST("/opsAgent/threads/:id/approve", h.Approve)
	r.POST("/opsAgent/threads/:id/fork", h.ForkThread)
	return r
}

func doIsolation(t *testing.T, r *gin.Engine, method, path string, body any) response.Envelope {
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

func TestQueueApprovalForeignThreadRejected(t *testing.T) {
	gdb, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if err := AutoMigrate(gdb); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	h := NewHandler(gdb, nil)
	th := OpsAgentThread{UserID: 1, Title: "owner"}
	if err := gdb.Create(&th).Error; err != nil {
		t.Fatalf("create thread: %v", err)
	}
	run := newActiveRun(1, th.ID, "ask", func() {})
	h.runs[th.ID] = run

	// Seed one queued item and one pending approval.
	item := run.enqueueSteering("保留这条引导")
	ch := run.registerApproval("appr-1", map[string]string{"id": "appr-1"})
	if ch == nil {
		t.Fatal("expected an approval channel in ask mode")
	}

	foreign := isolationRouter(h, 2)
	base := "/opsAgent/threads/1"
	checks := []struct {
		method, path string
		body         any
	}{
		{http.MethodGet, base + "/queue", nil},
		{http.MethodPost, base + "/steer", map[string]string{"message": "越权引导"}},
		{http.MethodPost, base + "/queue/remove", map[string]string{"id": item.ID}},
		{http.MethodPost, base + "/queue/update", map[string]string{"id": item.ID, "text": "改掉"}},
		{http.MethodPost, base + "/queue/promote", map[string]string{"id": item.ID}},
		{http.MethodPost, base + "/queue/reorder", map[string][]string{"ids": {item.ID}}},
		{http.MethodPost, base + "/approve", map[string]string{"id": "appr-1", "decision": "approved"}},
	}
	for _, c := range checks {
		env := doIsolation(t, foreign, c.method, c.path, c.body)
		if env.Code != response.CodeForbidden {
			t.Fatalf("%s %s as foreign user: code=%d msg=%s", c.method, c.path, env.Code, env.Message)
		}
	}
	if q := run.Queue(); len(q) != 1 || q[0].Text != "保留这条引导" {
		t.Fatalf("foreign requests mutated queue: %+v", q)
	}
	if _, ok := run.approvals["appr-1"]; !ok {
		t.Fatal("foreign approve resolved the approval")
	}

	// The owner can still act on the same thread.
	owner := isolationRouter(h, 1)
	if env := doIsolation(t, owner, http.MethodGet, base+"/queue", nil); env.Code != response.CodeOK {
		t.Fatalf("owner queue list code=%d", env.Code)
	}
	if env := doIsolation(t, owner, http.MethodPost, base+"/approve", map[string]string{"id": "appr-1", "decision": "approved"}); env.Code != response.CodeOK {
		t.Fatalf("owner approve code=%d msg=%s", env.Code, env.Message)
	}
	if q := run.Queue(); len(q) != 1 {
		t.Fatalf("owner approve must not clear the queue: %+v", q)
	}
}

func TestQueueListIdleThreadReturnsEmpty(t *testing.T) {
	gdb, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if err := AutoMigrate(gdb); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	h := NewHandler(gdb, nil)
	th := OpsAgentThread{UserID: 1, Title: "idle"}
	if err := gdb.Create(&th).Error; err != nil {
		t.Fatalf("create thread: %v", err)
	}
	r := isolationRouter(h, 1)
	env := doIsolation(t, r, http.MethodGet, "/opsAgent/threads/1/queue", nil)
	if env.Code != response.CodeOK {
		t.Fatalf("idle queue list code=%d", env.Code)
	}
	raw, _ := json.Marshal(env.Data)
	var data struct {
		Queue []QueueItem `json:"queue"`
	}
	_ = json.Unmarshal(raw, &data)
	if len(data.Queue) != 0 {
		t.Fatalf("idle queue = %+v", data.Queue)
	}
}
