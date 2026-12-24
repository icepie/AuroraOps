package agentmod

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"auroraops/internal/module/ops"
)

func TestAlwaysApprovalResolvesPendingRequestsAndReplays(t *testing.T) {
	run := newActiveRun(1, 7, "ask", func() {})
	first := run.registerApproval("first", map[string]string{"id": "first"})
	second := run.registerApproval("second", map[string]string{"id": "second"})
	if first == nil || second == nil {
		t.Fatal("ask mode must register approval requests")
	}
	if !run.resolveApproval("first", "always") {
		t.Fatal("expected first approval to resolve")
	}
	if got := <-first; got != "always" {
		t.Fatalf("first decision = %q, want always", got)
	}
	if got := <-second; got != "always" {
		t.Fatalf("pending decision = %q, want always", got)
	}
	if run.getPermMode() != "auto" {
		t.Fatalf("permission mode = %q, want auto", run.getPermMode())
	}
	if next := run.registerApproval("third", map[string]string{"id": "third"}); next != nil {
		t.Fatal("future approvals must be bypassed after allow-all decision")
	}

	events, _, _ := run.readFrom(0)
	var resolved int
	for _, event := range events {
		if event.Event != "approval_resolved" {
			continue
		}
		var data struct {
			ID       string `json:"id"`
			Decision string `json:"decision"`
		}
		if err := json.Unmarshal(event.Data, &data); err != nil {
			t.Fatalf("decode approval resolution: %v", err)
		}
		if data.Decision != "always" {
			t.Fatalf("replayed decision = %q, want always", data.Decision)
		}
		resolved++
	}
	if resolved != 2 {
		t.Fatalf("replayed %d resolution events, want 2", resolved)
	}
}

func TestChatContinuesAfterClientDisconnectAndLiveReplays(t *testing.T) {
	r, gdb := setupTestEnv(t)
	gdb.Create(&ops.OpsDevice{Name: "TestNode-01", Hostname: "node01", IP: "10.0.0.5", OsName: "Linux"})

	release := make(chan struct{})
	var releaseOnce sync.Once
	mockLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		flusher, _ := w.(http.Flusher)
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"第一段\"}}]}\n\n")
		if flusher != nil {
			flusher.Flush()
		}
		<-release
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"第二段\"},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":12,\"completion_tokens\":8}}\n\n")
		fmt.Fprint(w, "data: [DONE]\n\n")
		if flusher != nil {
			flusher.Flush()
		}
	}))
	defer mockLLM.Close()

	saveReq := httptest.NewRequest(http.MethodPost, "/opsAgent/config", bytes.NewBufferString(fmt.Sprintf(
		`{"enabled":true,"api":"openai-completions","baseUrl":%q,"apiKey":"sk-test","model":"mock-gpt"}`,
		mockLLM.URL,
	)))
	saveReq.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, saveReq)

	createReq := httptest.NewRequest(http.MethodPost, "/opsAgent/threads", bytes.NewBufferString(`{"title":"新对话"}`))
	createReq.Header.Set("Content-Type", "application/json")
	w = httptest.NewRecorder()
	r.ServeHTTP(w, createReq)
	var thResp struct {
		Data OpsAgentThread `json:"data"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &thResp)
	if thResp.Data.ID == 0 {
		t.Fatalf("failed to create thread: %s", w.Body.String())
	}
	threadID := thResp.Data.ID

	srv := httptest.NewServer(r)
	defer srv.Close()

	// Start a chat, read the first delta, then drop the client connection.
	chatCtx, cancelChat := context.WithCancel(context.Background())
	req, _ := http.NewRequestWithContext(chatCtx, http.MethodPost,
		fmt.Sprintf("%s/opsAgent/threads/%d/chat", srv.URL, threadID),
		bytes.NewBufferString(`{"message":"测试后台执行"}`))
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("chat request: %v", err)
	}
	sc := bufio.NewScanner(resp.Body)
	sawDelta := false
	for sc.Scan() {
		if strings.Contains(sc.Text(), "第一段") {
			sawDelta = true
			break
		}
	}
	if !sawDelta {
		t.Fatalf("did not observe first delta before disconnect")
	}
	cancelChat()
	_ = resp.Body.Close()

	// Wait until the server still owns the run, then attach Live to replay.
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		liveReq, _ := http.NewRequest(http.MethodGet, fmt.Sprintf("%s/opsAgent/threads/%d/live", srv.URL, threadID), nil)
		liveResp, err := http.DefaultClient.Do(liveReq)
		if err != nil {
			t.Fatalf("live request: %v", err)
		}
		if liveResp.StatusCode == http.StatusNoContent {
			_ = liveResp.Body.Close()
			continue
		}
		liveSc := bufio.NewScanner(liveResp.Body)
		replayed := false
		liveDone := make(chan struct{})
		go func() {
			defer close(liveDone)
			releaseOnce.Do(func() { close(release) })
		}()
		for liveSc.Scan() {
			line := liveSc.Text()
			if strings.Contains(line, "user_message") || strings.Contains(line, "测试后台执行") || strings.Contains(line, "第一段") {
				replayed = true
			}
			if strings.Contains(line, "event: done") {
				break
			}
		}
		_ = liveResp.Body.Close()
		<-liveDone
		if !replayed {
			t.Fatalf("live stream did not replay events from turn start")
		}
		break
	}

	// Verify the completed turn was persisted despite the disconnect.
	deadline = time.Now().Add(3 * time.Second)
	for {
		var msgs []OpsAgentMessage
		if err := gdb.Where("thread_id = ?", threadID).Order("id asc").Find(&msgs).Error; err == nil && len(msgs) == 2 {
			if msgs[1].Content != "第一段第二段" {
				t.Fatalf("unexpected assistant content: %q", msgs[1].Content)
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("timed out waiting for background run persistence")
		}
		time.Sleep(20 * time.Millisecond)
	}
}
