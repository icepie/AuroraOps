import { useCallback, useRef, useState } from 'react';

export interface UseAutoStickScrollOptions {
  /** Pixel threshold from the bottom considered "at bottom". */
  thresholdPx?: number;
}

/**
 * Tracks whether a scrollable conversation viewport is pinned near the bottom,
 * exposes a ScrollToBottom trigger state, and scrolls smoothly on demand.
 */
export function useAutoStickScroll({ thresholdPx = 96 }: UseAutoStickScrollOptions = {}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const stickRef = useRef(true);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);

  const handleScroll = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const atBottom = distance <= thresholdPx;
    stickRef.current = atBottom;
    setShowScrollToBottom(!atBottom);
  }, [thresholdPx]);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    const el = containerRef.current;
    if (!el) return;
    stickRef.current = true;
    setShowScrollToBottom(false);
    if (behavior === 'smooth' && typeof el.scrollTo === 'function') {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    } else {
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  const syncAfterUpdate = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    if (stickRef.current) {
      el.scrollTop = el.scrollHeight;
      setShowScrollToBottom(false);
    } else {
      const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
      setShowScrollToBottom(distance > thresholdPx);
    }
  }, [thresholdPx]);

  return {
    containerRef,
    stickRef,
    showScrollToBottom,
    handleScroll,
    scrollToBottom,
    syncAfterUpdate,
  };
}
