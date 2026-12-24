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

func setupResetEnv(t *testing.T) (*gin.Engine, *gorm.DB, *Handler) {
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
		middleware.SetClaims(c, &jwtpkg.Claims{UserID: 1, Username: "u", RoleKey: "super"})
		c.Next()
	})
	r.POST("/opsAgent/threads/:id/reset", h.ResetThread)
	return r, gdb, h
}

func TestResetThreadClearsContextKeepsThread(t *testing.T) {
	r, gdb, h := setupResetEnv(t)
	th := OpsAgentThread{UserID: 1, Title: "保留线程", Model: "m-1", DeviceID: 7, InputTokens: 120, OutputTokens: 30}
	if err := gdb.Create(&th).Error; err != nil {
		t.Fatalf("create thread: %v", err)
	}
	for _, m := range []OpsAgentMessage{
		{ThreadID: th.ID, Role: "user", Content: "q"},
		{ThreadID: th.ID, Role: "assistant", Content: "a"},
	} {
		if err := gdb.Create(&m).Error; err != nil {
			t.Fatalf("create message: %v", err)
		}
	}

	env := callJSON(t, r, http.MethodPost, "/opsAgent/threads/1/reset", nil)
	if env.Code != response.CodeOK {
		t.Fatalf("reset code=%d msg=%s", env.Code, env.Message)
	}
	var count int64
	gdb.Model(&OpsAgentMessage{}).Where("thread_id = ?", th.ID).Count(&count)
	if count != 0 {
		t.Fatalf("messages remaining after reset: %d", count)
	}
	var reloaded OpsAgentThread
	if err := gdb.First(&reloaded, th.ID).Error; err != nil {
		t.Fatalf("reload thread: %v", err)
	}
	if reloaded.Title != "保留线程" || reloaded.Model != "m-1" || reloaded.DeviceID != 7 {
		t.Fatalf("reset mutated thread metadata: %+v", reloaded)
	}
	if reloaded.InputTokens != 0 || reloaded.OutputTokens != 0 {
		t.Fatalf("token counters not reset: %+v", reloaded)
	}

	// Running threads refuse reset.
	h.runs[th.ID] = newActiveRun(1, th.ID, "auto", func() {})
	env = callJSON(t, r, http.MethodPost, "/opsAgent/threads/1/reset", nil)
	if env.Code != response.CodeBadRequest {
		t.Fatalf("running reset code=%d", env.Code)
	}
}
