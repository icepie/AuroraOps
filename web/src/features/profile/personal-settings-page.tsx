import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { ApiError } from '../../api/client';
import {
  AlertBanner,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Feedback,
  Icon,
  Input,
  PendingRows,
} from '../../components/ui';
import { FormField, PageContent, PageHeader, PageShell } from '../../components/patterns';
import { useSession } from '../../state/session';
import {
  markPasswordChanged,
  passwordIssues,
  profileChanges,
  profileFields,
  profileIssues,
  profileKey,
  readProfile,
  replacePassword,
  saveProfile,
  type Field,
  type PasswordField,
  type PersonalProfile,
} from './data';

const copy: Record<Field, { label: string; inputMode?: 'email' | 'tel'; autoComplete: string; maxLength: number }> = {
  realName: { label: '显示名称', autoComplete: 'nickname', maxLength: 128 },
  email: { label: '邮箱', inputMode: 'email', autoComplete: 'email', maxLength: 128 },
  mobile: { label: '手机号', inputMode: 'tel', autoComplete: 'tel', maxLength: 32 },
};
const passwordFields = ['oldPassword', 'newPassword', 'repeatPassword'] as const;
const passwordLabels = { oldPassword: '当前密码', newPassword: '新密码', repeatPassword: '确认新密码' };
const emptyPasswords = { oldPassword: '', newPassword: '', repeatPassword: '' };

export function PersonalSettingsPage() {
  const { session } = useSession();
  if (!session) return <Navigate to="/login" replace />;
  return (
    <PageShell>
      <PageHeader title="个人设置" subtitle="管理当前账号的个人资料与登录密码。" />
      <PageContent size="narrow">
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
          <Card aria-labelledby="personal-info-heading">
            <CardHeader className="border-b border-border-seam">
              <div>
                <CardTitle id="personal-info-heading">个人资料</CardTitle>
                <CardDescription>更改后会用于后台显示。清空字段并保存可移除该项资料。</CardDescription>
              </div>
            </CardHeader>
            <CardContent className="pt-4">
              <ProfileEditor key={session.id} token={session.token} sessionID={session.id} />
            </CardContent>
          </Card>

          <Card aria-labelledby="personal-password-heading">
            <CardHeader className="border-b border-border-seam">
              <div>
                <CardTitle id="personal-password-heading">修改密码</CardTitle>
                <CardDescription>保存新密码后，所有设备上的当前账号会退出，需要重新登录。</CardDescription>
              </div>
            </CardHeader>
            <CardContent className="pt-4">
              <PasswordEditor token={session.token} />
            </CardContent>
          </Card>
        </div>
      </PageContent>
    </PageShell>
  );
}

function ProfileEditor({ token, sessionID }: { token: string; sessionID: number }) {
  const { invalidate } = useSession();
  const cache = useQueryClient();
  const key = profileKey(sessionID);
  const request = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => readProfile(token, signal),
    refetchOnWindowFocus: false,
  });
  const [patch, setPatch] = useState<Partial<PersonalProfile>>({});
  const [busy, setBusy] = useState(false);
  const [responseError, setResponseError] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [saved, setSaved] = useState(false);
  const expired = request.error instanceof ApiError && request.error.code === 401;
  useEffect(() => {
    if (expired) invalidate();
  }, [expired, invalidate]);

  if (request.isPending) return <PendingRows label="正在加载个人资料" />;
  if (request.isError && !request.data) {
    return (
      <Feedback title="无法读取个人资料" retry={() => void request.refetch()}>
        {request.error.message}
      </Feedback>
    );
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

  return (
    <form className="space-y-4" onSubmit={submit} noValidate>
      <fieldset className="space-y-3 border-0 p-0" disabled={busy}>
        <legend className="sr-only">编辑个人资料</legend>
        {profileFields.map((field) => {
          const item = copy[field];
          const issue = issues[field];
          return (
            <FormField
              key={field}
              label={item.label}
              htmlFor={`profile-${field}`}
              error={issue}
            >
              <Input
                id={`profile-${field}`}
                name={field}
                inputMode={item.inputMode}
                autoComplete={item.autoComplete}
                maxLength={item.maxLength}
                value={values[field]}
                aria-invalid={Boolean(issue)}
                onChange={(event) => {
                  setPatch({ ...patch, [field]: event.target.value });
                  setSaved(false);
                  setResponseError('');
                }}
              />
            </FormField>
          );
        })}
      </fieldset>
      {responseError && <Feedback title="个人资料未保存">{responseError}</Feedback>}
      {saved && (
        <AlertBanner tone="success" icon={<Icon name="check" size={14} />}>
          个人资料已保存。
        </AlertBanner>
      )}
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <Button type="submit" kind="primary" disabled={busy || !dirty}>
          {busy ? '正在保存…' : '保存个人资料'}
        </Button>
        <Button
          disabled={busy || !dirty}
          onClick={() => {
            setPatch({});
            setSubmitted(false);
            setResponseError('');
          }}
        >
          撤销更改
        </Button>
      </div>
    </form>
  );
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

  return (
    <form className="space-y-4" onSubmit={submit} noValidate>
      <fieldset className="space-y-3 border-0 p-0" disabled={busy}>
        <legend className="sr-only">设置新密码</legend>
        {passwordFields.map((field) => {
          const label = passwordLabels[field];
          const issue = issues[field];
          return (
            <FormField
              key={field}
              label={label}
              htmlFor={`profile-${field}`}
              required
              hint={
                field === 'newPassword'
                  ? '至少 12 个字符，最多 72 字节；12–15 字符须混合字母、数字、符号，16 字符起至少混合两类。'
                  : undefined
              }
              error={issue}
            >
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1.5">
                <Input
                  id={`profile-${field}`}
                  name={field}
                  type={visible[field] ? 'text' : 'password'}
                  required
                  autoComplete={field === 'oldPassword' ? 'current-password' : 'new-password'}
                  autoCapitalize="none"
                  spellCheck={false}
                  maxLength={field === 'oldPassword' ? 512 : 72}
                  aria-invalid={Boolean(issue)}
                  value={values[field]}
                  onChange={(event) => {
                    setValues({ ...values, [field]: event.target.value });
                    setResponseError('');
                  }}
                />
                <Button
                  kind="quiet"
                  size="icon"
                  aria-label={`${visible[field] ? '隐藏' : '显示'}${label}`}
                  aria-pressed={Boolean(visible[field])}
                  title={`${visible[field] ? '隐藏' : '显示'}${label}`}
                  onClick={() => setVisible({ ...visible, [field]: !visible[field] })}
                >
                  <Icon name={visible[field] ? 'eyeOff' : 'eye'} size={15} />
                </Button>
              </div>
            </FormField>
          );
        })}
      </fieldset>
      {responseError && <Feedback title="密码更新未确认">{responseError}</Feedback>}
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <Button type="submit" kind="primary" disabled={busy}>
          {busy ? '正在修改…' : '修改密码并退出'}
        </Button>
      </div>
    </form>
  );
}
