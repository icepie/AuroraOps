import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { allowsCredentials } from '../../api/client';
import { AlertBanner, Button, Icon, Input } from '../../components/ui';
import { FormField } from '../../components/patterns';
import { LoginFrame } from './LoginFrame';
import { defaultLoginAppearance, useLoginAppearanceQuery } from '../settings/login-appearance';
import { useBranding } from '../settings/branding';
import { safeReturnTo } from '../../state/access-model';
import { useSession } from '../../state/session';
import { consumePasswordChanged } from '../profile/data';

export function LoginPage() {
  const { session, login } = useSession();
  const brand = useBranding();
  const appearance = useLoginAppearanceQuery().data ?? defaultLoginAppearance;
  const location = useLocation();
  const [username, setUsername] = useState('');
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

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!secure || busy) return;
    if (!username.trim()) {
      setSubmitError('请输入用户名。');
      return;
    }
    setSubmitError('');
    setBusy(true);
    try {
      await login({ username: username.trim(), password });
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
              autoFocus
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
                required
                placeholder="请输入密码"
                disabled={!secure || busy}
                value={password}
                className="ao-login-input pr-14"
                aria-describedby={submitError ? 'signin-error' : undefined}
                onChange={(event) => {
                  setPassword(event.target.value);
                  setSubmitError('');
                }}
              />
              <button
                type="button"
                disabled={!secure || busy}
                aria-label={showPassword ? '隐藏密码' : '显示密码'}
                aria-pressed={showPassword}
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-2 rounded-md px-2 py-1 text-[11.5px] font-medium text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground disabled:opacity-50"
              >
                {showPassword ? '隐藏' : '显示'}
              </button>
            </div>
          </FormField>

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
          <span>会话仅保留在当前窗口，刷新或关闭后需重新验证。</span>
        </p>
      </div>
    </LoginFrame>
  );
}
