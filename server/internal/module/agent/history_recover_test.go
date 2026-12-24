package agentmod

import (
	"encoding/json"
	"net/http"
	"testing"

	"auroraops/internal/middleware"
	jwtpkg "auroraops/internal/pkg/jwt"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func setupRecoverEnv(t *testing.T) (*gin.Engine, *gorm.DB, *Handler) {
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
	r.POST("/opsAgent/threads/:id/history/recover", h.RecoverHistory)
	return r, gdb, h
}

func TestRecoverHistoryRestoresBackup(t *testing.T) {
	r, gdb, h := setupRecoverEnv(t)
	th := OpsAgentThread{UserID: 1, Title: "压缩恢复"}
	if err := gdb.Create(&th).Error; err != nil {
		t.Fatalf("create thread: %v", err)
	}
	original := []OpsAgentMessage{
		{ThreadID: th.ID, Role: "user", Content: "原始问题"},
		{ThreadID: th.ID, Role: "assistant", Content: "原始回答", InputTokens: 10, OutputTokens: 5},
	}
	for i := range original {
		if err := gdb.Create(&original[i]).Error; err != nil {
			t.Fatalf("create msg: %v", err)
		}
	}
	raw, _ := json.Marshal(original)
	if err := gdb.Create(&OpsAgentHistoryBackup{ThreadID: th.ID, MessagesJSON: string(raw)}).Error; err != nil {
		t.Fatalf("create backup: %v", err)
	}
	// Simulate destructive compaction: delete originals, insert a summary.
	if err := gdb.Where("thread_id = ?", th.ID).Delete(&OpsAgentMessage{}).Error; err != nil {
		t.Fatalf("delete msgs: %v", err)
	}
	if err := gdb.Create(&OpsAgentMessage{ThreadID: th.ID, Role: "assistant", Content: "摘要"}).Error; err != nil {
		t.Fatalf("summary msg: %v", err)
	}

	env := callJSON(t, r, http.MethodPost, "/opsAgent/threads/1/history/recover", nil)
	if env.Code != response.CodeOK {
		t.Fatalf("recover code=%d msg=%s", env.Code, env.Message)
	}
	var restored []OpsAgentMessage
	if err := gdb.Where("thread_id = ?", th.ID).Order("id asc").Find(&restored).Error; err != nil {
		t.Fatalf("query restored: %v", err)
	}
	if len(restored) != 2 || restored[0].Content != "原始问题" || restored[1].Content != "原始回答" {
		t.Fatalf("restored messages = %+v", restored)
	}
	if restored[1].InputTokens != 10 || restored[1].OutputTokens != 5 {
		t.Fatalf("usage lost in recovery: %+v", restored[1])
	}
	// Backup is preserved for repeated recovery / audit.
	var backups int64
	gdb.Model(&OpsAgentHistoryBackup{}).Where("thread_id = ?", th.ID).Count(&backups)
	if backups != 1 {
		t.Fatalf("backup count = %d", backups)
	}

	// A thread without backup is rejected cleanly.
	plain := OpsAgentThread{UserID: 1, Title: "无备份"}
	if err := gdb.Create(&plain).Error; err != nil {
		t.Fatalf("create plain: %v", err)
	}
	env = callJSON(t, r, http.MethodPost, "/opsAgent/threads/2/history/recover", nil)
	if env.Code != response.CodeBadRequest {
		t.Fatalf("no-backup code=%d", env.Code)
	}
	// Running threads refuse recovery.
	h.runs[th.ID] = newActiveRun(1, th.ID, "auto", func() {})
	env = callJSON(t, r, http.MethodPost, "/opsAgent/threads/1/history/recover", nil)
	if env.Code != response.CodeBadRequest {
		t.Fatalf("running recover code=%d", env.Code)
	}
}
