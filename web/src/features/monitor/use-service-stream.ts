import { useCallback, useEffect, useState } from 'react';
import { startServiceStream, type ServiceStreamState } from './service-stream';

const initial: ServiceStreamState = { phase: 'connecting', snapshot: null };

export function useServiceStream(token: string | undefined) {
  const [generation, setGeneration] = useState(0);
  const [retained, setRetained] = useState<{ credential: string; state: ServiceStreamState } | null>(null);
  const connect = useCallback(() => setGeneration((value) => value + 1), []);

  useEffect(() => {
    if (!token) { setRetained(null); return; }
    return startServiceStream({
      href: window.location.href,
      token,
      update: (next) => setRetained((previous) => ({
        credential: token,
        state: previous?.credential === token && previous.state.snapshot && !next.snapshot &&
          (next.phase === 'connecting' || next.phase === 'reconnecting' || next.phase === 'offline')
          ? { phase: next.phase === 'offline' ? 'offline' : 'reconnecting', snapshot: previous.state.snapshot } : next,
      })),
    });
  }, [generation, token]);

  // Do not render another session's last good sample during effect cleanup.
  return { state: token && retained?.credential === token ? retained.state : initial, connect };
}
