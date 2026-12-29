import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { createApiClient } from '../../api/client';
import { ConfirmDialog, PageContent, PageHeader, PageShell, SearchField, SingleSelect } from '../../components/patterns';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Empty,
  Feedback,
  Icon,
  PendingRows,
  appToast,
} from '../../components/ui';
import { useSession } from '../../state/session';
import { AdminDialog } from '../../components/patterns/FormDialog';

interface AuditLogRow {
  id: number;
  category: 'device' | 'user' | 'system';
  level: 'info' | 'warn' | 'error';
  action: string;
  title: string;
  actorId: number;
  actorName: string;
  actorIp: string;
  deviceId: number;
  deviceName: string;
  targetType: string;
  targetId: string;
  status: 'ok' | 'failed';
  durationMs: number;
  detailJson: string;
  createdAt: string;
}

interface AuditLogListResp {
  list: AuditLogRow[];
  total: number;
  page: number;
  pageSize: number;
  counts?: Record<string, number>;
}

const CATEGORY_TABS = [
  { key: 'all', label: '全部日志' },
  { key: 'device', label: '设备日志' },
  { key: 'user', label: '用户日志' },
  { key: 'system', label: '系统日志' },
] as const;

const CATEGORY_META: Record<string, { label: string; tone: 'info' | 'positive' | 'warning' | 'neutral' }> = {
  device: { label: '设备日志', tone: 'info' },
  user: { label: '用户日志', tone: 'positive' },
  system: { label: '系统日志', tone: 'warning' },
};

const LEVEL_META: Record<string, { label: string; tone: 'neutral' | 'warning' | 'destructive' }> = {
  info: { label: '信息', tone: 'neutral' },
  warn: { label: '警告', tone: 'warning' },
  error: { label: '错误', tone: 'destructive' },
};

