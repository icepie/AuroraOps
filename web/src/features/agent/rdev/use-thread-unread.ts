/* Tab-scoped unread tracking adapted from rdev/web/ui/hooks/use-thread-unread.ts.
 * A thread becomes unread when a previously running thread settles in the
 * authoritative thread list, and is cleared when the user opens it while the
 * tab is visible. State survives reload via sessionStorage without another
 * tab marking conversations read. */
import { useEffect, useRef, useState } from 'react';
import type { AgentThread } from '../../../api/agent';

const STORAGE_KEY = 'auroraops-thread-unread-v1';

type Observation = { running: boolean };

function restoreUnread(): { previous: Map<number, Observation>; unread: Set<number> } {
  try {
    const stored = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || 'null');
    if (Array.isArray(stored)) {
      const entries = stored
        .filter(
          (entry: unknown): entry is [number, boolean, boolean] =>
            Array.isArray(entry) &&
            entry.length === 3 &&
            typeof entry[0] === 'number' &&
            typeof entry[1] === 'boolean' &&
            typeof entry[2] === 'boolean',
        )
        .slice(-1000);
      return {
        previous: new Map(entries.map(([id, running]) => [id, { running }])),
        unread: new Set(entries.filter(([, , unread]) => unread).map(([id]) => id)),
      };
    }
  } catch {
    /* Storage may be unavailable or contain obsolete data. */
  }
  return { previous: new Map(), unread: new Set() };
}

export function useThreadUnread(
  rows: AgentThread[],
  activeThreadId: number | null,
): Set<number> {
  const [restored] = useState(restoreUnread);
  const previous = useRef(restored.previous);
  const lastStored = useRef('');
  const [unread, setUnread] = useState<Set<number>>(restored.unread);
  const [visible, setVisible] = useState(() => document.visibilityState !== 'hidden');

  useEffect(() => {
    const update = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);

  useEffect(() => {
    const next = new Set(unread);
    for (const row of rows) {
      const before = previous.current.get(row.id);
      const running = Boolean(row.running);
      if (before && before.running && !running) next.add(row.id);
      previous.current.delete(row.id);
      previous.current.set(row.id, { running });
      if (visible && row.id === activeThreadId) next.delete(row.id);
    }
    while (previous.current.size > 1000) {
      const id = previous.current.keys().next().value!;
      previous.current.delete(id);
      next.delete(id);
    }
    const serialized = JSON.stringify(
      [...previous.current].map(([id, observed]) => [id, observed.running, next.has(id)]),
    );
    if (serialized !== lastStored.current) {
      try {
        sessionStorage.setItem(STORAGE_KEY, serialized);
        lastStored.current = serialized;
      } catch {
        /* Keep in-memory behavior when storage is blocked/full. */
      }
    }
    if (next.size !== unread.size || [...next].some((id) => !unread.has(id))) setUnread(next);
  }, [rows, activeThreadId, visible, unread]);

  return unread;
}
