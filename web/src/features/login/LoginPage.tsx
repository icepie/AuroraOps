import { useState } from 'react';
import type { FormEvent } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { allowsCredentials } from '../../api/client';
import { BrandMark, Button, Icon } from '../../components/ui';
import { useSession } from '../../state/session';

export function LoginPage() {
  const { session, login } = useSession();
  const location = useLocation();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [busy, setBusy] = useState(false);
  const secure = allowsCredentials(new URL(window.location.href));
  const state = location.state as { returnTo?: string } | null;
  const returnTo = state?.returnTo;
  const destination = returnTo === '/devices' || returnTo?.startsWith('/devices/') || returnTo?.startsWith('/devices?')
    ? returnTo : '/devices';

  if (session) return <Navigate to={destination} replace />;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!secure || busy) return;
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
    <main className="signin">
      <section className="signin-story" aria-label="AuroraOps">
        <div className="brand"><BrandMark /><span>AuroraOps</span></div>
        <div className="signin-story-main">
          <span className="brand-eyebrow">OPERATIONS WORKSPACE</span>
          <h1>从一处看清<br />每台设备</h1>
          <p>集中查看设备目录、运行状态和心跳记录，快速定位需要关注的端点。</p>
        </div>
        <div className="signin-story-footer"><Icon name="shield" /> 企业设备运维控制台</div>
      </section>
      <section className="signin-main" aria-labelledby="login-heading">
        <div className="signin-card">
          <div className="signin-mobile-brand"><BrandMark /> AuroraOps</div>
          <p className="eyebrow">工作区访问</p>
          <h2 id="login-heading">欢迎回来</h2>
          <p className="signin-subtitle">使用 AuroraOps 管理账户登录。</p>
          {!secure && <p className="form-error" role="alert">当前网页未使用 HTTPS。请从受保护的 HTTPS 地址或本机访问后再登录。</p>}
          <form className="signin-form" onSubmit={submit}>
            <label htmlFor="username">用户名</label>
            <input id="username" name="username" autoComplete="username" autoCapitalize="none" required maxLength={64} disabled={!secure || busy} value={username} onChange={(event) => setUsername(event.target.value)} placeholder="请输入用户名" />
            <label htmlFor="password">密码</label>
            <input id="password" name="password" type="password" autoComplete="current-password" required disabled={!secure || busy} value={password} onChange={(event) => setPassword(event.target.value)} placeholder="请输入密码" />
            {submitError && <p className="form-error" role="alert">{submitError}</p>}
            <Button type="submit" kind="primary" disabled={!secure || busy}>{busy ? '正在登录…' : '登录工作区'} <Icon name="right" size={17} /></Button>
          </form>
          <p className="signin-note"><Icon name="shield" size={16} /> 使用安全连接，刷新页面后需重新登录。</p>
        </div>
      </section>
    </main>
  );
}
