import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { ApiError } from '../../api/client';
import { Input } from '../../components/bb/input';
import { Button, Feedback, Icon } from '../../components/ui';
import { useSession } from '../../state/session';
import {
  markPasswordChanged, passwordIssues, profileChanges, profileFields, profileIssues, profileKey, readProfile, replacePassword, saveProfile,
  type Field, type PasswordField, type PersonalProfile,
} from './data';
import './profile.css';

const copy: Record<Field, { label: string; inputMode?: 'email' | 'tel'; autoComplete: string; maxLength: number }> = {
  realName: { label: '显示名称', autoComplete: 'nickname', maxLength: 128 },
  email: { label: '邮箱', inputMode: 'email', autoComplete: 'email', maxLength: 128 },
  mobile: { label: '手机号', inputMode: 'tel', autoComplete: 'tel', maxLength: 32 },
};
const passwordFields = ['oldPassword', 'newPassword', 'repeatPassword'] as const;
const passwordLabels = { oldPassword: '当前密码', newPassword: '新密码', repeatPassword: '确认新密码' };
const emptyPasswords = { oldPassword: '', newPassword: '', repeatPassword: '' };

function Card({ id, title, description, children }: { id: string; title: string; description: string; children: ReactNode }) {
  return <section aria-labelledby={id} className="profile-card">
    <header><h2 id={id}>{title}</h2><p>{description}</p></header>
    {children}
  </section>;
}

export function PersonalSettingsPage() {
  const { session } = useSession();
  if (!session) return <Navigate to="/login" replace />;
  return <section className="profile-page">
    <header className="page-heading profile-heading">
      <div><h1>个人设置</h1><p>管理当前账号的个人资料与登录密码。</p></div>
    </header>
    <div className="profile-grid">
      <Card id="personal-info-heading" title="个人资料" description="更改后会用于后台显示。清空字段并保存可移除该项资料。">
        <ProfileEditor key={session.id} token={session.token} sessionID={session.id} />
      </Card>
      <Card id="personal-password-heading" title="修改密码" description="保存新密码后，所有设备上的当前账号会退出，需要重新登录。">
        <PasswordEditor token={session.token} />
      </Card>
    </div>
  </section>;
}

function ProfileEditor({ token, sessionID }: { token: string; sessionID: number }) {
  const { invalidate } = useSession();
  const cache = useQueryClient();
  const key = profileKey(sessionID);
  const request = useQuery({ queryKey: key, queryFn: ({ signal }) => readProfile(token, signal), refetchOnWindowFocus: false });
  const [patch, setPatch] = useState<Partial<PersonalProfile>>({});
  const [busy, setBusy] = useState(false);
  const [responseError, setResponseError] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [saved, setSaved] = useState(false);
  const expired = request.error instanceof ApiError && request.error.code === 401;
  useEffect(() => { if (expired) invalidate(); }, [expired, invalidate]);

  if (request.isPending) return <p role="status">正在加载个人资料…</p>;
  if (request.isError && !request.data) {
    return <Feedback title="无法读取个人资料" retry={() => void request.refetch()}>{request.error.message}</Feedback>;
  }
  if (!request.data) return null;
  const current = request.data;
  const values = { ...current, ...patch };
  const changes = profileChanges(current, values);
  const issues = submitted ? profileIssues(changes) : {};
  const dirty = Object.keys(changes).length > 0;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dirty || busy) return;
    setSubmitted(true);
    setResponseError('');
    const nextIssues = profileIssues(changes);
    if (Object.keys(nextIssues).length) {
      const first = profileFields.find((field) => nextIssues[field]);
      if (first) document.getElementById('profile-' + first)?.focus();
      return;
    }
    setBusy(true);
    try {
      const result = await saveProfile(token, changes);
      await cache.cancelQueries({ queryKey: key, exact: true });
      cache.setQueryData(key, result);
      setPatch({});
      setSubmitted(false);
      setSaved(true);
      void cache.invalidateQueries({ queryKey: ['workspace-access', sessionID], exact: true });
    } catch (error) {
      if (error instanceof ApiError && error.code === 401) invalidate();
      else setResponseError(error instanceof Error ? error.message : '保存未完成，请重试。');
    } finally {
      setBusy(false);
    }
  }

  return <form className="profile-form" onSubmit={submit} noValidate>
    <fieldset className="profile-fields" disabled={busy}>
      <legend className="sr-only">编辑个人资料</legend>
      {profileFields.map((field) => {
        const item = copy[field], issue = issues[field];
        return <div key={field}>
          <label htmlFor={`profile-${field}`}>{item.label}</label>
          <Input id={`profile-${field}`} name={field} inputMode={item.inputMode} autoComplete={item.autoComplete}
            maxLength={item.maxLength} value={values[field]} aria-invalid={Boolean(issue)} aria-describedby={issue ? `profile-${field}-error` : undefined}
            onChange={(event) => { setPatch({ ...patch, [field]: event.target.value }); setSaved(false); setResponseError(''); }} />
          {issue && <p id={`profile-${field}-error`} className="profile-field-error" role="alert">{issue}</p>}
        </div>;
      })}
    </fieldset>
    {responseError && <Feedback title="个人资料未保存">{responseError}</Feedback>}
    {saved && <p role="status" className="profile-success"><Icon name="check" />个人资料已保存。</p>}
    <div className="profile-actions">
      <Button type="submit" kind="primary" disabled={busy || !dirty}>{busy ? '正在保存…' : '保存个人资料'}</Button>
      <Button disabled={busy || !dirty} onClick={() => { setPatch({}); setSubmitted(false); setResponseError(''); }}>撤销更改</Button>
    </div>
  </form>;
}

