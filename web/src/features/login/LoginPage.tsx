import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { allowsCredentials } from '../../api/client';
import { Input } from '../../components/bb/input';
import { Button } from '../../components/ui';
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
  const [submitError, setSubmitError] = useState('');
  const [busy, setBusy] = useState(false);
  const [passwordChanged, setPasswordChanged] = useState(false);
  useEffect(() => { if (consumePasswordChanged()) setPasswordChanged(true); }, []);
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
        <h1 id="login-heading">登录工作区</h1>
        {(passwordChanged || state?.reason === "password-changed") && <p role="status">密码已修改，请用新密码重新登录。</p>}
        {!secure && <p className="form-error" role="alert">请使用 HTTPS 或本机地址登录。</p>}
        <form className="signin-form" onSubmit={submit}>
          <label htmlFor="username">用户名</label>
          <Input id="username" name="username" autoComplete="username" autoCapitalize="none" required maxLength={64} disabled={!secure || busy} value={username} aria-describedby={submitError ? "signin-error" : undefined} onChange={(event) => {setUsername(event.target.value); setSubmitError("");}} />
          <label htmlFor="password">密码</label>
          <Input id="password" name="password" type="password" autoComplete="current-password" required disabled={!secure || busy} value={password} aria-describedby={submitError ? "signin-error" : undefined} onChange={(event) => {setPassword(event.target.value); setSubmitError("");}} />
          {submitError && <p id="signin-error" className="form-error" role="alert">{submitError}</p>}
          <Button type="submit" kind="primary" disabled={!secure || busy}>{busy ? '正在登录…' : '登录'}</Button>
        </form>
    </LoginFrame>
  );
}
