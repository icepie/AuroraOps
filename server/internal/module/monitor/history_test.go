package monitor

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

func ptr[T any](value T) *T { return &value }

func TestRateUsesActualElapsedTimeAndLeavesResetUnavailable(t *testing.T) {
	start := time.Now()
	left := metricSnapshot{at: start, cpuSeconds: ptr(2.0), rx: ptr(uint64(17)), tx: ptr(uint64(5))}
	first := sample(metricSnapshot{}, left)
	if first.CPUPercent != nil || first.ReceivedBytesPerSecond != nil || first.SentBytesPerSecond != nil {
		t.Fatal("first rate is not known")
	}
	right := metricSnapshot{at: start.Add(8 * time.Second), cpuSeconds: ptr(4.0), rx: ptr(uint64(33)), tx: ptr(uint64(5)), rss: ptr(uint64(300)), used: ptr(uint64(700))}
	second := sample(left, right)
	if second.CPUPercent == nil || *second.CPUPercent != 25 || second.ReceivedBytesPerSecond == nil ||
		*second.ReceivedBytesPerSecond != 2 || second.SentBytesPerSecond == nil || *second.SentBytesPerSecond != 0 ||
		second.MemoryBytes == nil || *second.MemoryBytes != 300 || second.DiskUsedBytes == nil || *second.DiskUsedBytes != 700 {
		t.Fatalf("unexpected real sample: %+v", second)
	}
	right.rx = ptr(uint64(2))
	right.tx = nil
	right.cpuSeconds = ptr(1.0)
	reset := sample(left, right)
	if reset.CPUPercent != nil || reset.ReceivedBytesPerSecond != nil || reset.SentBytesPerSecond != nil {
		t.Fatal("reset and missing counters must remain null")
	}
}

func TestHistoryIsBoundedChronologicalAndExpires(t *testing.T) {
	now := time.Now()
	var ring rollingHistory
	for i := 0; i < historyCapacity+12; i++ {
		ring.add(metricPoint{SampleTime: now.Add(time.Duration(i) * collectEvery)})
	}
	latest := now.Add(time.Duration(historyCapacity+11) * collectEvery)
	points := ring.copyWithin(latest)
	if len(points) != historyCapacity || !points[0].SampleTime.Equal(now.Add(12*collectEvery)) ||
		!points[len(points)-1].SampleTime.Equal(latest) {
		t.Fatal("rank order, fixed capacity, or window are incorrect")
	}
	if expired := ring.copyWithin(latest.Add(historyWindow + time.Second)); len(expired) != 0 {
		t.Fatal("history older than the rollup window was returned")
	}
}

func TestIndependentCollectionAndReadHistory(t *testing.T) {
	h := NewHandler(t.TempDir())
	poll := func() []metricPoint {
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		h.Service(c)
		var result struct {
			Data struct{ History []metricPoint }
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		return result.Data.History
	}
	if history := poll(); history == nil || len(history) != 0 {
		t.Fatal("request must not seed synthetic points")
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	h.Start(ctx)
	h.Start(ctx)
	points := poll()
	if len(points) != 1 || points[0].SampleTime.IsZero() || points[0].CPUPercent != nil {
		t.Fatalf("only first real point expected: %+v", points)
	}
	deadline := time.Now().Add(collectEvery + 2*time.Second)
	for {
		// Check storage directly; there are no HTTP or router calls during collection.
		h.mu.RLock()
		count := h.history.count
		h.mu.RUnlock()
		if count >= 2 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("background collection failed without HTTP polling")
		}
		time.Sleep(10 * time.Millisecond)
	}
	following := poll()
	if len(following) != 2 || !following[1].SampleTime.After(points[0].SampleTime) {
		t.Fatalf("background sample missing: %+v", following)
	}
}
