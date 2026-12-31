/* Transcript bottom-attachment and anchor preservation across layout changes
 * (images, disclosure rows, fonts, viewport resizing, history prepends).
 * Ported from rdev's transcript-resize.ts; rows use `data-thread-message`. */
export const TRANSCRIPT_BOTTOM_THRESHOLD = 120;
export interface TranscriptAnchor {
  row: HTMLElement;
  offset: number;
}

export function captureTranscriptAnchor(viewport: HTMLElement): TranscriptAnchor | null {
  const edge = viewport.getBoundingClientRect().top;
  const rows = viewport.querySelectorAll<HTMLElement>('[data-thread-message]');
  const row = Array.from(rows).find((node) => node.getBoundingClientRect().bottom > edge);
  return row ? { row, offset: row.getBoundingClientRect().top - edge } : null;
}

export function restoreTranscriptAnchor(viewport: HTMLElement, anchor: TranscriptAnchor | null) {
  if (anchor?.row.isConnected) {
    viewport.scrollTop +=
      anchor.row.getBoundingClientRect().top -
      viewport.getBoundingClientRect().top -
      anchor.offset;
  }
}

/** Keep bottom attachment across layout changes that don't produce a protocol
 * frame. Observes both the viewport and its content. */
export function observeTranscriptResize(
  viewport: HTMLElement,
  content: HTMLElement,
  onAttachment: (attached: boolean) => void,
): () => void {
  const measure = () => ({
    top: viewport.scrollTop,
    height: viewport.scrollHeight,
    viewport: viewport.clientHeight,
  });
  const nearBottom = (size: { top: number; height: number; viewport: number }) =>
    size.height - size.top - size.viewport < TRANSCRIPT_BOTTOM_THRESHOLD;
  let previous = measure();
  let attached = nearBottom(previous);
  let disposed = false;
  let anchor = attached ? null : captureTranscriptAnchor(viewport);
  let rafId = 0;
  onAttachment(attached);

  const reconcileNow = () => {
    rafId = 0;
    if (disposed || viewport.clientHeight === 0) return;
    const current = measure();
    const resized = current.height !== previous.height || current.viewport !== previous.viewport;
    // Content shrinking can clamp scrollTop. A deliberate upward movement
    // beyond that clamp must still release attachment, even before RO fires.
    const clampedTop = Math.min(previous.top, Math.max(0, current.height - current.viewport));
    if (resized && attached && current.top >= clampedTop) {
      viewport.scrollTop = Math.max(0, current.height - current.viewport);
    } else if (resized && !attached && current.top === previous.top) {
      restoreTranscriptAnchor(viewport, anchor);
    }
    previous = measure();
    const nextAttached = nearBottom(previous);
    if (nextAttached !== attached) {
      attached = nextAttached;
      onAttachment(attached);
    }
    // Skip expensive querySelectorAll + getBoundingClientRect() layout thrashing while pinned to bottom.
    anchor = attached ? null : captureTranscriptAnchor(viewport);
  };
  const reconcile = () => {
    if (disposed || rafId !== 0) return;
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(reconcileNow);
    } else {
      reconcileNow();
    }
  };
  const anchored = () => {
    previous = measure();
    attached = nearBottom(previous);
    anchor = attached ? null : captureTranscriptAnchor(viewport);
    onAttachment(attached);
  };

  viewport.addEventListener('scroll', reconcile, { passive: true });
  viewport.addEventListener('transcript-anchor', anchored);
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(reconcile);
  observer?.observe(viewport);
  observer?.observe(content);
  return () => {
    disposed = true;
    if (rafId !== 0 && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
    viewport.removeEventListener('scroll', reconcile);
    viewport.removeEventListener('transcript-anchor', anchored);
    observer?.disconnect();
  };
}