function PasswordEditor({ token }: { token: string }) {
  const { invalidate } = useSession();
  const navigate = useNavigate();
  const [values, setValues] = useState(emptyPasswords);
  const [visible, setVisible] = useState<Partial<Record<PasswordField, boolean>>>({});
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [responseError, setResponseError] = useState('');
  const issues = submitted ? passwordIssues(values) : {};

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setSubmitted(true);
    setResponseError('');
    const nextIssues = passwordIssues(values);
    const first = passwordFields.find((field) => nextIssues[field]);
    if (first) {
      document.getElementById('profile-' + first)?.focus();
      return;
    }
    setBusy(true);
    try {
      await replacePassword(token, values);
      setValues(emptyPasswords);
      markPasswordChanged();
      invalidate();
      navigate('/login', { replace: true });
    } catch (error) {
      if (error instanceof ApiError && error.code === 401) {
        invalidate();
        return;
      }
      setResponseError(error instanceof Error ? error.message : '密码未更改，请重试。');
      setValues((current) => ({ ...current, oldPassword: '' }));
      setVisible({});
      setSubmitted(false);
    } finally {
      setBusy(false);
    }
  }

  return <form className="profile-form" onSubmit={submit} noValidate>
    <fieldset className="profile-fields" disabled={busy}>
      <legend className="sr-only">设置新密码</legend>
      {passwordFields.map((field) => {
        const label = passwordLabels[field], issue = issues[field];
        return <div key={field}>
          <label htmlFor={`profile-${field}`}>{label}</label>
          <div className="profile-secret">
            <Input id={`profile-${field}`} name={field} type={visible[field] ? 'text' : 'password'} required
              autoComplete={field === 'oldPassword' ? 'current-password' : 'new-password'}
              autoCapitalize="none" spellCheck={false} maxLength={field === 'oldPassword' ? 512 : 72}
              aria-invalid={Boolean(issue)} aria-describedby={[field === 'newPassword' && 'profile-password-help', issue && `profile-${field}-error`].filter(Boolean).join(' ') || undefined}
              value={values[field]} onChange={(event) => { setValues({ ...values, [field]: event.target.value }); setResponseError(''); }} />
            <Button kind="quiet" aria-label={`${visible[field] ? '隐藏' : '显示'}${label}`} aria-pressed={Boolean(visible[field])}
              onClick={() => setVisible({ ...visible, [field]: !visible[field] })}>{visible[field] ? '隐藏' : '显示'}</Button>
          </div>
          {field === 'newPassword' && <p id="profile-password-help" className="profile-help">至少 12 个字符，最多 72 字节；12–15 字符须混合字母、数字、符号，16 字符起至少混合两类。</p>}
          {issue && <p id={`profile-${field}-error`} className="profile-field-error" role="alert">{issue}</p>}
        </div>;
      })}
    </fieldset>
    {responseError && <Feedback title="密码更新未确认">{responseError}</Feedback>}
    <div className="profile-actions"><Button type="submit" kind="primary" disabled={busy}>{busy ? '正在修改…' : '修改密码并退出'}</Button></div>
  </form>;
}
