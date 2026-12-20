package service

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"auroraops-client/internal/enrollclient"
	"auroraops-client/internal/state"
)

func diagnosticFixture(t *testing.T, n int) (string, *state.Store, []state.DiagnosticEvent) {
	t.Helper()
	dir := t.TempDir()
	st, err := state.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	snap := st.Snapshot()
	for i := range n {
		snap.PendingDiagnostics = append(snap.PendingDiagnostics, state.DiagnosticEvent{EventID: fmt.Sprintf("fixture-%03d", i)})
	}
	b, err := json.Marshal(snap)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(dir, "machine-state.json"), b, 0600); err != nil {
		t.Fatal(err)
	}
	st, err = state.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	return dir, st, snap.PendingDiagnostics
}

func ackAll(b []state.DiagnosticEvent) (*enrollclient.DiagnosticIngestResponse, error) {
	r := &enrollclient.DiagnosticIngestResponse{AckedIDs: []string{}, Accepted: len(b)}
	for _, event := range b {
		r.AckedIDs = append(r.AckedIDs, event.EventID)
	}
	return r, nil
}

func queuedIDs(t *testing.T, dir string) []string {
	t.Helper()
	s, err := state.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, event := range s.Snapshot().PendingDiagnostics {
		out = append(out, event.EventID)
	}
	return out
}

func TestDiagnosticBatchSizesAndPersistence(t *testing.T) {
	for _, tc := range []struct {
		n      int
		chunks []int
	}{{201, []int{200, 1}}, {500, []int{200, 200, 100}}} {
		t.Run(fmt.Sprint(tc.n), func(t *testing.T) {
			dir, st, events := diagnosticFixture(t, tc.n)
			var got []int
			total, err := flushDiagnosticBatches(events, func(b []state.DiagnosticEvent) (*enrollclient.DiagnosticIngestResponse, error) {
				if n := len(queuedIDs(t, dir)); n != tc.n-200*len(got) {
					t.Fatalf("preceding acknowledgments not persisted: %d", n)
				}
				got = append(got, len(b))
				return ackAll(b)
			}, st.AckDiagnostics)
			if err != nil || total.Accepted != tc.n || len(total.AckedIDs) != tc.n || !slices.Equal(got, tc.chunks) || len(queuedIDs(t, dir)) != 0 {
				t.Fatalf("batch sizes=%v accepted=%d error=%v", got, total.Accepted, err)
			}
		})
	}
}

func TestDiagnosticLaterFailureKeepsRejectedAndUnsent(t *testing.T) {
	dir, st, events := diagnosticFixture(t, 500)
	calls := 0
	_, err := flushDiagnosticBatches(events, func(b []state.DiagnosticEvent) (*enrollclient.DiagnosticIngestResponse, error) {
		calls++
		if calls == 2 {
			return nil, errors.New("mock URL includes sensitive test value")
		}
		res, _ := ackAll(b[1:])
		res.Rejected = 1
		return res, nil
	}, st.AckDiagnostics)
	ids := queuedIDs(t, dir)
	if err == nil || err.Error() != "diagnostic upload failed; unconfirmed events remain queued" || calls != 2 || len(ids) != 301 || ids[0] != events[0].EventID || ids[1] != events[200].EventID || ids[300] != events[499].EventID {
		t.Fatal("failed batch lost queued IDs or leaked a detail")
	} // Simulate the server having committed batch two before the transport failed.
	delivered := map[string]bool{}
	for _, event := range events[200:400] {
		delivered[event.EventID] = true
	}
	retried, err := flushDiagnosticBatches(st.Snapshot().PendingDiagnostics, func(b []state.DiagnosticEvent) (*enrollclient.DiagnosticIngestResponse, error) {
		reply, _ := ackAll(b)
		for _, id := range reply.AckedIDs {
			if delivered[id] {
				reply.Deduplicated++
				reply.Accepted--
			}
		}
		return reply, nil
	}, st.AckDiagnostics)
	if err != nil || retried.Deduplicated != 200 || retried.Accepted != 101 || len(queuedIDs(t, dir)) != 0 {
		t.Fatal("a response-loss retry did not persist deduplicated and newly accepted events")
	}
}

func TestDiagnosticMalformedOrEmptyAcknowledgments(t *testing.T) {
	for _, tc := range []struct {
		name  string
		reply *enrollclient.DiagnosticIngestResponse
		valid bool
	}{
		{"all rejected", &enrollclient.DiagnosticIngestResponse{AckedIDs: []string{}, Rejected: 2}, true},
		{"omitted", &enrollclient.DiagnosticIngestResponse{Rejected: 2}, false},
		{"duplicate", &enrollclient.DiagnosticIngestResponse{AckedIDs: []string{"fixture-000", "fixture-000"}, Accepted: 2}, false},
		{"foreign", &enrollclient.DiagnosticIngestResponse{AckedIDs: []string{"fixture-999"}, Accepted: 1, Rejected: 1}, false},
		{"empty id", &enrollclient.DiagnosticIngestResponse{AckedIDs: []string{""}, Accepted: 1, Rejected: 1}, false},
		{"inconsistent", &enrollclient.DiagnosticIngestResponse{AckedIDs: []string{"fixture-000"}, Accepted: 2}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir, st, events := diagnosticFixture(t, 2)
			_, err := flushDiagnosticBatches(events, func([]state.DiagnosticEvent) (*enrollclient.DiagnosticIngestResponse, error) { return tc.reply, nil }, st.AckDiagnostics)
			if (err == nil) != tc.valid || len(queuedIDs(t, dir)) != 2 {
				t.Fatalf("unexpected acknowledgment result: %v", err)
			}
		})
	}
}

func TestDiagnosticWriteFailureRetainsInMemoryQueue(t *testing.T) {
	dir, st, events := diagnosticFixture(t, 201)
	path := filepath.Join(dir, "machine-state.json")
	if err := os.Rename(path, path+".saved"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	_, err := flushDiagnosticBatches(events, ackAll, st.AckDiagnostics)
	if err == nil || len(st.Snapshot().PendingDiagnostics) != 201 || st.Snapshot().LastDiagUploadAt != "" {
		t.Fatal("failed persistence consumed an in-memory acknowledgment")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(path+".saved", path); err != nil {
		t.Fatal(err)
	}
	if len(queuedIDs(t, dir)) != 201 {
		t.Fatal("persisted queue changed")
	}
	retried, err := flushDiagnosticBatches(st.Snapshot().PendingDiagnostics, func(b []state.DiagnosticEvent) (*enrollclient.DiagnosticIngestResponse, error) {
		reply, _ := ackAll(b)
		if len(b) == 200 {
			reply.Deduplicated, reply.Accepted = 200, 0
		}
		return reply, nil
	}, st.AckDiagnostics)
	if err != nil || retried.Deduplicated != 200 || retried.Accepted != 1 || len(queuedIDs(t, dir)) != 0 {
		t.Fatalf("confirmed deduplicated retry did not drain queue: %+v %v", retried, err)
	}
}
