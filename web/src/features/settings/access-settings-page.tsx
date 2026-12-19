import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { createApiClient } from '../../api/client';
import { useSession } from '../../state/session';
import { Input } from '../../components/bb/input';
import { Button, Feedback, PendingRows } from '../../components/ui';

export type AccessSettings = { active: string; pending?: string; locked: boolean };
const request = createApiClient(window.location.href);
const pathPattern = /^\/[a-z][a-z0-9-]{1,47}$/;
export const isEntryPath = (value: unknown): value is string => typeof value === 'string' && pathPattern.test(value);
const statusKey = ['admin-entry-settings'] as const;

export function usePublicEntry() {
  return useQuery({ queryKey: ['public-entry'], queryFn: async ({ signal }) => {
    const value = await request<{ active: string }>('/site/access', { signal });
    if (!isEntryPath(value?.active)) throw new Error('无法识别后台入口。');
    return value.active;
  }});
}

export function AccessSettingsPage() {
  const { session } = useSession();
  const client = useQueryClient();
  const [draft, setDraft] = useState<string>();
  const [notice, setNotice] = useState('');
  const status = useQuery({ queryKey: statusKey, queryFn: ({ signal }) =>
    request<AccessSettings>('/settings/access', { token: session?.token, signal }) });
  const current = window.location.pathname;
  const save = useMutation({
    mutationFn: (body: { action: 'stage' | 'confirm' | 'cancel'; path: string }) =>
      request<AccessSettings>('/settings/access', {
        method: 'POST', body, token: session?.token, entryPath: current,
      }),
    onSuccess: (value, variables) => {
      client.setQueryData(statusKey, value);
      void client.invalidateQueries({ queryKey: ['public-entry'] });
      if (variables.action !== 'stage') setDraft(undefined);
      setNotice(variables.action === 'confirm' ? '新入口已生效，旧入口已停用。' :
        variables.action === 'cancel' ? '已取消待启用入口。' :
        value.pending ? '新入口已可试用，旧入口仍有效。' : '当前入口未更改。');
      if (variables.action === 'cancel' && current === variables.path) window.location.assign(value.active);
    },
  });
  if (status.isPending) return <PendingRows />;
  if (!status.data) return <Feedback title="无法读取访问入口" retry={() => void status.refetch()} />;
  const { active, pending, locked } = status.data;
  const input = draft ?? pending ?? active;
  return <section className="admin-feature">
    <header className="admin-feature-header"><div><h1>访问入口</h1><p>客户端下载固定在首页；这里仅更改后台登录入口。</p></div></header>
    <form className="admin-edit-panel" onSubmit={(e) => {
      e.preventDefault();
      if (!locked && isEntryPath(input.trim()) && !save.isPending) save.mutate({ action: 'stage', path: input.trim() });
    }}>
      <p>当前入口：<code>{active}</code></p>
      {locked ? <p>部署已启用恢复入口，恢复模式下不能在后台修改。</p> : <>
        <label htmlFor="admin-entry-path">新入口</label>
        <Input id="admin-entry-path" className="control" value={input} onChange={(e) => { setDraft(e.target.value); setNotice(''); save.reset(); }}
          placeholder="/console" maxLength={48} autoComplete="off" spellCheck={false} aria-describedby="admin-entry-hint" required />
        <p id="admin-entry-hint">只使用一段小写路径，例如 /console。修改不影响登录和权限。</p>
        <Button type="submit" disabled={Boolean(save.isPending || !isEntryPath(input.trim()) || input.trim() === (pending ?? active))}>
          {save.isPending ? '正在提交…' : '准备新入口'}
        </Button>
      </>}
    </form>
    {pending && <div className="admin-edit-panel">
      <h2>待确认入口：<code>{pending}</code></h2>
      {current === pending ? <><p>当前已从新入口登录。确认后旧入口将停用。</p>
        <Button disabled={save.isPending} onClick={() => save.mutate({ action: 'confirm', path: pending })}>启用新入口并停用旧入口</Button></> :
        <><p>在新入口重新登录，打开「访问入口」并确认切换。</p>
          <a className="button" href={pending + '#/settings/access'} target="_blank" rel="noopener noreferrer">测试新入口（新窗口）</a></>}
      {' '}<Button kind="quiet" disabled={save.isPending} onClick={() => save.mutate({ action: 'cancel', path: pending })}>取消变更</Button>
    </div>}
    {save.error && <p role="alert">{save.error.message}</p>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
