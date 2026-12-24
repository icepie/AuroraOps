/* Coalesce adjacent streaming text/reasoning deltas into 16ms batches, with
 * unknown metadata frames acting as boundaries. Adapted from rdev's
 * stream-batch.ts to AuroraOps' AgentStreamEvent (`type` + `delta`). */
type Frame = Record<string, unknown>;

const BATCH_MS = 16;
const MAX_RETAINED_CHARS = 32 * 1024;

function isTextFrame(frame: Frame): boolean {
  return (
    (frame.type === 'text_delta' || frame.type === 'reasoning') &&
    typeof frame.delta === 'string' &&
    Object.keys(frame).every((key) => key === 'type' || key === 'delta')
  );
}

export interface StreamBatch {
  push(frame: Frame): void;
  flush(): void;
  dispose(): void;
}

export function createStreamBatch(deliver: (frame: Frame) => void): StreamBatch {
  let pending: Frame | null = null;
  let chunks: string[] = [];
  let size = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const clear = () => {
    clearTimeout(timer);
    timer = undefined;
    pending = null;
    chunks = [];
    size = 0;
  };
  const flush = () => {
    const frame = pending && { ...pending, delta: chunks.join('') };
    clear();
    if (frame && !disposed) deliver(frame);
  };

  return {
    push(frame: Frame) {
      if (disposed) return;
      if (!isTextFrame(frame)) {
        flush();
        deliver(frame);
        return;
      }
      if (frame.delta === '') return;
      if (pending && pending.type !== frame.type) flush();
      // Bound retained text even in a throttled/background browser tab.
      const text = frame.delta as string;
      if (size + text.length > MAX_RETAINED_CHARS) flush();
      if (text.length >= MAX_RETAINED_CHARS) {
        deliver(frame);
        return;
      }
      if (!pending) {
        pending = frame;
        // A timer continues in hidden tabs; requestAnimationFrame can stop.
        timer = setTimeout(flush, BATCH_MS);
      }
      chunks.push(text);
      size += text.length;
    },
    flush,
    dispose() {
      disposed = true;
      clear();
    },
  };
}
