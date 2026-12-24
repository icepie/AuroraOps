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

func TestListSubagentsEndpoint(t *testing.T) {
	gin.SetMode(gin.TestMode)
	gdb, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if err := AutoMigrate(gdb); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	h := NewHandler(gdb, nil)
	th := OpsAgentThread{UserID: 1, Title: "子代理记录"}
	if err := gdb.Create(&th).Error; err != nil {
		t.Fatalf("create thread: %v", err)
	}
	rows := []OpsAgentSubagentRun{
		{RunID: "run-1", ThreadID: th.ID, Task: "第一", ToolsJSON: `["read_file"]`, Ok: true, Result: "结果1"},
		{RunID: "run-2", ThreadID: th.ID, Task: "第二", ToolsJSON: `["grep","glob"]`, Ok: false, ErrorText: "失败2"},
	}
	for i := range rows {
		if err := gdb.Create(&rows[i]).Error; err != nil {
			t.Fatalf("create run: %v", err)
		}
	}
	r := gin.New()
	r.Use(func(c *gin.Context) {
		middleware.SetClaims(c, &jwtpkg.Claims{UserID: 1, Username: "u", RoleKey: "super"})
		c.Next()
	})
	r.GET("/opsAgent/threads/:id/subagents", h.ListSubagents)
	env := callJSON(t, r, http.MethodGet, "/opsAgent/threads/1/subagents", nil)
	if env.Code != response.CodeOK {
		t.Fatalf("list code=%d msg=%s", env.Code, env.Message)
	}
	raw, _ := json.Marshal(env.Data)
	var data struct {
		List []struct {
			ID     string   `json:"id"`
			Task   string   `json:"task"`
			Tools  []string `json:"tools"`
			Ok     bool     `json:"ok"`
			Result string   `json:"result"`
			Error  string   `json:"error"`
		} `json:"list"`
	}
	if err := json.Unmarshal(raw, &data); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(data.List) != 2 || data.List[0].ID != "run-2" || data.List[1].ID != "run-1" {
		t.Fatalf("list order = %+v", data.List)
	}
	if len(data.List[0].Tools) != 2 || data.List[0].Error != "失败2" || data.List[1].Result != "结果1" {
		t.Fatalf("list payload = %+v", data.List)
	}
}

func TestListSubagentsForeignThreadForbidden(t *testing.T) {
	gdb, _ := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	_ = AutoMigrate(gdb)
	h := NewHandler(gdb, nil)
	th := OpsAgentThread{UserID: 2, Title: "别人的"}
	gdb.Create(&th)
	r := gin.New()
	r.Use(func(c *gin.Context) {
		middleware.SetClaims(c, &jwtpkg.Claims{UserID: 1, Username: "u", RoleKey: "super"})
		c.Next()
	})
	r.GET("/opsAgent/threads/:id/subagents", h.ListSubagents)
	env := callJSON(t, r, http.MethodGet, "/opsAgent/threads/1/subagents", nil)
	if env.Code != response.CodeForbidden {
		t.Fatalf("foreign list code=%d", env.Code)
	}
}
