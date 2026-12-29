import { useCallback, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';

export interface UseResizableSplitOptions {
  containerRef: RefObject<HTMLElement | null>;
  initialPct?: number;
  minPct?: number;
  maxPct?: number;
  dock?: 'left' | 'right' | 'top' | 'bottom';
  storageKey?: string;
}

function readStoredPct(key: string | undefined, fallback: number, min: number, max: number): number {
  if (!key) return fallback;
  try {
    const raw = Number(window.localStorage.getItem(key));
    if (Number.isFinite(raw) && raw >= min && raw <= max) return raw;
  } catch {
    /* ignore */
  }
  return fallback;
}

/**
 * Shared pointer-drag split resizer supporting left/right/top/bottom docked panes
 * with clamped percentage bounds and optional localStorage persistence.
 */
export function useResizableSplit({
  containerRef,
  initialPct = 46,
  minPct = 28,
  maxPct = 72,
  dock = 'right',
  storageKey,
}: UseResizableSplitOptions) {
  const [sizePct, setSizePct] = useState(() => readStoredPct(storageKey, initialPct, minPct, maxPct));

  const startResize = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const container = containerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const vertical = dock === 'top' || dock === 'bottom';
      const total = vertical ? rect.height : rect.width;
      if (total <= 0) return;

      const onMove = (ev: PointerEvent) => {
        const raw =
          dock === 'right'
            ? ((rect.right - ev.clientX) / total) * 100
            : dock === 'left'
              ? ((ev.clientX - rect.left) / total) * 100
              : dock === 'bottom'
                ? ((rect.bottom - ev.clientY) / total) * 100
                : ((ev.clientY - rect.top) / total) * 100;
        const clamped = Math.max(minPct, Math.min(maxPct, Math.round(raw * 10) / 10));
        setSizePct(clamped);
        if (storageKey) {
          try {
            window.localStorage.setItem(storageKey, String(clamped));
          } catch {
            /* ignore */
          }
        }
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [containerRef, dock, maxPct, minPct, storageKey],
  );

  return { sizePct, setSizePct, startResize };
}
