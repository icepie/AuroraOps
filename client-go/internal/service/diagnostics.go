package service

import (
	"auroraops-client/internal/enrollclient"
	"auroraops-client/internal/state"
	"errors"
)

// Keep aligned with the diagnostic ingest API. Each successful acknowledgment
// is committed before the next request, against only the IDs in its batch.
const maxDiagnosticBatch = 200

func flushDiagnosticBatches(events []state.DiagnosticEvent,
	upload func([]state.DiagnosticEvent) (*enrollclient.DiagnosticIngestResponse, error),
	persist func([]string) error,
) (enrollclient.DiagnosticIngestResponse, error) {
	total := enrollclient.DiagnosticIngestResponse{AckedIDs: []string{}}
	for len(events) > 0 {
		n := min(len(events), maxDiagnosticBatch)
		batch := events[:n:n]
		res, err := upload(batch)
		if err != nil {
			return total, errors.New("diagnostic upload failed; unconfirmed events remain queued")
		}
		if !validDiagnosticAck(batch, res) {
			return total, errors.New("diagnostic server returned an invalid acknowledgment")
		}
		if len(res.AckedIDs) > 0 {
			if err := persist(res.AckedIDs); err != nil {
				return total, errors.New("could not save the diagnostic acknowledgment; unconfirmed events remain queued")
			}
		}
		total.AckedIDs = append(total.AckedIDs, res.AckedIDs...)
		total.Accepted += res.Accepted
		total.Deduplicated += res.Deduplicated
		total.Rejected += res.Rejected
		events = events[n:]
	}
	return total, nil
}

func validDiagnosticAck(batch []state.DiagnosticEvent, res *enrollclient.DiagnosticIngestResponse) bool {
	n := len(batch)
	if res == nil || res.AckedIDs == nil || res.Accepted < 0 || res.Accepted > n || res.Deduplicated < 0 || res.Deduplicated > n || res.Rejected < 0 || res.Rejected > n ||
		res.Accepted+res.Deduplicated != len(res.AckedIDs) || res.Accepted+res.Deduplicated+res.Rejected != n {
		return false
	}
	ids := make(map[string]bool, n)
	for _, event := range batch {
		ids[event.EventID] = true
	}
	for _, id := range res.AckedIDs {
		if id == "" || !ids[id] {
			return false
		}
		delete(ids, id)
	}
	return true
}
