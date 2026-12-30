/* Adapted from get-bb/bb@feac1ee3f2bd688486932c96b30e91faefe5bd5f
 * apps/app/src/components/ui/app-toast.tsx, app-toast-runtime.ts, AppToasterView.tsx,
 * apps/app/src/app.css, apps/app/src/components/ui/theme.css,
 * and packages/shared-ui/src/components/ui/activity-motion.tsx
 * (MIT, Michael Yong); see LICENSE.MIT. */
import * as React from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import Cancel01Icon from '@hugeicons/core-free-icons/Cancel01Icon';
import { BBButton } from './button';
import { cn } from './utils';
import './toast.css';

export type AppToastTone = 'message' | 'success' | 'warning' | 'error' | 'loading';

export type ToasterPosition = 'bottom-right' | 'top-right' | 'top-center';

export interface ToastAction {
  label: string;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
}

export interface AppToastOptions {
  id?: string | number;
  description?: React.ReactNode;
  action?: ToastAction;
  cancel?: ToastAction;
  dismissible?: boolean;
  duration?: number;
  className?: string;
  onDismiss?: (id: string | number) => void;
  onAutoClose?: (id: string | number) => void;
}

export interface ToastRecord {
  id: string | number;
  tone: AppToastTone;
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: ToastAction;
  cancel?: ToastAction;
  dismissible: boolean;
  duration: number;
  className?: string;
  createdAt: number;
  onDismiss?: (id: string | number) => void;
  onAutoClose?: (id: string | number) => void;
}

export type AppToastMethod = (title: React.ReactNode, options?: AppToastOptions) => string | number;

export interface ToastStore {
  show: (params: { tone: AppToastTone; title: React.ReactNode; options?: AppToastOptions }) => string | number;
  message: AppToastMethod;
  success: AppToastMethod;
  warning: AppToastMethod;
  error: AppToastMethod;
  loading: AppToastMethod;
  dismiss: (id?: string | number, reason?: 'manual' | 'auto') => void;
  clear: () => void;
  getToasts: () => readonly ToastRecord[];
  subscribe: (listener: () => void) => () => void;
}

export const DEFAULT_TOAST_DURATION = 4000;
export const DEFAULT_MAX_VISIBLE_TOASTS = 5;

