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

func TestActiveRunQueueOperations(t *testing.T) {
	run := newActiveRun(1, 1, "ask", func() {})
	a := run.enqueueSteering("第一条")
	b := run.enqueueSteering("第二条")
	c := run.enqueueSteering("第三条")

	queue := run.Queue()
	if len(queue) != 3 || queue[0].ID != a.ID || queue[2].ID != c.ID {
		t.Fatalf("unexpected queue: %+v", queue)
	}
	if !run.updateQueued(b.ID, "改过的第二条") || run.Queue()[1].Text != "改过的第二条" {
		t.Fatalf("update failed: %+v", run.Queue())
	}
	if !run.promoteQueued(c.ID) || run.Queue()[0].ID != c.ID {
		t.Fatalf("promote failed: %+v", run.Queue())
	}
	if run.reorderQueue([]string{a.ID, b.ID}) {
		t.Fatal("reorder must reject a non-permutation")
	}
	if !run.reorderQueue([]string{b.ID, a.ID, c.ID}) {
		t.Fatal("reorder rejected valid permutation")
	}
	if q := run.Queue(); q[0].ID != b.ID || q[1].ID != a.ID || q[2].ID != c.ID {
		t.Fatalf("unexpected order after reorder: %+v", q)
	}
	if !run.removeQueued(a.ID) || len(run.Queue()) != 2 {
		t.Fatalf("remove failed: %+v", run.Queue())
	}
	if run.removeQueued(a.ID) {
		t.Fatal("removing twice should fail")
	}

	// takeSteering consumes from the front and publishes the new queue.
	msg := run.takeSteering()
	if msg == nil || msg.Content != "改过的第二条" || len(run.Queue()) != 1 {
		t.Fatalf("takeSteering = %+v, queue = %+v", msg, run.Queue())
	}
	found := false
	for _, ev := range run.events {
		if ev.Event == "queue" {
			found = true
		}
	}
	if !found {
		t.Fatal("queue mutations must publish queue events")
	}
}

func TestSteerAndQueueEndpoints(t *testing.T) {
	gin.SetMode(gin.TestMode)
	gdb, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if err := AutoMigrate(gdb); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	h := NewHandler(gdb, nil)
	thread := OpsAgentThread{UserID: 1, Title: "队列测试"}
	if err := gdb.Create(&thread).Error; err != nil {
		t.Fatalf("create thread: %v", err)
	}
	h.runs[thread.ID] = newActiveRun(1, thread.ID, "auto", func() {})

	r := gin.New()
	r.Use(func(c *gin.Context) {
		middleware.SetClaims(c, &jwtpkg.Claims{UserID: 1, Username: "admin", RoleKey: "super"})
		c.Next()
	})
	r.POST("/opsAgent/threads/:id/steer", h.Steer)
	r.GET("/opsAgent/threads/:id/queue", h.QueueList)
	r.POST("/opsAgent/threads/:id/queue/update", h.QueueUpdate)
	r.POST("/opsAgent/threads/:id/queue/remove", h.QueueRemove)
	r.POST("/opsAgent/threads/:id/queue/promote", h.QueuePromote)
	r.POST("/opsAgent/threads/:id/queue/reorder", h.QueueReorder)

	call := func(method, path string, body any) response.Envelope {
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
	queueOf := func(env response.Envelope) []QueueItem {
		t.Helper()
		raw, _ := json.Marshal(env.Data)
		var data struct {
			Queue []QueueItem `json:"queue"`
		}
		_ = json.Unmarshal(raw, &data)
		return data.Queue
	}

	base := "/opsAgent/threads/1"
	env := call(http.MethodPost, base+"/steer", map[string]string{"message": "先看磁盘"})
	if env.Code != response.CodeOK || len(queueOf(env)) != 1 {
		t.Fatalf("steer: %+v", env)
	}
	env = call(http.MethodPost, base+"/steer", map[string]string{"message": "再看内存"})
	q := queueOf(env)
	if len(q) != 2 {
		t.Fatalf("steer 2 queue = %+v", q)
	}
	first, second := q[0], q[1]

	env = call(http.MethodPost, base+"/queue/update", map[string]string{"id": second.ID, "text": " "})
	if env.Code != response.CodeBadRequest {
		t.Fatalf("empty update code = %d", env.Code)
	}
	env = call(http.MethodPost, base+"/queue/update", map[string]string{"id": second.ID, "text": "再看内存和进程"})
	if env.Code != response.CodeOK || queueOf(env)[1].Text != "再看内存和进程" {
		t.Fatalf("update: %+v", env)
	}
	env = call(http.MethodPost, base+"/queue/promote", map[string]string{"id": second.ID})
	if env.Code != response.CodeOK || queueOf(env)[0].ID != second.ID {
		t.Fatalf("promote: %+v", env)
	}
	env = call(http.MethodPost, base+"/queue/reorder", map[string][]string{"ids": {first.ID, second.ID}})
	if env.Code != response.CodeOK || queueOf(env)[0].ID != first.ID {
		t.Fatalf("reorder: %+v", env)
	}
	env = call(http.MethodGet, base+"/queue", nil)
	if env.Code != response.CodeOK || len(queueOf(env)) != 2 {
		t.Fatalf("list: %+v", env)
	}
	env = call(http.MethodPost, base+"/queue/remove", map[string]string{"id": first.ID})
	if env.Code != response.CodeOK || len(queueOf(env)) != 1 {
		t.Fatalf("remove: %+v", env)
	}
	env = call(http.MethodPost, base+"/queue/remove", map[string]string{"id": first.ID})
	if env.Code != response.CodeNotFound {
		t.Fatalf("remove missing code = %d", env.Code)
	}
}