function formatDetail(raw: string): string {
  if (!raw) return '无附加详情';
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

export function AuditLogsPage() {
  const { session } = useSession();
  const token = session?.token ?? '';
  const api = createApiClient(window.location.href);

  const [category, setCategory] = useState<string>('all');
  const [level, setLevel] = useState<string>('all');
  const [status, setStatus] = useState<string>('all');
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [live, setLive] = useState(false);
  const [confirmCleanup, setConfirmCleanup] = useState(false);
  const [detailRow, setDetailRow] = useState<AuditLogRow | null>(null);

  const logsQ = useQuery({
    queryKey: ['audit-logs', session?.id, category, level, status, keyword, page],
    enabled: Boolean(token),
    refetchInterval: live && page === 1 ? 5000 : false,
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({
        category,
        level,
        status,
        keyword: keyword.trim(),
        page: String(page),
        pageSize: '30',
      });
      return api<AuditLogListResp>(`/monitor/logs?${params.toString()}`, { token, signal });
    },
  });

  const cleanupMutation = useMutation({
    mutationFn: () =>
      api<{ deleted: number; retentionDays: number }>('/monitor/logs/cleanup', {
        method: 'POST',
        token,
        body: { retentionDays: 90 },
      }),
    onSuccess: (d) => {
      appToast.success(`已清理 ${d.retentionDays} 天前的过期日志，共 ${d.deleted} 条`);
      void logsQ.refetch();
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '清理失败'),
  });

  const list = logsQ.data?.list ?? [];
  const total = logsQ.data?.total ?? 0;
  const counts = logsQ.data?.counts ?? {};
  const totalPages = Math.max(1, Math.ceil(total / 30));

  const exportCsv = () => {
    if (list.length === 0) {
      appToast.warning('当前页暂无可导出的日志');
      return;
    }
    const esc = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const header = ['ID', '时间', '分类', '级别', '动作', '摘要', '操作人', '来源IP', '设备', '结果', '耗时(ms)'].join(',');
    const rows = list.map((r) =>
      [
        String(r.id),
        new Date(r.createdAt).toLocaleString('zh-CN'),
        CATEGORY_META[r.category]?.label ?? r.category,
        LEVEL_META[r.level]?.label ?? r.level,
        r.action,
        r.title,
        r.actorName || '系统',
        r.actorIp || '',
        r.deviceId > 0 ? `#${r.deviceId} ${r.deviceName}` : '',
        r.status === 'ok' ? '成功' : '失败',
        String(r.durationMs || 0),
      ]
        .map(esc)
        .join(','),
    );
    const blob = new Blob(['\uFEFF' + [header, ...rows].join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `auroraops-logs-${category}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <PageShell>
      <PageHeader
        title="日志中心"
        subtitle="统一检索与审计设备运行日志、管理员用户操作日志与服务端系统事件日志。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              kind={live ? 'primary' : 'secondary'}
              onClick={() => setLive((v) => !v)}
            >
              <span
                className={`inline-block size-2 rounded-full ${
                  live ? 'animate-pulse bg-emerald-400' : 'bg-muted-foreground'
                }`}
              />
              <span>{live ? '实时监控中 (5s)' : '开启实时监控'}</span>
            </Button>
            <Button kind="secondary" onClick={exportCsv} disabled={list.length === 0}>
              <Icon name="export" size={14} />
              <span>导出 CSV</span>
            </Button>
            <Button
              kind="secondary"
              disabled={cleanupMutation.isPending}
              onClick={() => setConfirmCleanup(true)}
            >
              <Icon name="delete" size={14} />
              <span>清理 90 天前</span>
            </Button>
            <Button kind="secondary" onClick={() => void logsQ.refetch()} disabled={logsQ.isFetching}>
              <Icon name="refresh" size={14} />
              <span>刷新</span>
            </Button>
          </div>
        }
      />

      <PageContent size="wide" className="space-y-4">
        {/* Category Tabs + Filters */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border-seam bg-card px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {CATEGORY_TABS.map((t) => {
              const active = category === t.key;
              const cnt = counts[t.key] ?? 0;
              return (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => {
                    setCategory(t.key);
                    setPage(1);
                  }}
                  className={`cursor-pointer rounded-full px-3 py-1 text-xs transition-colors ${
                    active
                      ? 'bg-primary font-medium text-primary-foreground'
                      : 'bg-surface-recessed text-muted-foreground hover:bg-state-hover hover:text-foreground'
                  }`}
                >
                  {t.label} ({cnt})
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="w-28">
              <SingleSelect
                id="log-level"
                label="级别"
                value={level}
                options={[
                  { value: 'all', label: '全部级别' },
                  { value: 'info', label: '信息' },
                  { value: 'warn', label: '警告' },
                  { value: 'error', label: '错误' },
                ]}
                onValueChange={(v) => {
                  setLevel(String(v));
                  setPage(1);
                }}
              />
            </div>
            <div className="w-28">
              <SingleSelect
                id="log-status"
                label="结果"
                value={status}
                options={[
                  { value: 'all', label: '全部结果' },
                  { value: 'ok', label: '成功' },
                  { value: 'failed', label: '失败' },
                ]}
                onValueChange={(v) => {
                  setStatus(String(v));
                  setPage(1);
                }}
              />
            </div>
            <SearchField
              value={keyword}
              onChange={(v) => {
                setKeyword(v);
                setPage(1);
              }}
              onClear={() => {
                setKeyword('');
                setPage(1);
              }}
              placeholder="搜索摘要、动作、操作人或设备…"
              ariaLabel="搜索日志"
            />
          </div>
        </div>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between border-b border-border-seam py-3">
            <CardTitle className="text-sm">日志记录 ({total})</CardTitle>
            <span className="text-xs text-muted-foreground">
              第 {page} / {totalPages} 页
            </span>
          </CardHeader>
          <CardContent className="p-0">
            {logsQ.isPending ? (
              <div className="p-4">
                <PendingRows label="正在加载日志记录…" />
              </div>
            ) : logsQ.isError ? (
              <div className="p-6">
                <Feedback
                  tone="destructive"
                  title="加载日志记录失败"
                  retry={() => void logsQ.refetch()}
                >
                  {logsQ.error instanceof Error ? logsQ.error.message : '请检查网络或权限后重试'}
                </Feedback>
              </div>
            ) : list.length === 0 ? (
              <div className="p-6">
                <Empty title="暂无匹配日志" text="调整筛选条件或执行操作后可在此查看审计轨迹。" />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="border-b border-border-seam bg-surface-recessed text-muted-foreground">
                    <tr>
                      <th className="whitespace-nowrap px-3 py-2 font-medium">时间</th>
                      <th className="whitespace-nowrap px-3 py-2 font-medium">分类</th>
                      <th className="whitespace-nowrap px-3 py-2 font-medium">级别</th>
                      <th className="px-3 py-2 font-medium">事件摘要 / 动作</th>
                      <th className="whitespace-nowrap px-3 py-2 font-medium">操作人 / 设备</th>
                      <th className="whitespace-nowrap px-3 py-2 font-medium">结果</th>
                      <th className="whitespace-nowrap px-3 py-2 font-medium text-right">耗时</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-seam">
                    {list.map((row) => {
                      const cat = CATEGORY_META[row.category] ?? { label: row.category, tone: 'neutral' as const };
                      const lvl = LEVEL_META[row.level] ?? { label: row.level, tone: 'neutral' as const };
                      return (
                        <tr
                          key={row.id}
                          onClick={() => setDetailRow(row)}
                          className="cursor-pointer transition-colors hover:bg-state-hover"
                        >
                          <td className="whitespace-nowrap px-3 py-2 font-mono text-[11px] text-muted-foreground">
                            {new Date(row.createdAt).toLocaleString('zh-CN')}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2">
                            <Badge pill tone={cat.tone}>{cat.label}</Badge>
                          </td>
                          <td className="whitespace-nowrap px-3 py-2">
                            <Badge pill tone={lvl.tone}>{lvl.label}</Badge>
                          </td>
                          <td className="max-w-md px-3 py-2">
                            <div className="truncate font-medium text-foreground">{row.title}</div>
                            <div className="truncate font-mono text-[11px] text-muted-foreground">{row.action}</div>
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                            {row.deviceId > 0 ? (
                              <span>#{row.deviceId} {row.deviceName || '受管设备'}</span>
                            ) : (
                              <span>{row.actorName || '系统'}{row.actorIp ? ` · ${row.actorIp}` : ''}</span>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2">
                            <Badge pill tone={row.status === 'ok' ? 'positive' : 'destructive'}>
                              {row.status === 'ok' ? '成功' : '失败'}
                            </Badge>
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-[11px] text-muted-foreground">
                            {row.durationMs > 0 ? `${row.durationMs} ms` : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {totalPages > 1 && (
              <div className="flex items-center justify-end gap-2 border-t border-border-seam px-3 py-2.5">
                <Button kind="secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                  上一页
                </Button>
                <Button kind="secondary" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
                  下一页
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      </PageContent>

      <ConfirmDialog
        open={confirmCleanup}
        title="确认清理历史日志？"
        description="将永久删除 90 天以前的所有设备、用户与系统审计日志记录，此操作不可撤销。"
        confirmText="确认清理"
        destructive
        pending={cleanupMutation.isPending}
        onCancel={() => setConfirmCleanup(false)}
        onConfirm={() => {
          setConfirmCleanup(false);
          cleanupMutation.mutate();
        }}
      />

      {detailRow && (
        <AdminDialog
          title={`日志详情 #${detailRow.id}`}
          caption={`${detailRow.title} · ${new Date(detailRow.createdAt).toLocaleString('zh-CN')}`}
          onClose={() => setDetailRow(null)}
        >
          <div className="space-y-3 px-5 py-4 text-xs">
            <div className="grid grid-cols-2 gap-2 rounded-md border border-border-seam bg-surface-recessed p-3">
              <div><span className="text-muted-foreground">分类：</span>{CATEGORY_META[detailRow.category]?.label ?? detailRow.category}</div>
              <div><span className="text-muted-foreground">动作：</span><span className="font-mono">{detailRow.action}</span></div>
              <div><span className="text-muted-foreground">操作人：</span>{detailRow.actorName || '系统'}</div>
              <div><span className="text-muted-foreground">来源 IP：</span><span className="font-mono">{detailRow.actorIp || '—'}</span></div>
              {detailRow.deviceId > 0 && (
                <div className="col-span-2">
                  <span className="text-muted-foreground">关联设备：</span>#{detailRow.deviceId} {detailRow.deviceName}
                </div>
              )}
            </div>
            <div>
              <p className="mb-1 font-medium text-foreground">结构化详情</p>
              <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-md border border-border-seam bg-surface-recessed p-3 font-mono text-[11px]">
                {formatDetail(detailRow.detailJson)}
              </pre>
            </div>
            <div className="flex justify-end">
              <Button kind="secondary" onClick={() => setDetailRow(null)}>
                关闭
              </Button>
            </div>
          </div>
        </AdminDialog>
      )}
    </PageShell>
  );
}
