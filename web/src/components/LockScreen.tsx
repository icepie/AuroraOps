import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../api/client';
import { verifyOwnPassword } from '../api/operations';
import { useWorkspace } from '../state/workspace';
import { AccountAvatar } from './AccountAvatar';
import { appToast, Icon, cn } from './ui';

const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

function formatClock(now: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    timeText: `${pad(now.getHours())}:${pad(now.getMinutes())}`,
    dateText: `${now.getMonth() + 1}月${now.getDate()}日 ${WEEKDAYS[now.getDay()]}`,
  };
}

/**
 * Monitors user idle activity and Alt+L shortcut to trigger screen lock.
 */
export function useIdleLockScreen(enabled: boolean) {
  const locked = useWorkspace((s) => s.locked);
  const lockAutoMinutes = useWorkspace((s) => s.lockAutoMinutes);
  const lockScreen = useWorkspace((s) => s.lockScreen);

  useEffect(() => {
    if (!enabled || locked) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'l') {
        const activeEl = document.activeElement;
        if (activeEl instanceof HTMLElement && activeEl.closest('.xterm')) return;
        event.preventDefault();
        lockScreen();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabled, locked, lockScreen]);

  useEffect(() => {
    if (!enabled || locked || lockAutoMinutes <= 0) return;
    const timeoutMs = lockAutoMinutes * 60_000;
    let timer = window.setTimeout(lockScreen, timeoutMs);
    let lastReset = Date.now();

    const reset = () => {
      const now = Date.now();
      if (now - lastReset < 1000) return;
      lastReset = now;
      window.clearTimeout(timer);
      timer = window.setTimeout(lockScreen, timeoutMs);
    };

    const events: (keyof WindowEventMap)[] = ['pointerdown', 'keydown', 'mousemove', 'wheel', 'touchstart'];
    for (const evt of events) {
      window.addEventListener(evt, reset, { passive: true });
    }
    return () => {
      window.clearTimeout(timer);
      for (const evt of events) {
        window.removeEventListener(evt, reset);
      }
    };
  }, [enabled, locked, lockAutoMinutes, lockScreen]);
}

export function LockScreen({
  memberId,
  username,
  realName,
  avatar,
  token,
  onLogout,
  onSessionExpired,
}: {
  memberId: number;
  username: string;
  realName: string;
  avatar?: string;
  token: string;
  onLogout: () => void;
  onSessionExpired: () => void;
}) {
  const locked = useWorkspace((s) => s.locked);
  const unlockScreen = useWorkspace((s) => s.unlockScreen);

  const [now, setNow] = useState(() => new Date());
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!locked) {
      setPassword('');
      setError('');
      return;
    }
    setNow(new Date());
    const id = window.setInterval(() => setNow(new Date()), 1000);
    const frame = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => {
      window.clearInterval(id);
      window.cancelAnimationFrame(frame);
    };
  }, [locked]);

  if (!locked) return null;

  const clock = formatClock(now);
  const displayName = realName || username;

  async function handleUnlock(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    if (!password) {
      setError('请输入登录密码');
      inputRef.current?.focus();
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await verifyOwnPassword(token, password);
      setPassword('');
      unlockScreen();
      appToast.success('已解锁');
    } catch (err) {
      if (err instanceof ApiError && err.code === 401) {
        unlockScreen();
        onSessionExpired();
        return;
      }
      setError(err instanceof ApiError ? err.message : '密码不正确');
      inputRef.current?.select();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="屏幕已锁定"
      data-lock-screen=""
      className="fixed inset-0 z-[100] flex flex-col items-center justify-center bg-background/95 px-6 text-foreground backdrop-blur-xl select-none"
    >
      <div className="flex w-full max-w-[280px] flex-col items-center">
        {/* Quiet minimal clock */}
        <div className="mb-10 text-center">
          <div className="font-sans text-5xl font-light tracking-tight text-foreground tabular-nums">
            {clock.timeText}
          </div>
          <div className="mt-1.5 text-xs text-subtle-foreground">{clock.dateText}</div>
        </div>

        {/* Avatar & name */}
        <div className="mb-5 flex flex-col items-center">
          <div className="overflow-hidden rounded-full ring-1 ring-border">
            <AccountAvatar memberID={memberId} avatar={avatar} size={56} rounded />
          </div>
          <div className="mt-3 text-sm font-medium text-foreground">{displayName}</div>
        </div>

        {/* Single-row password input + inline submit */}
        <form className="w-full" onSubmit={handleUnlock}>
          <div
            className={cn(
              'flex h-10 items-center rounded-lg border bg-card pl-3 pr-1 transition-colors focus-within:border-ring',
              error ? 'border-destructive' : 'border-border',
            )}
          >
            <input
              ref={inputRef}
              type="password"
              autoComplete="current-password"
              placeholder="输入登录密码解锁"
              aria-label="锁屏解锁密码"
              value={password}
              disabled={submitting}
              onChange={(e) => {
                setError('');
                setPassword(e.target.value);
              }}
              className="h-full w-full min-w-0 border-0 bg-transparent text-sm text-foreground placeholder:text-subtle-foreground focus:outline-none"
            />
            <button
              type="submit"
              disabled={submitting}
              aria-label="解锁"
              className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md bg-primary text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              <Icon name="next" size={15} />
            </button>
          </div>
          {error && (
            <p role="alert" className="mt-2 text-center text-xs text-destructive-text">
              {error}
            </p>
          )}
        </form>

        {/* Single quiet escape hatch */}
        <button
          type="button"
          disabled={submitting}
          onClick={() => {
            unlockScreen();
            onLogout();
          }}
          className="mt-6 cursor-pointer text-xs text-subtle-foreground transition-colors hover:text-foreground"
        >
          切换账号
        </button>
      </div>
    </div>
  );
}
