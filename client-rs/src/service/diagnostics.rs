use crate::enroll_client::DiagnosticIngestResponse;
use crate::state::DiagnosticEvent;
use std::collections::HashSet;

const MAX_BATCH: usize = 200;

pub(super) fn empty_result() -> DiagnosticIngestResponse {
    DiagnosticIngestResponse {
        acked_ids: vec![],
        accepted: 0,
        deduplicated: 0,
        rejected: 0,
    }
}

pub(super) async fn flush<F, Fut>(
    events: &[DiagnosticEvent],
    mut upload: F,
    mut persist: impl FnMut(&[String]) -> anyhow::Result<()>,
) -> Result<DiagnosticIngestResponse, &'static str>
where
    F: FnMut(Vec<DiagnosticEvent>) -> Fut,
    Fut: std::future::Future<Output = anyhow::Result<DiagnosticIngestResponse>> + Send,
{
    let mut total = empty_result();
    for batch in events.chunks(MAX_BATCH) {
        let reply = upload(batch.to_vec())
            .await
            .map_err(|_| "diagnostic upload failed; unconfirmed events remain queued")?;
        if !valid_ack(batch, &reply) {
            return Err("diagnostic server returned an invalid acknowledgment");
        }
        if !reply.acked_ids.is_empty() {
            persist(&reply.acked_ids).map_err(|_| {
                "could not save the diagnostic acknowledgment; unconfirmed events remain queued"
            })?;
        }
        total.acked_ids.extend(reply.acked_ids);
        total.accepted += reply.accepted;
        total.deduplicated += reply.deduplicated;
        total.rejected += reply.rejected;
    }
    Ok(total)
}

