import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { createApiClient } from '../../api/client';
import { useSession } from '../../state/session';
import {
  AlertBanner,
  Badge,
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

export type AccessSettings = { active: string; pending?: string; locked: boolean };
const request = createApiClient(window.location.href);
const pathPattern = /^\/[a-z][a-z0-9-]{1,47}$/;
export const isEntryPath = (value: unknown): value is string => typeof value === 'string' && pathPattern.test(value);
const statusKey = ['admin-entry-settings'] as const;

export function usePublicEntry() {
  return useQuery({
    queryKey: ['public-entry'],
    queryFn: async ({ signal }) => {
      const value = await request<{ active: string }>('/site/access', { signal });
      if (!isEntryPath(value?.active)) throw new Error('无法识别后台入口。');
      return value.active;
    },
  });
}

export function AccessSettingsPage() {
  const { session } = useSession();
  const client = useQueryClient();
  const [draft, setDraft] = useState<string>();
  const [notice, setNotice] = useState('');
  const status = useQuery({
    queryKey: statusKey,
    queryFn: ({ signal }) => request<AccessSettings>('/settings/access', { token: session?.token, signal }),
  });
  const current = window.location.pathname;
  const save = useMutation({
    mutationFn: (body: { action: 'stage' | 'confirm' | 'cancel'; path: string }) =>
      request<AccessSettings>('/settings/access', {
        method: 'POST',
        body,
        token: session?.token,
        entryPath: current,
      }),
    onSuccess: (value, variables) => {
      client.setQueryData(statusKey, value);
      void client.invalidateQueries({ queryKey: ['public-entry'] });
      if (variables.action !== 'stage') setDraft(undefined);
      setNotice(
        variables.action === 'confirm'
          ? '新入口已生效，旧入口已停用。'
          : variables.action === 'cancel'
            ? '已取消待启用入口。'
            : value.pending
              ? '新入口已可试用，旧入口仍有效。'
              : '当前入口未更改。',
      );
      if (variables.action === 'cancel' && current === variables.path) window.location.assign(value.active);
    },
  });

  if (status.isPending) {
    return (
      <PageShell>
        <PageHeader title="访问入口" subtitle="客户端下载固定在首页；这里仅更改后台登录入口。" />
        <PageContent size="narrow">
          <Card>
            <PendingRows label="正在加载访问入口配置" />
          </Card>
        </PageContent>
      </PageShell>
    );
  }
  if (!status.data) {
    return (
      <PageShell>
        <PageHeader title="访问入口" subtitle="客户端下载固定在首页；这里仅更改后台登录入口。" />
        <PageContent size="narrow">
          <Feedback title="无法读取访问入口" retry={() => void status.refetch()} />
        </PageContent>
      </PageShell>
    );
  }

  const { active, pending, locked } = status.data;
  const input = draft ?? pending ?? active;

  return (
    <PageShell>
      <PageHeader title="访问入口" subtitle="客户端下载固定在首页；这里仅更改后台登录入口。" />
      <PageContent size="narrow">
        {notice && (
          <AlertBanner tone="success" icon={<Icon name="check" size={14} />}>
            {notice}
          </AlertBanner>
        )}
        {save.error && <Feedback title="操作未完成">{save.error.message}</Feedback>}

        <Card>
          <CardHeader className="border-b border-border-seam">
            <div>
              <CardTitle>后台入口路径</CardTitle>
              <CardDescription>修改入口不影响账号登录与接口权限策略。</CardDescription>
            </div>
            <Badge pill tone="info">
              当前：<code>{active}</code>
            </Badge>
          </CardHeader>
          <CardContent className="pt-4">
            {locked ? (
              <AlertBanner tone="warning" icon={<Icon name="alert" size={15} />}>
                部署已启用恢复入口，恢复模式下不能在后台修改。
              </AlertBanner>
            ) : (
              <form
                className="max-w-md space-y-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!locked && isEntryPath(input.trim()) && !save.isPending) {
                    save.mutate({ action: 'stage', path: input.trim() });
                  }
                }}
              >
                <FormField
                  label="新入口"
                  htmlFor="admin-entry-path"
                  hint="只使用一段小写路径，例如 /console。修改不影响登录和权限。"
                >
                  <Input
                    id="admin-entry-path"
                    value={input}
                    onChange={(e) => {
                      setDraft(e.target.value);
                      setNotice('');
                      save.reset();
                    }}
                    placeholder="/console"
                    maxLength={48}
                    autoComplete="off"
                    spellCheck={false}
                    aria-describedby="admin-entry-hint"
                    required
                  />
                </FormField>
                <Button
                  type="submit"
                  kind="primary"
                  disabled={Boolean(save.isPending || !isEntryPath(input.trim()) || input.trim() === (pending ?? active))}
                >
                  {save.isPending ? '正在提交…' : '准备新入口'}
                </Button>
              </form>
            )}
          </CardContent>
        </Card>

        {pending && (
          <Card>
            <CardHeader className="border-b border-border-seam">
              <div>
                <CardTitle>
                  待确认入口：<code className="font-mono">{pending}</code>
                </CardTitle>
                <CardDescription>
                  {current === pending
                    ? '当前已从新入口登录。确认后旧入口将停用。'
                    : '请在新入口重新登录并打开「访问入口」确认切换。'}
                </CardDescription>
              </div>
              <Badge pill tone="warning">
                待确认
              </Badge>
            </CardHeader>
            <CardContent className="flex flex-wrap items-center gap-2 pt-4">
              {current === pending ? (
                <Button
                  kind="primary"
                  disabled={save.isPending}
                  onClick={() => save.mutate({ action: 'confirm', path: pending })}
                >
                  启用新入口并停用旧入口
                </Button>
              ) : (
                <a
                  className="button button--secondary button--standard inline-flex items-center gap-1.5 no-underline"
                  href={pending + '#/settings/access'}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <Icon name="out" size={14} />
                  测试新入口（新窗口）
                </a>
              )}
              <Button
                kind="quiet"
                disabled={save.isPending}
                onClick={() => save.mutate({ action: 'cancel', path: pending })}
              >
                取消变更
              </Button>
            </CardContent>
          </Card>
        )}
      </PageContent>
    </PageShell>
  );
}
