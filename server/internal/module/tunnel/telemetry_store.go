package tunnel

import (
	"context"
	"encoding/json"
	"sync"

	"auroraops/internal/pkg/agentproto"
)

const (
	maxLiveHistory    = 120 // ~4 minutes at 2s cadence
	maxCoarseHistory  = 240 // ~1 hour at 15s cadence
	coarseStepMillis  = 10_000
)

// TelemetryEvent is pushed to subscribed admin WebSocket viewers.
type TelemetryEvent struct {
	Type    string                  `json:"type"` // "profile" | "metrics" | "offline"
	Profile *agentproto.HostProfile `json:"profile,omitempty"`
	Metrics *agentproto.HostMetrics `json:"metrics,omitempty"`
}

// TelemetrySnapshot is returned by GET /admin/opsDevice/telemetry.
type TelemetrySnapshot struct {
	DeviceID    uint64                    `json:"deviceId"`
	Online      bool                      `json:"online"`
	Profile     *agentproto.HostProfile   `json:"profile,omitempty"`
	Latest      *agentproto.HostMetrics   `json:"latest,omitempty"`
	History     []*agentproto.HostMetrics `json:"history"`
	LiveHistory []*agentproto.HostMetrics `json:"liveHistory"`
}

type deviceTelemetryState struct {
	profile     *agentproto.HostProfile
	latest      *agentproto.HostMetrics
	liveHistory []*agentproto.HostMetrics
	history     []*agentproto.HostMetrics
	subscribers map[chan TelemetryEvent]struct{}
}

// TelemetryStore maintains per-device in-memory telemetry profiles, ring buffers, and live fan-out.
type TelemetryStore struct {
	mu      sync.RWMutex
	devices map[uint64]*deviceTelemetryState
	mgr     *Manager
}

func NewTelemetryStore(mgr *Manager) *TelemetryStore {
	return &TelemetryStore{
		devices: make(map[uint64]*deviceTelemetryState),
		mgr:     mgr,
	}
}

func (s *TelemetryStore) getOrCreateLocked(deviceID uint64) *deviceTelemetryState {
	st, ok := s.devices[deviceID]
	if !ok {
		st = &deviceTelemetryState{
			subscribers: make(map[chan TelemetryEvent]struct{}),
		}
		s.devices[deviceID] = st
	}
	return st
}

func (s *TelemetryStore) UpdateProfile(deviceID uint64, prof *agentproto.HostProfile) {
	if prof == nil {
		return
	}
	cp := *prof
	s.mu.Lock()
	st := s.getOrCreateLocked(deviceID)
	st.profile = &cp
	var subs []chan TelemetryEvent
	if len(st.subscribers) > 0 {
		subs = make([]chan TelemetryEvent, 0, len(st.subscribers))
		for ch := range st.subscribers {
			subs = append(subs, ch)
		}
	}
	s.mu.Unlock()

	ev := TelemetryEvent{Type: "profile", Profile: &cp}
	for _, ch := range subs {
		select {
		case ch <- ev:
		default:
		}
	}
}

func (s *TelemetryStore) UpdateMetrics(deviceID uint64, met *agentproto.HostMetrics) {
	if met == nil {
		return
	}
	cp := *met
	s.mu.Lock()
	st := s.getOrCreateLocked(deviceID)
	st.latest = &cp
	st.liveHistory = appendBoundedMetric(st.liveHistory, &cp, maxLiveHistory)
	if len(st.history) == 0 || cp.TS-st.history[len(st.history)-1].TS >= coarseStepMillis {
		st.history = appendBoundedMetric(st.history, &cp, maxCoarseHistory)
	}
	var subs []chan TelemetryEvent
	if len(st.subscribers) > 0 {
		subs = make([]chan TelemetryEvent, 0, len(st.subscribers))
		for ch := range st.subscribers {
			subs = append(subs, ch)
		}
	}
	s.mu.Unlock()

	ev := TelemetryEvent{Type: "metrics", Metrics: &cp}
	for _, ch := range subs {
		select {
		case ch <- ev:
		default:
		}
	}
}

func (s *TelemetryStore) BroadcastOffline(deviceID uint64) {
	s.mu.RLock()
	st := s.devices[deviceID]
	if st == nil {
		s.mu.RUnlock()
		return
	}
	subs := make([]chan TelemetryEvent, 0, len(st.subscribers))
	for ch := range st.subscribers {
		subs = append(subs, ch)
	}
	s.mu.RUnlock()

	ev := TelemetryEvent{Type: "offline"}
	for _, ch := range subs {
		select {
		case ch <- ev:
		default:
		}
	}
}

