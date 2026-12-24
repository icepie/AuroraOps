package agentmod

import (
	"net/http"
	"testing"

	"auroraops/internal/middleware"
	jwtpkg "auroraops/internal/pkg/jwt"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func TestSubagentCancelAndSteerRuntime(t *testing.T) {
	run := newActiveRun(1, 1, "auto", func() {})
	cancelled := false
	run.registerSubagent("s1", func() { cancelled = true })
	if !run.steerSubagent("s1", "再看一下日志") {
		t.Fatal("steer for live subagent must queue")
	}
	if run.steerSubagent("missing", "x") {
		t.Fatal("steer for unknown subagent must fail")
	}
	msg := run.takeSubagentSteering("s1")
	if msg == nil || msg.Content != "再看一下日志" || msg.Role != "user" {
		t.Fatalf("taken guidance = %+v", msg)
	}
	if run.takeSubagentSteering("s1") != nil {
		t.Fatal("queue should be empty")
	}
	if !run.cancelSubagent("s1") || !cancelled {
		t.Fatal("cancel did not invoke the cancel func")
	}
	if run.cancelSubagent("missing") {
		t.Fatal("cancel for unknown subagent must fail")
	}
	run.unregisterSubagent("s1")
	if run.cancelSubagent("s1") {
		t.Fatal("unregistered subagent must be gone")
	}
	if run.steerSubagent("s1", "late") {
		t.Fatal("unregistered subagent must reject guidance")
	}
}

func TestSubagentControlEndpoints(t *testing.T) {
	gin.SetMode(gin.TestMode)
	gdb, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if err := AutoMigrate(gdb); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	h := NewHandler(gdb, nil)
	th := OpsAgentThread{UserID: 1, Title: "子代理控制"}
	if err := gdb.Create(&th).Error; err != nil {
		t.Fatalf("create thread: %v", err)
	}
	run := newActiveRun(1, th.ID, "auto", func() {})
	h.runs[th.ID] = run
	cancelled := false
	run.registerSubagent("sub-1", func() { cancelled = true })

	r := gin.New()
	r.Use(func(c *gin.Context) {
		middleware.SetClaims(c, &jwtpkg.Claims{UserID: 1, Username: "u", RoleKey: "super"})
		c.Next()
	})
	r.POST("/opsAgent/threads/:id/subagent/cancel", h.CancelSubagent)
	r.POST("/opsAgent/threads/:id/subagent/steer", h.SteerSubagent)

	env := callJSON(t, r, http.MethodPost, "/opsAgent/threads/1/subagent/steer", map[string]string{"id": "sub-1", "message": " 更新一下 "})
	if env.Code != response.CodeOK {
		t.Fatalf("steer code=%d msg=%s", env.Code, env.Message)
	}
	if msg := run.takeSubagentSteering("sub-1"); msg == nil || msg.Content != "更新一下" {
		t.Fatalf("queued guidance = %+v", msg)
	}
	if env := callJSON(t, r, http.MethodPost, "/opsAgent/threads/1/subagent/steer", map[string]string{"id": "sub-1", "message": "  "}); env.Code != response.CodeBadRequest {
		t.Fatalf("Blank steer code=%d", env.Code)
	}
	if env := callJSON(t, r, http.MethodPost, "/opsAgent/threads/1/subagent/steer", map[string]string{"id": "nope", "message": "x"}); env.Code != response.CodeNotFound {
		t.Fatalf("unknown steer code=%d", env.Code)
	}
	if env := callJSON(t, r, http.MethodPost, "/opsAgent/threads/1/subagent/cancel", map[string]string{"id": "sub-1"}); env.Code != response.CodeOK || !cancelled {
		t.Fatalf("cancel code=%d cancelled=%v", env.Code, cancelled)
	}
	if env := callJSON(t, r, http.MethodPost, "/opsAgent/threads/1/subagent/cancel", map[string]string{"id": "nope"}); env.Code != response.CodeNotFound {
		t.Fatalf("unknown cancel code=%d", env.Code)
	}
}