fn valid_ack(batch: &[DiagnosticEvent], reply: &DiagnosticIngestResponse) -> bool {
    let n = batch.len() as i32;
    if [reply.accepted, reply.deduplicated, reply.rejected]
        .iter()
        .any(|&v| v < 0 || v > n)
        || reply.accepted + reply.deduplicated != reply.acked_ids.len() as i32
        || reply.accepted + reply.deduplicated + reply.rejected != n
    {
        return false;
    }
    let mut ids: HashSet<&str> = batch.iter().map(|event| event.event_id.as_str()).collect();
    reply
        .acked_ids
        .iter()
        .all(|id| !id.is_empty() && ids.remove(id.as_str()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::StateStore;
    use std::{fs, path::Path};

    fn fixture(n: usize) -> (tempfile::TempDir, StateStore, Vec<DiagnosticEvent>) {
        let dir = tempfile::tempdir().unwrap();
        let mut state = StateStore::open(dir.path()).unwrap().snapshot();
        state.pending_diagnostics = (0..n).map(|i| serde_json::from_value(serde_json::json!({
            "eventId": format!("fixture-{i:03}"), "occurredAt": "", "category": "", "level": "info", "message": "synthetic",
        })).unwrap()).collect();
        fs::write(
            dir.path().join("machine-state.json"),
            serde_json::to_vec(&state).unwrap(),
        )
        .unwrap();
        let store = StateStore::open(dir.path()).unwrap();
        (dir, store, state.pending_diagnostics)
    }

    fn ack_all(events: &[DiagnosticEvent]) -> DiagnosticIngestResponse {
        DiagnosticIngestResponse {
            acked_ids: events.iter().map(|ev| ev.event_id.clone()).collect(),
            accepted: events.len() as i32,
            deduplicated: 0,
            rejected: 0,
        }
    }

    fn queued(dir: &Path) -> Vec<String> {
        StateStore::open(dir)
            .unwrap()
            .snapshot()
            .pending_diagnostics
            .into_iter()
            .map(|ev| ev.event_id)
            .collect()
    }

    #[tokio::test]
    async fn diagnostic_sizes_and_persistence_at_201_and_500() {
        for (n, sizes) in [(201, vec![200, 1]), (500, vec![200, 200, 100])] {
            let (dir, store, events) = fixture(n);
            let mut observed = vec![];
            let total = flush(
                &events,
                |batch| {
                    assert_eq!(queued(dir.path()).len(), n - 200 * observed.len());
                    observed.push(batch.len());
                    std::future::ready(Ok(ack_all(&batch)))
                },
                |ids| store.ack_diagnostics(ids),
            )
            .await
            .unwrap();
            assert_eq!(observed, sizes);
            assert_eq!(total.accepted as usize, n);
            assert!(queued(dir.path()).is_empty());
        }
    }

    #[tokio::test]
    async fn later_error_preserves_rejected_failed_and_unsent() {
        let (dir, store, events) = fixture(500);
        let mut calls = 0;
        let err = flush(
            &events,
            |batch| {
                calls += 1;
                if calls == 2 {
                    return std::future::ready(Err(anyhow::anyhow!(
                        "mock URL includes sensitive test value"
                    )));
                }
                let mut ack = ack_all(&batch[1..]);
                ack.rejected = 1;
                std::future::ready(Ok(ack))
            },
            |ids| store.ack_diagnostics(ids),
        )
        .await
        .unwrap_err();
        assert_eq!(
            err,
            "diagnostic upload failed; unconfirmed events remain queued"
        );
        let ids = queued(dir.path());
        assert_eq!(calls, 2);
        assert_eq!(ids.len(), 301);
        assert_eq!(ids[0], events[0].event_id);
        assert_eq!(ids[1], events[200].event_id);
        assert_eq!(ids[300], events[499].event_id);
        let delivered: HashSet<_> = events[200..400]
            .iter()
            .map(|event| &event.event_id)
            .collect();
        let retried = flush(
            &store.snapshot().pending_diagnostics,
            |batch| {
                let mut reply = ack_all(&batch);
                for id in &reply.acked_ids {
                    if delivered.contains(id) {
                        reply.deduplicated += 1;
                        reply.accepted -= 1;
                    }
                }
                std::future::ready(Ok(reply))
            },
            |ids| store.ack_diagnostics(ids),
        )
        .await
        .unwrap();
        assert_eq!(retried.deduplicated, 200);
        assert_eq!(retried.accepted, 101);
        assert!(queued(dir.path()).is_empty());
    }

    #[tokio::test]
    async fn duplicate_foreign_missing_and_empty_acknowledgments() {
        assert!(serde_json::from_str::<DiagnosticIngestResponse>(
            r#"{"accepted":0,"deduplicated":0,"rejected":2}"#
        )
        .is_err());
        for (ids, accepted, rejected, valid) in [
            (vec![], 0, 2, true),
            (vec!["fixture-000", "fixture-000"], 2, 0, false),
            (vec!["fixture-999"], 1, 1, false),
            (vec![""], 1, 1, false),
            (vec!["fixture-000"], 2, 0, false),
        ] {
            let (dir, store, events) = fixture(2);
            let result = flush(
                &events,
                |_| {
                    std::future::ready(Ok(DiagnosticIngestResponse {
                        acked_ids: ids.iter().map(|id| id.to_string()).collect(),
                        accepted,
                        deduplicated: 0,
                        rejected,
                    }))
                },
                |ids| store.ack_diagnostics(ids),
            )
            .await;
            assert_eq!(result.is_ok(), valid);
            assert_eq!(queued(dir.path()).len(), 2);
        }
    }

    #[tokio::test]
    async fn write_failure_retains_queue_in_memory_and_on_disk() {
        let (dir, store, events) = fixture(201);
        let path = dir.path().join("machine-state.json");
        let original = dir.path().join("saved");
        fs::rename(&path, &original).unwrap();
        fs::create_dir(&path).unwrap();
        let result = flush(
            &events,
            |batch| std::future::ready(Ok(ack_all(&batch))),
            |ids| store.ack_diagnostics(ids),
        )
        .await;
        assert!(result.is_err());
        assert_eq!(store.snapshot().pending_diagnostics.len(), 201);
        assert!(store.snapshot().last_diag_upload_at.is_empty());
        fs::remove_dir(&path).unwrap();
        fs::rename(&original, &path).unwrap();
        assert_eq!(queued(dir.path()).len(), 201);
        let retry = flush(
            &store.snapshot().pending_diagnostics,
            |batch| {
                let mut reply = ack_all(&batch);
                if batch.len() == 200 {
                    reply.deduplicated = 200;
                    reply.accepted = 0;
                }
                std::future::ready(Ok(reply))
            },
            |ids| store.ack_diagnostics(ids),
        )
        .await
        .unwrap();
        assert_eq!(retry.deduplicated, 200);
        assert_eq!(retry.accepted, 1);
        assert!(queued(dir.path()).is_empty());
    }
}
