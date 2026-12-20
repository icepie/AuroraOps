/* Adapted from get-bb/bb@feac1ee3f2bd688486932c96b30e91faefe5bd5f
 * apps/app/src/components/ui/app-toast.tsx, app-toast-runtime.ts, AppToasterView.tsx,
 * and packages/shared-ui/src/components/ui/activity-motion.tsx
 * (MIT, Michael Yong); see LICENSE.MIT. */
import * as React from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import Alert02Icon from '@hugeicons/core-free-icons/Alert02Icon';
import AlertCircleIcon from '@hugeicons/core-free-icons/AlertCircleIcon';
import Cancel01Icon from '@hugeicons/core-free-icons/Cancel01Icon';
import CheckmarkCircle02Icon from '@hugeicons/core-free-icons/CheckmarkCircle02Icon';
import InformationCircleIcon from '@hugeicons/core-free-icons/InformationCircleIcon';
import Loading03Icon from '@hugeicons/core-free-icons/Loading03Icon';
import { BBButton } from './button';
import { cn } from './utils';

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

const toneIconMap = {
  message: InformationCircleIcon,
  success: CheckmarkCircle02Icon,
  warning: Alert02Icon,
  error: AlertCircleIcon,
  loading: Loading03Icon,
} as const;

const toneAccentClassMap: Record<AppToastTone, string> = {
  message: 'text-foreground',
  success: 'text-success-foreground',
  warning: 'text-warning-text',
  error: 'text-destructive-text',
  loading: 'text-muted-foreground',
};

const toneSurfaceClassMap: Record<AppToastTone, string> = {
  message: 'border-border',
  success: 'border-surface-success-border',
  warning: 'border-surface-warning-border',
  error: 'border-surface-destructive-border',
  loading: 'border-border',
};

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
      className={cn(
        'h-auto shrink-0 px-0 py-0 text-xs underline underline-offset-4',
        priority === 'primary' ? 'text-foreground' : 'text-muted-foreground',
      )}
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
        'pointer-events-auto w-[min(22.25rem,calc(100vw-2rem))] shrink-0 rounded-lg border bg-popover px-3.5 py-3 text-popover-foreground shadow-[var(--bb-shadow-overlay)]',
        toneSurfaceClassMap[tone],
        className,
      )}
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <span
          className={cn('mt-0.5 flex size-4 shrink-0 items-center justify-center', toneAccentClassMap[tone])}
          data-motion={tone === 'loading' ? 'spin' : undefined}
          aria-hidden="true"
        >
          <HugeiconsIcon
            icon={toneIconMap[tone]}
            size={16}
            strokeWidth={1.8}
            className={cn(tone === 'loading' && 'is-spinning')}
            aria-hidden="true"
            focusable="false"
          />
        </span>

        <div className="min-w-0 flex-1">
          <div
            data-testid="app-toast-title"
            className="line-clamp-4 whitespace-pre-wrap break-words text-sm font-medium leading-5 text-foreground [overflow-wrap:anywhere]"
          >
            {title}
          </div>
          {(description || hasActions) && (
            <div className="mt-1 flex min-w-0 flex-col items-start gap-1.5 text-xs leading-5 text-muted-foreground">
              {description && (
                <div
                  data-testid="app-toast-description"
                  className="line-clamp-4 whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
                >
                  {description}
                </div>
              )}
              {hasActions && (
                <div className="flex flex-wrap items-center gap-3 pt-0.5">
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
            className="-mr-1 -mt-1 size-6 shrink-0 text-muted-foreground hover:text-foreground"
            aria-label="关闭通知"
            onClick={dismissSelf}
          >
            <HugeiconsIcon icon={Cancel01Icon} size={14} strokeWidth={1.8} aria-hidden="true" focusable="false" />
          </BBButton>
        )}
      </div>
    </div>
  );
}

const COMPACT_MEDIA_QUERY = '(max-width: 767px)';

function subscribeCompactViewport(onChange: () => void) {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const media = window.matchMedia(COMPACT_MEDIA_QUERY);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

function getCompactViewportSnapshot() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(COMPACT_MEDIA_QUERY).matches;
}

function ToastItemHost({
  item,
  paused,
  onDismiss,
  onAutoClose,
}: {
  item: ToastRecord;
  paused: boolean;
  onDismiss: (id: string | number) => void;
  onAutoClose: (id: string | number) => void;
}) {
  const remainingRef = React.useRef(item.duration);
  const startedAtRef = React.useRef<number | null>(null);

  React.useEffect(() => {
    remainingRef.current = item.duration;
  }, [item.id, item.duration, item.createdAt]);

  React.useEffect(() => {
    if (!Number.isFinite(item.duration) || item.duration <= 0) return;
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
  }, [item.id, item.duration, item.createdAt, paused, onAutoClose]);

  return (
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
  const [paused, setPaused] = React.useState(false);

  const effectivePosition: ToasterPosition = position ?? (compact ? 'top-center' : 'bottom-right');

  const handleDismiss = React.useCallback((id: string | number) => store.dismiss(id, 'manual'), [store]);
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

  if (toasts.length === 0) return null;

  const positionClass =
    effectivePosition === 'top-center'
      ? 'top-[calc(env(safe-area-inset-top,0px)+var(--bb-app-chrome-row-height)+12px)] left-1/2 -translate-x-1/2 items-center'
      : effectivePosition === 'top-right'
        ? 'top-[calc(env(safe-area-inset-top,0px)+var(--bb-app-chrome-row-height)+12px)] right-4 items-end'
        : 'bottom-4 right-4 items-end';

  return (
    <div
      role="region"
      aria-label={ariaLabel}
      data-toaster-position={effectivePosition}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setPaused(false);
        }
      }}
      onKeyDown={handleKeyDown}
      className={cn(
        'pointer-events-none fixed z-[80] flex max-w-[calc(100vw-2rem)] flex-col gap-2',
        positionClass,
        className,
      )}
    >
      {toasts.map((item) => (
        <ToastItemHost
          key={String(item.id)}
          item={item}
          paused={paused}
          onDismiss={handleDismiss}
          onAutoClose={handleAutoClose}
        />
      ))}
    </div>
  );
}