func (s *TelemetryStore) SubscriberCount(deviceID uint64) int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if st := s.devices[deviceID]; st != nil {
		return len(st.subscribers)
	}
	return 0
}

func (s *TelemetryStore) Subscribe(deviceID uint64) (<-chan TelemetryEvent, func()) {
	ch := make(chan TelemetryEvent, 16)
	s.mu.Lock()
	st := s.getOrCreateLocked(deviceID)
	prevCount := len(st.subscribers)
	st.subscribers[ch] = struct{}{}
	s.mu.Unlock()

	if prevCount == 0 && s.mgr != nil {
		_ = s.mgr.SendFrame(deviceID, agentproto.Frame{
			Type:       agentproto.FrameTelemetrySubscribe,
			IntervalMs: 2000,
		})
	}

	var once sync.Once
	unsub := func() {
		once.Do(func() {
			s.mu.Lock()
			var remaining int
			if st := s.devices[deviceID]; st != nil {
				delete(st.subscribers, ch)
				remaining = len(st.subscribers)
			}
			s.mu.Unlock()
			if remaining == 0 && s.mgr != nil {
				_ = s.mgr.SendFrame(deviceID, agentproto.Frame{
					Type:       agentproto.FrameTelemetrySubscribe,
					IntervalMs: 0,
				})
			}
		})
	}
	return ch, unsub
}

func (s *TelemetryStore) Snapshot(deviceID uint64, online bool) TelemetrySnapshot {
	s.mu.RLock()
	defer s.mu.RUnlock()
	snap := TelemetrySnapshot{
		DeviceID:    deviceID,
		Online:      online,
		History:     []*agentproto.HostMetrics{},
		LiveHistory: []*agentproto.HostMetrics{},
	}
	st := s.devices[deviceID]
	if st == nil {
		return snap
	}
	snap.Profile = st.profile
	snap.Latest = st.latest
	if len(st.history) > 0 {
		snap.History = append([]*agentproto.HostMetrics(nil), st.history...)
	}
	if len(st.liveHistory) > 0 {
		snap.LiveHistory = append([]*agentproto.HostMetrics(nil), st.liveHistory...)
	}
	return snap
}

func (s *TelemetryStore) Summaries(deviceIDs []uint64) map[uint64]*agentproto.MetricsSummary {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make(map[uint64]*agentproto.MetricsSummary)
	if len(deviceIDs) == 0 {
		for id, st := range s.devices {
			if sum := agentproto.SummarizeMetrics(st.latest, st.profile); sum != nil {
				out[id] = sum
			}
		}
		return out
	}
	for _, id := range deviceIDs {
		if st := s.devices[id]; st != nil {
			if sum := agentproto.SummarizeMetrics(st.latest, st.profile); sum != nil {
				out[id] = sum
			}
		}
	}
	return out
}

func (m *Manager) InspectTelemetry(ctx context.Context, deviceID uint64, action string, pid int32) (*agentproto.HostInspectResult, error) {
	resp, err := m.SendRPC(ctx, deviceID, agentproto.Frame{
		Type:   agentproto.FrameTelemetryInspect,
		Action: action,
		PID:    pid,
	})
	if err != nil {
		return nil, err
	}
	if resp.Error != "" {
		return &agentproto.HostInspectResult{Action: action, Error: resp.Error}, nil
	}
	var res agentproto.HostInspectResult
	if len(resp.Payload) > 0 {
		if err := json.Unmarshal(resp.Payload, &res); err != nil {
			return nil, err
		}
	}
	if res.Profile != nil && m.telemetry != nil {
		m.telemetry.UpdateProfile(deviceID, res.Profile)
	}
	return &res, nil
}

func appendBoundedMetric(list []*agentproto.HostMetrics, item *agentproto.HostMetrics, maxLen int) []*agentproto.HostMetrics {
	if len(list) > 0 && list[len(list)-1].TS == item.TS {
		list[len(list)-1] = item
		return list
	}
	if len(list) >= maxLen {
		copy(list, list[len(list)-maxLen+1:])
		list[maxLen-1] = item
		return list[:maxLen]
	}
	return append(list, item)
}
