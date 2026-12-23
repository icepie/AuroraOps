package agentmod

import (
	"fmt"
	"net/http"

	"github.com/gin-gonic/gin"
)

// serveRunStream attaches one HTTP response to a server-owned run. It replays
// the run's buffered frames from the beginning and then follows new frames.
// Closing the HTTP connection only drops this subscriber; the run continues in
// its own goroutine and can be reattached through Live.
func serveRunStream(c *gin.Context, run *activeRun) {
	w := c.Writer
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	flusher, _ := w.(http.Flusher)

	index := 0
	for {
		events, notify, done := run.readFrom(index)
		for _, ev := range events {
			fmt.Fprintf(w, "event: %s\ndata: %s\n\n", ev.Event, ev.Data)
			index++
		}
		if flusher != nil {
			flusher.Flush()
		}
		if done {
			return
		}
		select {
		case <-notify:
		case <-c.Request.Context().Done():
			return
		}
	}
}

// Live attaches the caller to the thread's currently running turn, replaying
// its buffered events first. Returns 204 when no turn is active.
// GET /admin/opsAgent/threads/:id/live
func (h *Handler) Live(c *gin.Context) {
	thread, ok := h.loadOwnedThread(c)
	if !ok {
		return
	}
	h.runMu.Lock()
	run := h.runs[thread.ID]
	h.runMu.Unlock()
	if run == nil || run.isDone() {
		c.Status(http.StatusNoContent)
		return
	}
	serveRunStream(c, run)
}
