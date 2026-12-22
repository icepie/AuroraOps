import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ApiError, createApiClient } from '../../api/client';
import { useAccess } from '../../state/access';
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
  appToast,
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
      if (!isEntryPath(value?.active)) throw new Error('后台入口配置异常，请联系管理员。');
      return value.active;
    },
  });
}

export function AccessSettingsPage() {
  const { isSuper } = useAccess();
  const { session, invalidate } = useSession();
  const client = useQueryClient();
  const [draft, setDraft] = useState<string>();
  const [notice, setNotice] = useState('');
  const status = useQuery({
    queryKey: statusKey,
    enabled: Boolean(isSuper && session?.token),
    queryFn: ({ signal }) => request<AccessSettings>('/settings/access', { token: session?.token, signal }),
  });

  useEffect(() => {
    if (status.error instanceof ApiError && status.error.code === 401) invalidate();
  }, [invalidate, status.error]);

  if (!isSuper || !session) {
    return (
      <PageShell>
        <PageHeader title="访问入口" subtitle="为管理后台配置独立访问路径，减少默认入口暴露。" />
        <PageContent size="narrow">
          <Feedback title="没有访问权限">仅超级管理员可修改后台访问入口。</Feedback>
        </PageContent>
      </PageShell>
    );
  }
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
      const msg =
        variables.action === 'confirm'
          ? '新入口已生效，旧入口已停用。请更新浏览器书签。'
          : variables.action === 'cancel'
            ? '已取消入口变更，继续使用当前入口。'
            : value.pending
              ? '新入口已就绪，旧入口仍可使用。请前往新入口登录后确认切换。'
              : '当前入口未更改。';
      setNotice(msg);
      appToast.success(msg);
      if (variables.action === 'cancel' && current === variables.path) window.location.assign(value.active);
    },
    onError: (err) => {
      appToast.error(err instanceof Error ? err.message : '保存访问入口失败');
    },
  });

  if (status.isPending) {
    return (
      <PageShell>
        <PageHeader title="访问入口" subtitle="修改管理后台的访问路径；首页仍固定用于客户端下载。" />
        <PageContent size="narrow">
          <Card>
            <PendingRows label="正在加载访问入口" />
          </Card>
        </PageContent>
      </PageShell>
    );
  }
  if (!status.data) {
    return (
      <PageShell>
        <PageHeader title="访问入口" subtitle="修改管理后台的访问路径；首页仍固定用于客户端下载。" />
        <PageContent size="narrow">
          <Feedback title="无法加载访问入口" retry={() => void status.refetch()}>
            请检查网络连接后点击重试。
          </Feedback>
        </PageContent>
      </PageShell>
    );
  }

  const { active, pending, locked } = status.data;
  const input = draft ?? pending ?? active;

  return (
    <PageShell>
      <PageHeader title="访问入口" subtitle="修改管理后台的访问路径；首页仍固定用于客户端下载。" />
      <PageContent size="narrow">
        {notice && (
          <AlertBanner tone="success" icon={<Icon name="check" size={14} />}>
            {notice}
          </AlertBanner>
        )}
        {save.error && <Feedback title="保存失败">{save.error.message}</Feedback>}

        <Card>
          <CardHeader className="border-b border-border-seam">
            <div>
              <CardTitle>后台入口路径</CardTitle>
              <CardDescription>仅变更登录地址，不影响现有账号与权限。</CardDescription>
            </div>
            <Badge pill tone="info">
              当前：<code>{active}</code>
            </Badge>
          </CardHeader>
          <CardContent className="pt-4">
            {locked ? (
              <AlertBanner tone="warning" icon={<Icon name="alert" size={15} />}>
                当前处于恢复入口模式，无法在后台修改。如需调整，请关闭恢复模式后再操作。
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
                  label="新入口路径"
                  htmlFor="admin-entry-path"
                  hint="以 / 开头，仅限小写字母、数字和连字符，例如 /console。"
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
                    required
                  />
                </FormField>
                <Button
                  type="submit"
                  kind="primary"
                  disabled={Boolean(save.isPending || !isEntryPath(input.trim()) || input.trim() === (pending ?? active))}
                >
                  {save.isPending ? '正在准备…' : '准备新入口'}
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
                    ? '已通过新入口登录。点击下方按钮完成切换，旧入口将随之停用。'
                    : '请点击下方按钮打开新入口并重新登录，再返回本页确认切换。'}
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
                  确认切换入口
                </Button>
              ) : (
                <a
                  className="button button--secondary button--standard inline-flex items-center gap-1.5 no-underline"
                  href={pending + '#/settings/access'}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <Icon name="out" size={14} />
                  打开新入口确认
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