export function createToastStore(options?: { maxVisible?: number; now?: () => number }): ToastStore {
  const maxVisible = Math.max(1, options?.maxVisible ?? DEFAULT_MAX_VISIBLE_TOASTS);
  const now = options?.now ?? (() => Date.now());
  let nextToastId = 0;
  let toasts: ToastRecord[] = [];
  const listeners = new Set<() => void>();

  function emit() {
    for (const listener of listeners) listener();
  }

  function dismiss(id?: string | number, reason: 'manual' | 'auto' = 'manual') {
    if (id === undefined) {
      if (toasts.length === 0) return;
      const removed = toasts;
      toasts = [];
      emit();
      for (const item of removed) {
        if (reason === 'auto') item.onAutoClose?.(item.id);
        else item.onDismiss?.(item.id);
      }
      return;
    }
    const index = toasts.findIndex((item) => item.id === id);
    if (index === -1) return;
    const [removed] = toasts.splice(index, 1);
    toasts = [...toasts];
    emit();
    if (removed) {
      if (reason === 'auto') removed.onAutoClose?.(removed.id);
      else removed.onDismiss?.(removed.id);
    }
  }

  function clear() {
    if (toasts.length === 0) return;
    toasts = [];
    emit();
  }

  function show({
    tone,
    title,
    options: toastOptions,
  }: {
    tone: AppToastTone;
    title: React.ReactNode;
    options?: AppToastOptions;
  }): string | number {
    const id = toastOptions?.id ?? `ao-toast-${(nextToastId += 1)}`;
    const dismissible = toastOptions?.dismissible ?? true;
    const duration =
      toastOptions?.duration ?? (tone === 'loading' ? Number.POSITIVE_INFINITY : DEFAULT_TOAST_DURATION);

    const record: ToastRecord = {
      id,
      tone,
      title,
      description: toastOptions?.description,
      action: toastOptions?.action,
      cancel: toastOptions?.cancel,
      dismissible,
      duration,
      className: toastOptions?.className,
      createdAt: now(),
      onDismiss: toastOptions?.onDismiss,
      onAutoClose: toastOptions?.onAutoClose,
    };

    const existingIndex = toasts.findIndex((item) => item.id === id);
    if (existingIndex >= 0) {
      const next = [...toasts];
      next[existingIndex] = record;
      toasts = next;
    } else {
      const next = [...toasts, record];
      toasts = next.length > maxVisible ? next.slice(next.length - maxVisible) : next;
    }
    emit();
    return id;
  }

  return {
    show,
    message: (title, opts) => show({ tone: 'message', title, options: opts }),
    success: (title, opts) => show({ tone: 'success', title, options: opts }),
    warning: (title, opts) => show({ tone: 'warning', title, options: opts }),
    error: (title, opts) => show({ tone: 'error', title, options: opts }),
    loading: (title, opts) => show({ tone: 'loading', title, options: opts }),
    dismiss,
    clear,
    getToasts: () => toasts,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const defaultToastStore = createToastStore();

export const appToast = {
  dismiss: defaultToastStore.dismiss,
  clear: defaultToastStore.clear,
  error: defaultToastStore.error,
  loading: defaultToastStore.loading,
  message: defaultToastStore.message,
  success: defaultToastStore.success,
  warning: defaultToastStore.warning,
};

function ToastGlyph({ tone }: { tone: AppToastTone }) {
  if (tone === 'loading') {
    return (
      <svg viewBox="0 0 16 16" className="size-3.5" fill="none" aria-hidden="true">
        <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="2" opacity="0.24" />
        <path
          d="M14 8a6 6 0 0 0-6-6"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (tone === 'success') {
    return (
      <svg viewBox="0 0 12 12" className="size-3" fill="none" aria-hidden="true">
        <path
          d="M2.5 6.2 4.9 8.6 9.5 3.6"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (tone === 'error') {
    return (
      <svg viewBox="0 0 12 12" className="size-3" fill="none" aria-hidden="true">
        <path
          d="M3.2 3.2 8.8 8.8M8.8 3.2 3.2 8.8"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (tone === 'warning') {
    return (
      <svg viewBox="0 0 12 12" className="size-3" fill="none" aria-hidden="true">
        <path d="M6 2.4v4.1" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        <circle cx="6" cy="9.2" r="1.05" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 12 12" className="size-3" fill="none" aria-hidden="true">
      <circle cx="6" cy="3" r="1.05" fill="currentColor" />
      <path d="M6 5.4v4.1" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export interface AppToastContentProps {
  id?: string | number;
  tone: AppToastTone;
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: ToastAction;
  cancel?: ToastAction;
  dismissible?: boolean;
  className?: string;
  onDismiss?: () => void;
}

function ToastActionButton({
  action,
  priority,
  onAfterClick,
}: {
  action: ToastAction;
  priority: 'primary' | 'secondary';
  onAfterClick: () => void;
}) {
  const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    action.onClick(event);
    if (priority === 'primary' && event.defaultPrevented) return;
    onAfterClick();
  };

  return (
    <BBButton
      type="button"
      variant="link"
      size="sm"
      className="h-auto shrink-0 px-0 py-0 text-xs text-muted-foreground underline underline-offset-4"
      onClick={handleClick}
    >
      {action.label}
    </BBButton>
  );
}

export function AppToastContent({
  id,
  tone,
  title,
  description,
  action,
  cancel,
  dismissible = true,
  className,
  onDismiss,
}: AppToastContentProps) {
  const isAssertive = tone === 'error' || tone === 'warning';
  const hasActions = action !== undefined || cancel !== undefined;
  const dismissSelf = () => {
    if (onDismiss) onDismiss();
    else if (id !== undefined) appToast.dismiss(id, 'manual');
  };

  return (
    <div
      role={isAssertive ? 'alert' : 'status'}
      aria-live={isAssertive ? 'assertive' : 'polite'}
      aria-atomic="true"
      data-toast-tone={tone}
      className={cn(
        'bb-app-toast pointer-events-auto w-fit min-w-0 max-w-[min(440px,calc(100vw-24px))] shrink-0 rounded-xl px-3.5 py-2.5 text-[var(--vt-fg)]',
        className,
      )}
    >
      <div className="bb-app-toast-body flex min-w-0 items-center gap-2.5">
        <div
          data-toast-icon=""
          className={cn('ao-toast-badge', `ao-toast-badge--${tone}`)}
          aria-hidden="true"
        >
          <span
            data-icon-root=""
            data-motion={tone === 'loading' ? 'spin' : undefined}
            className={cn(
              'inline-flex items-center justify-center',
              tone === 'loading' ? 'size-3.5 bb-toast-spin' : 'size-3',
            )}
          >
            <ToastGlyph tone={tone} />
          </span>
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <div
              data-testid="app-toast-title"
              className="min-w-0 line-clamp-4 whitespace-pre-wrap break-words text-[13.5px] font-medium leading-5 [overflow-wrap:anywhere]"
            >
              {title}
            </div>
          </div>
          {(description || hasActions) && (
            <div className="mt-0.5 flex min-w-0 flex-col items-start gap-1.5 text-xs leading-[18px] text-[var(--vt-fg-muted)]">
              {description && (
                <div
                  data-testid="app-toast-description"
                  className="min-w-0 w-full line-clamp-4 whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
                >
                  {description}
                </div>
              )}
              {hasActions && (
                <div className="flex flex-wrap gap-2">
                  {action && (
                    <ToastActionButton action={action} priority="primary" onAfterClick={dismissSelf} />
                  )}
                  {cancel && (
                    <ToastActionButton action={cancel} priority="secondary" onAfterClick={dismissSelf} />
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {dismissible && (
          <BBButton
            type="button"
            variant="ghost"
            size="icon"
            className="-mr-1 size-6 shrink-0 rounded-md text-muted-foreground opacity-70 hover:opacity-100"
            aria-label="关闭通知"
            onClick={dismissSelf}
          >
            <HugeiconsIcon
              icon={Cancel01Icon}
              className="size-3.5"
              aria-hidden="true"
              focusable="false"
            />
          </BBButton>
        )}
      </div>
    </div>
  );
}

const COMPACT_MEDIA_QUERY = '(max-width: 767px)';
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';
const VISIBLE_COLLAPSED_TOASTS = 3;
const TOAST_STACK_GAP = 14;
const EXIT_DURATION_MS = 200;
const SWIPE_DISMISS_THRESHOLD = 45;
const SWIPE_VELOCITY_THRESHOLD = 0.11;

type SwipeDirection = 'top' | 'bottom' | 'left' | 'right';

const COMPACT_SWIPE_DIRECTIONS: readonly SwipeDirection[] = ['top', 'left', 'right'];
const DESKTOP_BOTTOM_SWIPE_DIRECTIONS: readonly SwipeDirection[] = ['bottom', 'right'];
const DESKTOP_TOP_SWIPE_DIRECTIONS: readonly SwipeDirection[] = ['top', 'right'];

function subscribeMediaQuery(query: string, onChange: () => void) {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const media = window.matchMedia(query);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

function getMediaQuerySnapshot(query: string) {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(query).matches;
}

function subscribeCompactViewport(onChange: () => void) {
  return subscribeMediaQuery(COMPACT_MEDIA_QUERY, onChange);
}

function getCompactViewportSnapshot() {
  return getMediaQuerySnapshot(COMPACT_MEDIA_QUERY);
}

function subscribeReducedMotion(onChange: () => void) {
  return subscribeMediaQuery(REDUCED_MOTION_QUERY, onChange);
}

function getReducedMotionSnapshot() {
  return getMediaQuerySnapshot(REDUCED_MOTION_QUERY);
}

function measureNaturalToastHeight(host: HTMLElement): number {
  const card = host.querySelector<HTMLElement>('.bb-app-toast');
  const body = host.querySelector<HTMLElement>('.bb-app-toast-body');
  if (!card || !body) return host.getBoundingClientRect().height;
  const style = window.getComputedStyle(card);
  const verticalChrome =
    (Number.parseFloat(style.paddingTop) || 0) +
    (Number.parseFloat(style.paddingBottom) || 0) +
    (Number.parseFloat(style.borderTopWidth) || 0) +
    (Number.parseFloat(style.borderBottomWidth) || 0);
  return Math.ceil(body.getBoundingClientRect().height + verticalChrome);
}

interface ExitingToastEntry {
  key: string;
  item: ToastRecord;
  offset: number;
  initialHeight: number;
  front: boolean;
  swipeDirection?: SwipeDirection;
}

function ToastItemHost({
  item,
  index,
  total,
  yPosition,
  expanded,
  visible,
  offset,
  frontHeight,
  initialHeight,
  paused,
  reducedMotion,
  swipeDirections,
  removed = false,
  exitSwipeDirection,
  onHeightChange,
  onSwipingChange,
  onDismiss,
  onAutoClose,
}: {
  item: ToastRecord;
  index: number;
  total: number;
  yPosition: 'top' | 'bottom';
  expanded: boolean;
  visible: boolean;
  offset: number;
  frontHeight?: number;
  initialHeight?: number;
  paused: boolean;
  reducedMotion: boolean;
  swipeDirections: readonly SwipeDirection[];
  removed?: boolean;
  exitSwipeDirection?: SwipeDirection;
  onHeightChange?: (id: string, height: number) => void;
  onSwipingChange?: (swiping: boolean) => void;
  onDismiss: (id: string | number, swipeDirection?: SwipeDirection) => void;
  onAutoClose: (id: string | number) => void;
}) {
  const hostRef = React.useRef<HTMLDivElement | null>(null);
  const remainingRef = React.useRef(item.duration);
  const startedAtRef = React.useRef<number | null>(null);
  const [mounted, setMounted] = React.useState(reducedMotion || removed);
  const [swiping, setSwiping] = React.useState(false);

  const pointerStartRef = React.useRef<{
    x: number;
    y: number;
    pointerId: number;
    time: number;
    axis: 'x' | 'y' | null;
    button: Element | null;
    dragged: boolean;
  } | null>(null);
  const suppressedClickRef = React.useRef<Element | null>(null);

  React.useEffect(() => {
    if (reducedMotion || removed) {
      setMounted(true);
      return;
    }
    const raf = window.requestAnimationFrame(() => setMounted(true));
    return () => window.cancelAnimationFrame(raf);
  }, [reducedMotion, removed]);

  React.useLayoutEffect(() => {
    if (removed || !onHeightChange) return;
    const host = hostRef.current;
    if (!host) return;
    const idKey = String(item.id);
    const update = () => {
      const next = measureNaturalToastHeight(host);
      if (next > 0) onHeightChange(idKey, next);
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    const body = host.querySelector('.bb-app-toast-body');
    observer.observe(body ?? host);
    return () => observer.disconnect();
  }, [item.id, item.title, item.description, item.action, item.cancel, removed, onHeightChange]);

  React.useEffect(() => {
    remainingRef.current = item.duration;
  }, [item.id, item.duration, item.createdAt]);

  React.useEffect(() => {
    if (removed || !Number.isFinite(item.duration) || item.duration <= 0) return;
    if (paused) {
      if (startedAtRef.current !== null) {
        const elapsed = Date.now() - startedAtRef.current;
        remainingRef.current = Math.max(0, remainingRef.current - elapsed);
        startedAtRef.current = null;
      }
      return;
    }

    startedAtRef.current = Date.now();
    const delay = Math.max(0, remainingRef.current);
    const timer = window.setTimeout(() => {
      startedAtRef.current = null;
      onAutoClose(item.id);
    }, delay);

    return () => {
      window.clearTimeout(timer);
      if (startedAtRef.current !== null) {
        const elapsed = Date.now() - startedAtRef.current;
        remainingRef.current = Math.max(0, remainingRef.current - elapsed);
        startedAtRef.current = null;
      }
    };
  }, [item.id, item.duration, item.createdAt, paused, removed, onAutoClose]);

  const resetSwipe = React.useCallback(() => {
    pointerStartRef.current = null;
    setSwiping(false);
    onSwipingChange?.(false);
    const host = hostRef.current;
    if (host) {
      host.style.setProperty('--swipe-amount-x', '0px');
      host.style.setProperty('--swipe-amount-y', '0px');
    }
  }, [onSwipingChange]);

  const handleClickCapture = (event: React.MouseEvent<HTMLDivElement>) => {
    const suppressed = suppressedClickRef.current;
    if (!suppressed || !(event.target instanceof Node) || !suppressed.contains(event.target)) return;
    suppressedClickRef.current = null;
    event.preventDefault();
    event.stopPropagation();
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (removed || !item.dismissible || event.button === 2) return;
    const interactiveTarget =
      event.target instanceof Element ? event.target.closest('button, a[href]') : null;
    if (interactiveTarget && event.pointerType !== 'touch') return;
    resetSwipe();
    try {
      (interactiveTarget ?? event.currentTarget).setPointerCapture(event.pointerId);
    } catch {
      // Ignore synthetic pointer events without capture support.
    }
    setSwiping(true);
    onSwipingChange?.(true);
    pointerStartRef.current = {
      x: event.clientX,
      y: event.clientY,
      pointerId: event.pointerId,
      time: Date.now(),
      axis: null,
      button: interactiveTarget,
      dragged: false,
    };
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = pointerStartRef.current;
    const host = hostRef.current;
    if (!start || !host || start.pointerId !== event.pointerId || !item.dismissible) return;
    const selection = window.getSelection?.()?.toString();
    if (selection && selection.length > 0) return;

    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (start.button && Math.max(Math.abs(dx), Math.abs(dy)) > 4) {
      start.dragged = true;
    }
    if (start.axis === null && (Math.abs(dx) > 1 || Math.abs(dy) > 1)) {
      start.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
    }

    let swipeX = 0;
    let swipeY = 0;
    if (start.axis === 'x') {
      const dir: SwipeDirection = dx >= 0 ? 'right' : 'left';
      swipeX = swipeDirections.includes(dir) ? dx : dx * 0.15;
    } else if (start.axis === 'y') {
      const dir: SwipeDirection = dy >= 0 ? 'bottom' : 'top';
      swipeY = swipeDirections.includes(dir) ? dy : dy * 0.15;
    }
    host.style.setProperty('--swipe-amount-x', `${swipeX}px`);
    host.style.setProperty('--swipe-amount-y', `${swipeY}px`);
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = pointerStartRef.current;
    const host = hostRef.current;
    if (!start || start.pointerId !== event.pointerId || !item.dismissible) return;

    if (start.dragged && start.button) {
      suppressedClickRef.current = start.button;
      window.setTimeout(() => {
        suppressedClickRef.current = null;
      }, 0);
    }

    const swipeX = Number.parseFloat(host?.style.getPropertyValue('--swipe-amount-x') || '0') || 0;
    const swipeY = Number.parseFloat(host?.style.getPropertyValue('--swipe-amount-y') || '0') || 0;
    const elapsed = Math.max(1, Date.now() - start.time);
    const amount = start.axis === 'x' ? swipeX : swipeY;
    const velocity = Math.abs(amount) / elapsed;
    const dir: SwipeDirection | undefined =
      start.axis === 'x'
        ? swipeX >= 0
          ? 'right'
          : 'left'
        : start.axis === 'y'
          ? swipeY >= 0
            ? 'bottom'
            : 'top'
          : undefined;

    if (
      dir &&
      swipeDirections.includes(dir) &&
      (Math.abs(amount) >= SWIPE_DISMISS_THRESHOLD || velocity > SWIPE_VELOCITY_THRESHOLD)
    ) {
      pointerStartRef.current = null;
      setSwiping(false);
      onSwipingChange?.(false);
      onDismiss(item.id, dir);
      return;
    }

    resetSwipe();
  };

  const handlePointerCancel = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = pointerStartRef.current;
    if (start && start.pointerId === event.pointerId) resetSwipe();
  };

  const front = index === 0;
  const hostStyle: React.CSSProperties = {
    '--z-index': total - index,
    '--toasts-before': index,
    '--offset': `${offset}px`,
    ...(frontHeight !== undefined ? { '--front-height': `${frontHeight}px` } : {}),
    ...(initialHeight !== undefined ? { '--initial-height': `${initialHeight}px` } : {}),
  } as React.CSSProperties;

  return (
    <div
      ref={hostRef}
      data-bb-toast-item=""
      data-y-position={yPosition}
      data-front={front ? 'true' : 'false'}
      data-expanded={expanded ? 'true' : 'false'}
      data-mounted={mounted ? 'true' : 'false'}
      data-visible={visible ? 'true' : 'false'}
      data-swiping={swiping ? 'true' : 'false'}
      data-removed={removed ? 'true' : 'false'}
      data-swipe-out={removed && exitSwipeDirection ? 'true' : 'false'}
      data-swipe-direction={exitSwipeDirection}
      aria-hidden={removed ? 'true' : undefined}
      style={hostStyle}
      onClickCapture={handleClickCapture}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onLostPointerCapture={handlePointerCancel}
    >
      <AppToastContent
        id={item.id}
        tone={item.tone}
        title={item.title}
        description={item.description}
        action={item.action}
        cancel={item.cancel}
        dismissible={item.dismissible}
        className={item.className}
        onDismiss={() => onDismiss(item.id)}
      />
    </div>
  );
}

export interface ToasterProps {
  store?: ToastStore;
  position?: ToasterPosition;
  ariaLabel?: string;
  className?: string;
}

export function Toaster({
  store = defaultToastStore,
  position,
  ariaLabel = '通知提示',
  className,
}: ToasterProps) {
  const toasts = React.useSyncExternalStore(store.subscribe, store.getToasts, store.getToasts);
  const compact = React.useSyncExternalStore(
    subscribeCompactViewport,
    getCompactViewportSnapshot,
    () => false,
  );
  const reducedMotion = React.useSyncExternalStore(
    subscribeReducedMotion,
    getReducedMotionSnapshot,
    () => false,
  );
  const [hovered, setHovered] = React.useState(false);
  const [focused, setFocused] = React.useState(false);
  const [swipingAny, setSwipingAny] = React.useState(false);
  const [heights, setHeights] = React.useState<Record<string, number>>({});
  const [exiting, setExiting] = React.useState<ExitingToastEntry[]>([]);

  const prevToastsRef = React.useRef<readonly ToastRecord[]>(toasts);
  const heightsRef = React.useRef<Record<string, number>>(heights);
  const pendingSwipeDirRef = React.useRef<Map<string, SwipeDirection>>(new Map());
  const exitTimersRef = React.useRef<Map<string, number>>(new Map());

  heightsRef.current = heights;

  const effectivePosition: ToasterPosition = position ?? 'top-center';
  const yPosition: 'top' | 'bottom' = effectivePosition === 'bottom-right' ? 'bottom' : 'top';
  const swipeDirections =
    effectivePosition === 'top-center' || compact
      ? COMPACT_SWIPE_DIRECTIONS
      : yPosition === 'bottom'
        ? DESKTOP_BOTTOM_SWIPE_DIRECTIONS
        : DESKTOP_TOP_SWIPE_DIRECTIONS;

  // Visual stack order matches Sonner / GetBB: newest toast at index 0 (front).
  const orderedToasts = React.useMemo(() => [...toasts].reverse(), [toasts]);

  const expanded = (hovered || focused) && orderedToasts.length > 1;
  const paused = hovered || focused || swipingAny;

  React.useEffect(() => {
    if (orderedToasts.length <= 1) {
      setHovered(false);
      setFocused(false);
    }
  }, [orderedToasts.length]);

  // Track removed toasts for brief exit animation (skipped under reduced motion).
  React.useEffect(() => {
    const prev = prevToastsRef.current;
    prevToastsRef.current = toasts;
    if (reducedMotion) {
      setExiting((existing) => (existing.length > 0 ? [] : existing));
      return;
    }

    const currentIds = new Set(toasts.map((item) => String(item.id)));
    const prevOrdered = [...prev].reverse();
    const newlyRemoved: ExitingToastEntry[] = [];
    let runningOffset = 0;

    for (let idx = 0; idx < prevOrdered.length; idx += 1) {
      const item = prevOrdered[idx];
      if (!item) continue;
      const idKey = String(item.id);
      const itemHeight = heightsRef.current[idKey] ?? 68;
      if (!currentIds.has(idKey)) {
        const swipeDirection = pendingSwipeDirRef.current.get(idKey);
        pendingSwipeDirRef.current.delete(idKey);
        newlyRemoved.push({
          key: `exit-${idKey}-${item.createdAt}`,
          item,
          offset: runningOffset,
          initialHeight: itemHeight,
          front: idx === 0,
          swipeDirection,
        });
      }
      runningOffset += itemHeight + TOAST_STACK_GAP;
    }

    if (newlyRemoved.length === 0) return;

    setExiting((existing) => [...existing, ...newlyRemoved]);
    for (const entry of newlyRemoved) {
      const timer = window.setTimeout(() => {
        exitTimersRef.current.delete(entry.key);
        setExiting((existing) => existing.filter((candidate) => candidate.key !== entry.key));
      }, EXIT_DURATION_MS);
      exitTimersRef.current.set(entry.key, timer);
    }
  }, [toasts, reducedMotion]);

  React.useEffect(() => {
    const timers = exitTimersRef.current;
    return () => {
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
    };
  }, []);

  const handleHeightChange = React.useCallback((idKey: string, nextHeight: number) => {
    setHeights((prev) => (prev[idKey] === nextHeight ? prev : { ...prev, [idKey]: nextHeight }));
  }, []);

  const handleDismiss = React.useCallback(
    (id: string | number, swipeDirection?: SwipeDirection) => {
      if (swipeDirection) {
        pendingSwipeDirRef.current.set(String(id), swipeDirection);
      }
      store.dismiss(id, 'manual');
    },
    [store],
  );

  const handleAutoClose = React.useCallback((id: string | number) => store.dismiss(id, 'auto'), [store]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape') return;
    for (let index = toasts.length - 1; index >= 0; index -= 1) {
      const candidate = toasts[index];
      if (candidate?.dismissible) {
        event.preventDefault();
        store.dismiss(candidate.id, 'manual');
        return;
      }
    }
  };

  if (orderedToasts.length === 0 && exiting.length === 0) return null;

  const frontId = orderedToasts[0] ? String(orderedToasts[0].id) : undefined;
  const frontHeight = frontId !== undefined ? heights[frontId] : undefined;

  const offsets: number[] = [];
  let expandedTotalHeight = 0;
  for (let index = 0; index < orderedToasts.length; index += 1) {
    offsets.push(expandedTotalHeight);
    const idKey = String(orderedToasts[index]!.id);
    const h = heights[idKey];
    if (h !== undefined) {
      expandedTotalHeight += h + (index < orderedToasts.length - 1 ? TOAST_STACK_GAP : 0);
    }
  }

  const collapsedVisibleCount = Math.min(orderedToasts.length, VISIBLE_COLLAPSED_TOASTS);
  const collapsedHeight =
    frontHeight !== undefined
      ? frontHeight + Math.max(0, collapsedVisibleCount - 1) * TOAST_STACK_GAP
      : undefined;
  const toasterHeight = expanded
    ? expandedTotalHeight > 0
      ? expandedTotalHeight
      : undefined
    : collapsedHeight;

  const regionStyle: React.CSSProperties =
    toasterHeight !== undefined
      ? ({ '--toaster-height': `${toasterHeight}px` } as React.CSSProperties)
      : {};

  return (
    <div
      role="region"
      aria-label={ariaLabel}
      data-bb-toaster=""
      data-toaster-position={effectivePosition}
      data-expanded={expanded ? 'true' : 'false'}
      style={regionStyle}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setFocused(false);
        }
      }}
      onKeyDown={handleKeyDown}
      className={cn(className)}
    >
      {exiting.map((entry) => (
        <ToastItemHost
          key={entry.key}
          item={entry.item}
          index={entry.front ? 0 : 1}
          total={orderedToasts.length + 1}
          yPosition={yPosition}
          expanded={expanded}
          visible
          offset={entry.offset}
          frontHeight={frontHeight ?? entry.initialHeight}
          initialHeight={entry.initialHeight}
          paused
          reducedMotion={reducedMotion}
          swipeDirections={swipeDirections}
          removed
          exitSwipeDirection={entry.swipeDirection}
          onDismiss={handleDismiss}
          onAutoClose={handleAutoClose}
        />
      ))}
      {orderedToasts.map((item, index) => {
        const idKey = String(item.id);
        const isVisible = expanded || index < VISIBLE_COLLAPSED_TOASTS;
        return (
          <ToastItemHost
            key={idKey}
            item={item}
            index={index}
            total={orderedToasts.length}
            yPosition={yPosition}
            expanded={expanded}
            visible={isVisible}
            offset={offsets[index] ?? 0}
            frontHeight={frontHeight}
            initialHeight={heights[idKey]}
            paused={paused}
            reducedMotion={reducedMotion}
            swipeDirections={swipeDirections}
            onHeightChange={handleHeightChange}
            onSwipingChange={setSwipingAny}
            onDismiss={handleDismiss}
            onAutoClose={handleAutoClose}
          />
        );
      })}
    </div>
  );
}
