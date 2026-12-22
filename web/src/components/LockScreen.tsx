import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../api/client';
import { verifyOwnPassword } from '../api/operations';
import { useBranding } from '../features/settings/branding';
import { useWorkspace } from '../state/workspace';
import { AccountAvatar } from './AccountAvatar';
import { AlertBanner, appToast, BrandMark, Button, Icon, Input } from './ui';

const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

function formatClock(now: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    hours: pad(now.getHours()),
    minutes: pad(now.getMinutes()),
    seconds: pad(now.getSeconds()),
    dateText: `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 ${WEEKDAYS[now.getDay()]}`,
  };
}

/**
 * Monitors user idle activity and Alt+L shortcut to trigger HotGo-style screen lock.
 */
export function useIdleLockScreen(enabled: boolean) {
  const locked = useWorkspace((s) => s.locked);
  const lockAutoMinutes = useWorkspace((s) => s.lockAutoMinutes);
  const lockScreen = useWorkspace((s) => s.lockScreen);

  // Global Alt+L shortcut (avoid stealing keystrokes from xterm terminal sessions)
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

  // Idle auto-lock timer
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
  const brand = useBranding();
  const locked = useWorkspace((s) => s.locked);
  const unlockScreen = useWorkspace((s) => s.unlockScreen);

  const [now, setNow] = useState(() => new Date());
  const [stage, setStage] = useState<'clock' | 'unlock'>('clock');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!locked) {
      setStage('clock');
      setPassword('');
      setError('');
      setShowPassword(false);
      return;
    }
    setNow(new Date());
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, [locked]);

  // Press any key on clock screen to reveal unlock form; Escape returns to clock screen
  useEffect(() => {
    if (!locked) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (stage === 'clock') {
        if (event.key === 'Shift' || event.key === 'Control' || event.key === 'Alt' || event.key === 'Meta') {
          return;
        }
        setStage('unlock');
      } else if (event.key === 'Escape' && !submitting) {
        event.preventDefault();
        setStage('clock');
        setError('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [locked, stage, submitting]);

  useEffect(() => {
    if (locked && stage === 'unlock') {
      const frame = window.requestAnimationFrame(() => inputRef.current?.focus());
      return () => window.cancelAnimationFrame(frame);
    }
  }, [locked, stage]);

  if (!locked) return null;

  const clock = formatClock(now);
  const displayName = realName || username;

  async function handleUnlock(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    if (!password) {
      setError('请输入登录密码以解锁屏幕');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await verifyOwnPassword(token, password);
      setPassword('');
      unlockScreen();
      appToast.success('屏幕已解锁');
    } catch (err) {
      if (err instanceof ApiError && err.code === 401) {
        unlockScreen();
        onSessionExpired();
        return;
      }
      setError(err instanceof ApiError ? err.message : '密码校验失败，请重试');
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
      className="fixed inset-0 z-[100] flex flex-col justify-between overflow-hidden bg-[#0c0f17]/95 text-white backdrop-blur-xl select-none"
      style={{
        backgroundImage:
          'radial-gradient(circle at 20% 20%, color-mix(in srgb, var(--primary) 26%, transparent), transparent 52%), radial-gradient(circle at 80% 80%, rgba(59, 130, 246, 0.16), transparent 48%)',
      }}
    >
      {/* Top bar */}
      <header className="flex items-center justify-between px-6 py-5">
        <div className="flex items-center gap-2.5 text-sm font-semibold tracking-tight text-white/90">
          <BrandMark size={24} src={brand.logoUrl} />
          <span>{brand.name}</span>
        </div>
        <button
          type="button"
          onClick={() => {
            unlockScreen();
            onLogout();
          }}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-white/15 bg-white/8 px-3 py-1.5 text-xs font-medium text-white/85 transition-colors hover:bg-white/15 hover:text-white"
        >
          <Icon name="logout" size={13} />
          <span>切换账号</span>
        </button>
      </header>

      {/* Center stage */}
      <div className="flex flex-1 items-center justify-center px-4">
        {stage === 'clock' ? (
          <button
            type="button"
            onClick={() => setStage('unlock')}
            className="group flex cursor-pointer flex-col items-center gap-6 rounded-2xl px-10 py-8 text-center transition-transform focus-visible:outline-2 focus-visible:outline-white/70"
          >
            <div className="flex items-center gap-3 font-mono text-6xl font-bold tracking-tight tabular-nums sm:text-8xl">
              <span className="rounded-2xl border border-white/12 bg-white/8 px-5 py-4 shadow-2xl backdrop-blur-md">
                {clock.hours}
              </span>
              <span className="text-white/45">:</span>
              <span className="rounded-2xl border border-white/12 bg-white/8 px-5 py-4 shadow-2xl backdrop-blur-md">
                {clock.minutes}
              </span>
              <span className="hidden text-white/45 sm:inline">:</span>
              <span className="hidden rounded-2xl border border-white/10 bg-white/6 px-5 py-4 text-white/75 shadow-2xl backdrop-blur-md sm:inline">
                {clock.seconds}
              </span>
            </div>
            <div className="text-base font-medium tracking-wide text-white/75 sm:text-lg">
              {clock.dateText}
            </div>
            <div className="mt-2 inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-4 py-1.5 text-xs text-white/85 transition-colors group-hover:bg-white/20">
              <Icon name="shield" size={13} />
              <span>点击屏幕或按任意键输入密码解锁</span>
            </div>
          </button>
        ) : (
          <div className="w-full max-w-sm rounded-2xl border border-white/15 bg-[#141824]/90 p-6 text-white shadow-2xl backdrop-blur-xl">
            <div className="flex flex-col items-center text-center">
              <div className="mb-3 flex size-14 items-center justify-center overflow-hidden rounded-full ring-2 ring-white/20">
                <AccountAvatar memberID={memberId} avatar={avatar} />
              </div>
              <h2 className="text-base font-semibold text-white">{displayName}</h2>
              <p className="mt-0.5 text-xs text-white/55">@{username} · 屏幕已锁定</p>
            </div>

            <form className="mt-5 space-y-3" onSubmit={handleUnlock}>
              {error && (
                <AlertBanner tone="destructive" icon={<Icon name="alert" size={14} />}>
                  {error}
                </AlertBanner>
              )}
              <div className="relative">
                <Input
                  ref={inputRef}
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  placeholder="请输入当前账号登录密码"
                  aria-label="锁屏解锁密码"
                  value={password}
                  disabled={submitting}
                  onChange={(e) => {
                    setError('');
                    setPassword(e.target.value);
                  }}
                  className="h-9 border-white/15 bg-white/10 pr-9 text-sm text-white placeholder:text-white/45 focus-visible:border-white/40"
                />
                <button
                  type="button"
                  aria-label={showPassword ? '隐藏密码' : '显示密码'}
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer text-white/60 hover:text-white"
                >
                  <Icon name={showPassword ? 'eyeOff' : 'eye'} size={15} />
                </button>
              </div>
              <Button kind="primary" type="submit" disabled={submitting} className="h-9 w-full">
                {submitting ? '正在校验密码…' : '解锁进入系统'}
              </Button>
            </form>

            <div className="mt-4 flex items-center justify-between text-xs text-white/60">
              <button
                type="button"
                disabled={submitting}
                onClick={() => {
                  setStage('clock');
                  setError('');
                }}
                className="cursor-pointer transition-colors hover:text-white"
              >
                返回时钟屏
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => {
                  unlockScreen();
                  onLogout();
                }}
                className="cursor-pointer transition-colors hover:text-white"
              >
                退出登录
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Bottom bar */}
      <footer className="flex items-center justify-between px-6 py-4 text-xs text-white/45">
        <span>{displayName} · 会话受密码保护</span>
        <span className="tabular-nums">{clock.hours}:{clock.minutes}</span>
      </footer>
    </div>
  );
}
