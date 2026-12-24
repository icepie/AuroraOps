package agentmod

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"sync"
	"time"

	"auroraops/internal/pkg/agent"
)

type runEvent struct {
	Event string
	Data  []byte
}

type activeRun struct {
	mu        sync.Mutex
	userID    int64
	threadID  uint64
	cancel    context.CancelFunc
	permMode  string // "auto" | "ask" | "ask_all"
	approvals map[string]chan string
	asks      map[string]chan string
	steering  []agent.Message
	events    []runEvent
	notify    chan struct{}
	done      bool
	startedAt time.Time
	endedAt   time.Time
	usage     agent.Usage
	errText   string
}

func newActiveRun(userID int64, threadID uint64, permMode string, cancel context.CancelFunc) *activeRun {
	if permMode != "auto" && permMode != "ask_all" {
		permMode = "ask"
	}
	return &activeRun{
		userID:    userID,
		threadID:  threadID,
		cancel:    cancel,
		permMode:  permMode,
		approvals: make(map[string]chan string),
		asks:      make(map[string]chan string),
		notify:    make(chan struct{}),
		startedAt: time.Now(),
	}
}

// publish appends an SSE frame to the run replay buffer and wakes every
// attached subscriber. Execution is independent of any HTTP connection.
func (r *activeRun) publish(event string, data any) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.publishLocked(event, data)
}

func (r *activeRun) publishLocked(event string, data any) {
	raw, err := json.Marshal(data)
	if err != nil {
		raw = []byte("{}")
	}
	r.events = append(r.events, runEvent{Event: event, Data: raw})
	close(r.notify)
	r.notify = make(chan struct{})
}

// finish marks the run settled so subscribers drain the last frames and exit.
func (r *activeRun) finish(errText string, usage agent.Usage) {
	r.mu.Lock()
	r.done = true
	r.endedAt = time.Now()
	r.errText = errText
	r.usage = usage
	if r.notify != nil {
		close(r.notify)
		r.notify = make(chan struct{})
	}
	r.mu.Unlock()
}

func (r *activeRun) isDone() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.done
}

// readFrom returns buffered frames at/after index plus the notification
// channel to wait on for new frames and whether the run settled.
func (r *activeRun) readFrom(index int) (events []runEvent, notify <-chan struct{}, done bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if index < len(r.events) {
		events = append([]runEvent(nil), r.events[index:]...)
	}
	return events, r.notify, r.done
}

func newInteractionID() string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

func (r *activeRun) getPermMode() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.permMode
}

func (r *activeRun) enqueueSteering(text string) {
	r.mu.Lock()
	r.steering = append(r.steering, agent.Message{
		MessageID: agent.NewMessageID(),
		Role:      "user",
		Content:   text,
	})
	r.mu.Unlock()
}

func (r *activeRun) takeSteering() *agent.Message {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.steering) == 0 {
		return nil
	}
	msg := r.steering[0]
	r.steering = r.steering[1:]
	return &msg
}

func (r *activeRun) registerApproval(id string, event any) chan string {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.permMode == "auto" {
		return nil
	}
	ch := make(chan string, 1)
	r.approvals[id] = ch
	r.publishLocked("approval_request", event)
	return ch
}

func (r *activeRun) resolveApproval(id, decision string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, ok := r.approvals[id]; !ok {
		return false
	}
	if decision == "always" {
		r.permMode = "auto"
	}
	for pendingID, ch := range r.approvals {
		if pendingID != id && decision != "always" {
			continue
		}
		delete(r.approvals, pendingID)
		r.publishLocked("approval_resolved", map[string]string{"id": pendingID, "decision": decision})
		ch <- decision
	}
	return true
}

func (r *activeRun) clearApproval(id string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, ok := r.approvals[id]; ok {
		delete(r.approvals, id)
		r.publishLocked("approval_resolved", map[string]string{"id": id, "decision": "expired"})
	}
}

func (r *activeRun) registerAsk(id string, event any) chan string {
	ch := make(chan string, 1)
	r.mu.Lock()
	defer r.mu.Unlock()
	r.asks[id] = ch
	r.publishLocked("ask_request", event)
	return ch
}

func (r *activeRun) resolveAsk(id, answer string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	ch, ok := r.asks[id]
	if !ok {
		return false
	}
	delete(r.asks, id)
	r.publishLocked("ask_resolved", map[string]string{"id": id, "answer": answer})
	ch <- answer
	return true
}

func (r *activeRun) clearAsk(id string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, ok := r.asks[id]; ok {
		delete(r.asks, id)
		r.publishLocked("ask_resolved", map[string]string{"id": id, "answer": ""})
	}
}

func (r *activeRun) status() (running, waiting bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return !r.done, !r.done && (len(r.approvals) > 0 || len(r.asks) > 0)
}
