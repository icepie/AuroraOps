import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { allowsCredentials } from '../../api/client';
import { AlertBanner, Button, Checkbox, Icon, Input, Tooltip } from '../../components/ui';
import { FormField } from '../../components/patterns';
import { LoginFrame } from './LoginFrame';
import { defaultLoginAppearance, useLoginAppearanceQuery } from '../settings/login-appearance';
import { useBranding } from '../settings/branding';
import { safeReturnTo } from '../../state/access-model';
import { useSession } from '../../state/session';
import { consumePasswordChanged } from '../profile/data';

const REMEMBER_PREF_KEY = 'auroraops.login.remember';
const SAVED_USERNAME_KEY = 'auroraops.login.username';

function readRememberPref(): boolean {
  try {
    return window.localStorage.getItem(REMEMBER_PREF_KEY) !== '0';
  } catch {
    return true;
  }
}

function readSavedUsername(): string {
  try {
    if (window.localStorage.getItem(REMEMBER_PREF_KEY) === '0') return '';
    return (window.localStorage.getItem(SAVED_USERNAME_KEY) ?? '').slice(0, 64);
  } catch {
    return '';
  }
}

export function LoginPage() {
  const { session, login } = useSession();
  const brand = useBranding();
  const appearance = useLoginAppearanceQuery().data ?? defaultLoginAppearance;
  const location = useLocation();
  const [remember, setRemember] = useState<boolean>(() => readRememberPref());
  const [username, setUsername] = useState<string>(() => readSavedUsername());
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [busy, setBusy] = useState(false);
  const [passwordChanged, setPasswordChanged] = useState(false);

  useEffect(() => {
    if (consumePasswordChanged()) setPasswordChanged(true);
  }, []);

  const secure = allowsCredentials(new URL(window.location.href));
  const state = location.state as { returnTo?: string; reason?: string } | null;
  const destination = safeReturnTo(state?.returnTo);

  if (session) return <Navigate to={destination} replace />;

  function handleRememberChange(checked: boolean) {
    setRemember(checked);
    try {
      window.localStorage.setItem(REMEMBER_PREF_KEY, checked ? '1' : '0');
      if (!checked) window.localStorage.removeItem(SAVED_USERNAME_KEY);
    } catch {
      /* ignore storage errors */
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!secure || busy) return;
    const trimmed = username.trim();
    if (!trimmed) {
      setSubmitError('请输入用户名。');
      return;
    }
    setSubmitError('');
    setBusy(true);
    try {
      await login({ username: trimmed, password }, { remember });
      try {
        window.localStorage.setItem(REMEMBER_PREF_KEY, remember ? '1' : '0');
        if (remember) window.localStorage.setItem(SAVED_USERNAME_KEY, trimmed);
        else window.localStorage.removeItem(SAVED_USERNAME_KEY);
      } catch {
        /* ignore storage errors */
      }
      setPassword('');
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : '登录未完成，请重试。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <LoginFrame appearance={appearance} brand={brand}>
      <div className="mb-6 space-y-1.5">
        <h1 id="login-heading" className="ao-login-form-title">
          登录控制台
        </h1>
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          使用管理员或运维账号验证身份并进入当前环境。
        </p>
      </div>

      <div className="space-y-4">
        {(passwordChanged || state?.reason === 'password-changed') && (
          <AlertBanner tone="success" icon={<Icon name="check" size={14} />}>
            密码已修改，请使用新密码重新登录。
          </AlertBanner>
        )}

        {!secure && (
          <AlertBanner tone="destructive" icon={<Icon name="alert" size={14} />}>
            请使用 HTTPS 或本机地址登录。
          </AlertBanner>
        )}

        <form className="space-y-4" onSubmit={submit}>
          <FormField label="用户名" htmlFor="username" required>
            <Input
              id="username"
              name="username"
              autoComplete="username"
              autoCapitalize="none"
              autoFocus={!username}
              required
              maxLength={64}
              placeholder="请输入用户名"
              disabled={!secure || busy}
              value={username}
              className="ao-login-input"
              aria-describedby={submitError ? 'signin-error' : undefined}
              onChange={(event) => {
                setUsername(event.target.value);
                setSubmitError('');
              }}
            />
          </FormField>

          <FormField label="密码" htmlFor="password" required>
            <div className="relative flex items-center">
              <Input
                id="password"
                name="password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                autoFocus={Boolean(username)}
                required
                placeholder="请输入密码"
                disabled={!secure || busy}
                value={password}
                className="ao-login-input pr-10"
                aria-describedby={submitError ? 'signin-error' : undefined}
                onChange={(event) => {
                  setPassword(event.target.value);
                  setSubmitError('');
                }}
              />
              <Tooltip label={showPassword ? '隐藏密码' : '显示密码'}>
                <button
                  type="button"
                  disabled={!secure || busy}
                  aria-label={showPassword ? '隐藏密码' : '显示密码'}
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-1.5 inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
                >
                  <Icon name={showPassword ? 'eyeOff' : 'eye'} size={15} />
                </button>
              </Tooltip>
            </div>
          </FormField>

          <div className="flex items-center justify-between gap-3 pt-0.5">
            <label
              htmlFor="remember-session"
              className="inline-flex cursor-pointer select-none items-center gap-2 text-xs text-muted-foreground hover:text-foreground"
            >
              <Checkbox
                id="remember-session"
                checked={remember}
                disabled={!secure || busy}
                onCheckedChange={handleRememberChange}
              />
              <span>记住登录状态（刷新免重新登录）</span>
            </label>
          </div>

          {submitError && (
            <AlertBanner id="signin-error" tone="destructive" icon={<Icon name="alert" size={14} />}>
              {submitError}
            </AlertBanner>
          )}

          <div className="pt-1">
            <Button
              type="submit"
              kind="primary"
              disabled={!secure || busy}
              className="ao-login-submit w-full"
            >
              {busy ? '正在验证凭据…' : '登录控制台'}
            </Button>
          </div>
        </form>

        <p className="flex items-start gap-1.5 border-t border-border-seam pt-4 text-[11.5px] leading-relaxed text-subtle-foreground">
          <Icon name="shield" size={13} className="mt-0.5 shrink-0" />
          <span>
            {remember
              ? '已开启记住登录状态，刷新或重新打开控制台将自动保持登录，退出登录即可清除。'
              : '仅在当前标签页内保持会话，刷新页面无需重登，关闭浏览器后自动清除。'}
          </span>
        </p>
      </div>
    </LoginFrame>
  );
}
