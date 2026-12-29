import { decodeBinaryDeviceStatusFrame, isBoundedBinaryStatusFrame } from './status-binary';
import type { DeviceStatuses } from './status-stream';

export type StatusDecodeRequest = { seq: number; raw: ArrayBuffer; ids: readonly number[] };
export type StatusDecodeReply = { seq: number; snapshot: DeviceStatuses | null };
interface StatusWorker {
  onmessage: ((message: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
  onmessageerror: (() => void) | null;
  postMessage(message: StatusDecodeRequest): void;
  terminate(): void;
}
export type StatusWorkerFactory = () => StatusWorker;
const responseBudgetMs = 500;
const maxWaitingFrames = 2;

function browserWorker(): StatusWorker {
  const worker = new Worker(new URL('./status-decoder.worker.ts', import.meta.url), {
    type: 'module',
  });
  return {
    get onmessage() {
      return null;
    },
    set onmessage(handler) {
      worker.onmessage = handler;
    },
    get onerror() {
      return null;
    },
    set onerror(handler) {
      worker.onerror = handler;
    },
    get onmessageerror() {
      return null;
    },
    set onmessageerror(handler) {
      worker.onmessageerror = handler;
    },
    postMessage: (message) => worker.postMessage(message),
    terminate: () => worker.terminate(),
  };
}

// A decoder belongs to exactly one authorized socket. The worker receives only
// bounded status bytes and the subscribed IDs, never the URL, token or session.
export function createBinaryStatusDecoder(
  subscribed: ReadonlySet<number>,
  deliver: (snapshot: DeviceStatuses | null) => void,
  factory?: StatusWorkerFactory | false,
) {
  const ids = [...subscribed];
  const pending: ArrayBuffer[] = [];
  let worker: StatusWorker | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let current: StatusDecodeRequest | undefined;
  let alive = true;
  let seq = 0;
  try {
    if (factory !== false) {
      worker = factory?.() ?? (typeof Worker === 'function' ? browserWorker() : undefined);
    }
  } catch {
    /* Older browsers or deployment CSP may prevent creation. */
  }

  function cancelWorker() {
    clearTimeout(timeout);
    timeout = undefined;
    const previous = worker;
    worker = undefined;
    if (!previous) return;
    previous.onmessage = previous.onerror = previous.onmessageerror = null;
    previous.terminate();
  }

  function settle(snapshot: DeviceStatuses | null) {
    if (!alive) return;
    clearTimeout(timeout);
    timeout = undefined;
    current = undefined;
    deliver(snapshot);
    pump();
  }

  function fallback() {
    if (!alive || !worker) return;
    cancelWorker();
    if (current) settle(decodeBinaryDeviceStatusFrame(current.raw, subscribed));
    else pump();
  }

  function pump() {
    if (!alive || current) return;
    const raw = pending.shift();
    if (!raw) return;
    current = { seq: ++seq, raw, ids };
    if (!worker) {
      settle(decodeBinaryDeviceStatusFrame(raw, subscribed));
      return;
    }
    // Status frames are <= 1706 bytes. Do not detach the source buffer: the
    // synchronous path must still be able to validate it if the worker fails.
    timeout = setTimeout(fallback, responseBudgetMs);
    try {
      worker.postMessage(current);
    } catch {
      fallback();
    }
  }

  if (worker) {
    worker.onmessage = ({ data }) => {
      if (!alive || !worker || !current || !data || typeof data !== 'object') return;
      const reply = data as Partial<StatusDecodeReply>;
      if (reply.seq !== current.seq) return; // stale or mismatched asynchronous reply
      if (reply.snapshot !== null && !(reply.snapshot instanceof Map)) {
        fallback();
        return;
      }
      settle(reply.snapshot);
    };
    worker.onerror = fallback;
    worker.onmessageerror = fallback;
  }

  return {
    submit(raw: unknown) {
      if (!alive) return;
      if (!isBoundedBinaryStatusFrame(raw) || pending.length >= maxWaitingFrames) {
        deliver(null);
        return;
      }
      pending.push(raw);
      pump();
    },
    stop() {
      alive = false;
      current = undefined;
      pending.length = 0;
      cancelWorker();
    },
  };
}
