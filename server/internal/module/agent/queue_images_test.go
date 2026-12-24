package agentmod

import (
	"encoding/json"
	"net/http"
	"testing"

	"auroraops/internal/middleware"
	"auroraops/internal/pkg/agent"
	jwtpkg "auroraops/internal/pkg/jwt"
	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func TestSteerWithImagesQueuesAndConsumes(t *testing.T) {
	run := newActiveRun(1, 1, "ask", func() {})
	img := agent.MessageImage{Name: "shot.png", Mime: "image/png", Data: "aGVsbG8="}
	item := run.enqueueSteering("看这张图", img)
	if len(item.Images) != 1 || item.Images[0].Name != "shot.png" {
		t.Fatalf("enqueue returned %+v", item)
	}
	q := run.Queue()
	if len(q) != 1 || len(q[0].Images) != 1 || q[0].Images[0].Data != "aGVsbG8=" {
		t.Fatalf("queue snapshot = %+v", q)
	}
	msg := run.takeSteering()
	if msg == nil || msg.Content != "看这张图" || len(msg.Images) != 1 || msg.Images[0].Mime != "image/png" {
		t.Fatalf("taken message = %+v", msg)
	}
	if len(run.Queue()) != 0 {
		t.Fatalf("queue not drained: %+v", run.Queue())
	}
}

func TestSteerEndpointImageValidation(t *testing.T) {
	gin.SetMode(gin.TestMode)
	gdb, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if err := AutoMigrate(gdb); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	h := NewHandler(gdb, nil)
	th := OpsAgentThread{UserID: 1, Title: "图片引导"}
	if err := gdb.Create(&th).Error; err != nil {
		t.Fatalf("create thread: %v", err)
	}
	h.runs[th.ID] = newActiveRun(1, th.ID, "auto", func() {})
	r := gin.New()
	r.Use(func(c *gin.Context) {
		middleware.SetClaims(c, &jwtpkg.Claims{UserID: 1, Username: "u", RoleKey: "super"})
		c.Next()
	})
	r.POST("/opsAgent/threads/:id/steer", h.Steer)

	call := func(body any) response.Envelope {
		t.Helper()
		return doIsolation(t, r, http.MethodPost, "/opsAgent/threads/1/steer", body)
	}
	img := map[string]string{"name": "a.png", "mime": "image/png", "data": "aGVsbG8="}

	// Image-only steering is accepted.
	env := call(map[string]any{"images": []any{img}})
	if env.Code != response.CodeOK {
		t.Fatalf("image-only steer code=%d msg=%s", env.Code, env.Message)
	}
	raw, _ := json.Marshal(env.Data)
	var data struct {
		Queue []QueueItem `json:"queue"`
	}
	_ = json.Unmarshal(raw, &data)
	if len(data.Queue) != 1 || data.Queue[0].Text != "" || len(data.Queue[0].Images) != 1 {
		t.Fatalf("queue after image steer = %+v", data.Queue)
	}
	// Both empty is rejected.
	if env := call(map[string]any{"message": "  "}); env.Code != response.CodeBadRequest {
		t.Fatalf("empty steer code=%d", env.Code)
	}
	// Non-image mime is rejected.
	bad := map[string]string{"name": "x.sh", "mime": "text/plain", "data": "aGVsbG8="}
	if env := call(map[string]any{"message": "x", "images": []any{bad}}); env.Code != response.CodeBadRequest {
		t.Fatalf("non-image code=%d", env.Code)
	}
	// More than 4 images is rejected.
	many := make([]any, 0, 5)
	for i := 0; i < 5; i++ {
		many = append(many, img)
	}
	if env := call(map[string]any{"message": "x", "images": many}); env.Code != response.CodeBadRequest {
		t.Fatalf("too many images code=%d", env.Code)
	}
	if got := h.runs[th.ID].Queue(); len(got) != 1 {
		t.Fatalf("rejected requests mutated queue: %+v", got)
	}
}
