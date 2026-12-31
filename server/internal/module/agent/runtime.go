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

// QueueItem is one mid-turn guidance message waiting for the next settled
// boundary. IDs are stable across updates/reorders so the UI can address one
// entry without racing the consumer.
type QueueItem struct {
	ID     string               `json:"id"`
	Text   string               `json:"text"`
	Images []agent.MessageImage `json:"images,omitempty"`
}

type queuedGuidance struct {
	ID     string
	Text   string
	Images []agent.MessageImage
}

type activeRun struct {
	mu        sync.Mutex
	userID    int64
	threadID  uint64
	cancel    context.CancelFunc
	permMode  string // "auto" | "ask" | "ask_all"
	approvals map[string]chan string
	asks      map[string]chan string
	steering  []queuedGuidance
	/* Live subagents spawned by this run: cancel handles + guidance queues. */
	subagents     map[string]context.CancelFunc
	subagentSteer map[string][]string
	events        []runEvent
	notify        chan struct{}
	paused        bool
	pauseCh       chan struct{}
	done          bool
	startedAt     time.Time
	endedAt       time.Time
	usage         agent.Usage
	errText       string
}

func newActiveRun(userID int64, threadID uint64, permMode string, cancel context.CancelFunc) *activeRun {
	if permMode != "auto" && permMode != "ask_all" {
		permMode = "ask"
	}
	return &activeRun{
		userID:        userID,
		threadID:      threadID,
		cancel:        cancel,
		permMode:      permMode,
		approvals:     make(map[string]chan string),
		asks:          make(map[string]chan string),
		subagents:     make(map[string]context.CancelFunc),
		subagentSteer: make(map[string][]string),
		notify:        make(chan struct{}),
		startedAt:     time.Now(),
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
	if r.paused && r.pauseCh != nil {
		close(r.pauseCh)
		r.pauseCh = nil
		r.paused = false
	}
	if r.notify != nil {
		close(r.notify)
		r.notify = make(chan struct{})
	}
	r.mu.Unlock()
}

// Pause suspends the run at its next model or tool boundary until Resume or
// cancellation. Returns true when the run transitioned into the paused state.
func (r *activeRun) Pause() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.done || r.paused {
		return false
	}
	r.paused = true
	r.pauseCh = make(chan struct{})
	r.publishLocked("run_paused", map[string]any{"paused": true})
	return true
}

// Resume wakes a paused run. Returns true when the run was paused.
func (r *activeRun) Resume() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.paused {
		return false
	}
	r.paused = false
	if r.pauseCh != nil {
		close(r.pauseCh)
		r.pauseCh = nil
	}
	r.publishLocked("run_resumed", map[string]any{"paused": false})
	return true
}

func (r *activeRun) IsPaused() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.paused
}

// waitIfPaused blocks while the run is paused, unblocking on Resume, finish, or ctx.Done.
func (r *activeRun) waitIfPaused(ctx context.Context) error {
	for {
		r.mu.Lock()
		if !r.paused || r.done || r.pauseCh == nil {
			r.mu.Unlock()
			return ctx.Err()
		}
		ch := r.pauseCh
		r.mu.Unlock()
		select {
		case <-ch:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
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

func (r *activeRun) enqueueSteering(text string, images ...agent.MessageImage) QueueItem {
	r.mu.Lock()
	defer r.mu.Unlock()
	var imgs []agent.MessageImage
	if len(images) > 0 {
		imgs = append([]agent.MessageImage(nil), images...)
	}
	item := queuedGuidance{ID: newInteractionID(), Text: text, Images: imgs}
	r.steering = append(r.steering, item)
	r.publishLocked("queue", map[string]any{"items": r.queueItemsLocked()})
	return QueueItem{ID: item.ID, Text: item.Text, Images: imgs}
}

func (r *activeRun) queueItemsLocked() []QueueItem {
	items := make([]QueueItem, 0, len(r.steering))
	for _, item := range r.steering {
		var imgs []agent.MessageImage
		if len(item.Images) > 0 {
			imgs = append([]agent.MessageImage(nil), item.Images...)
		}
		items = append(items, QueueItem{ID: item.ID, Text: item.Text, Images: imgs})
	}
	return items
}

// Queue returns a snapshot of pending guidance in consume order.
func (r *activeRun) Queue() []QueueItem {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.queueItemsLocked()
}

func (r *activeRun) publishQueueLocked() {
	r.publishLocked("queue", map[string]any{"items": r.queueItemsLocked()})
}

func (r *activeRun) takeSteering() *agent.Message {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.steering) == 0 {
		return nil
	}
	item := r.steering[0]
	r.steering = r.steering[1:]
	r.publishQueueLocked()
	msg := &agent.Message{
		MessageID: agent.NewMessageID(),
		Role:      "user",
		Content:   item.Text,
	}
	if len(item.Images) > 0 {
		msg.Images = append([]agent.MessageImage(nil), item.Images...)
	}
	return msg
}

// removeQueued drops a pending item. Returns false when the ID is unknown
// (already consumed or never queued).
func (r *activeRun) removeQueued(id string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	for i, item := range r.steering {
		if item.ID == id {
			r.steering = append(r.steering[:i], r.steering[i+1:]...)
			r.publishQueueLocked()
			return true
		}
	}
	return false
}

func (r *activeRun) updateQueued(id, text string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	for i := range r.steering {
		if r.steering[i].ID == id {
			r.steering[i].Text = text
			r.publishQueueLocked()
			return true
		}
	}
	return false
}

// promoteQueued moves an item to the front so it is used as guidance first.
func (r *activeRun) promoteQueued(id string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	for i := range r.steering {
		if r.steering[i].ID == id {
			item := r.steering[i]
			r.steering = append([]queuedGuidance{item}, append(append([]queuedGuidance{}, r.steering[:i]...), r.steering[i+1:]...)...)
			r.publishQueueLocked()
			return true
		}
	}
	return false
}

// reorderQueue replaces the pending order when ids is a permutation of the
// current queue; otherwise it leaves the queue untouched.
func (r *activeRun) reorderQueue(ids []string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(ids) != len(r.steering) {
		return false
	}
	byID := make(map[string]queuedGuidance, len(r.steering))
	for _, item := range r.steering {
		byID[item.ID] = item
	}
	next := make([]queuedGuidance, 0, len(ids))
	seen := make(map[string]bool, len(ids))
	for _, id := range ids {
		item, ok := byID[id]
		if !ok || seen[id] {
			return false
		}
		seen[id] = true
		next = append(next, item)
	}
	r.steering = next
	r.publishQueueLocked()
	return true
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
