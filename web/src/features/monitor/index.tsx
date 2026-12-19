import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  CardHeader,
  CardTitle,
  DataTableWrap,
  DescriptionGrid,
  DescriptionItem,
  Empty,
  Icon,
  MetricCard,
  PendingRows,
  Progress,
  SkeletonMetricCard,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tooltip,
} from '../../components/ui';
import {
  ConfirmDialog,
  FilterBar,
  PageContent,
  PageHeader,
  PageShell,
  PageToolbar,
  PaginationBar,
  SearchField,
} from '../../components/patterns';
import { Failed, Unavailable, useExpired } from '../admin';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import * as monitor from './data';
import { LoadSparkline, NetworkTrafficCard, ResourceTrends } from './ResourceTrends';
import { useServiceStream } from './use-service-stream';

const polling = { refetchInterval: 30_000, refetchIntervalInBackground: false, retry: false } as const;
const formatter = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

function Timestamp({ value }: { value: string | null }) {
  if (!value) return <span aria-label="不可用">—</span>;
  return <time dateTime={value}>{formatter.format(new Date(value))}</time>;
}

function ScopedBytes({ value }: { value: number | null }) {
  return value === null ? <span aria-label="不可用">—</span> : <>{monitor.formatBytes(value)}</>;
}

export function ServiceMetricsView({ value }: { value: monitor.ServiceMetrics }) {
  const cpuPercent = value.system.cpuPercent ?? value.cpu.usagePercent;
  const cpuCores = value.host.cpuCores ?? value.logicalCPUs;
  const memPercent = value.system.memoryUsedPercent;
  const memTotal = value.system.memoryTotalBytes ?? value.memory.limitBytes;
  const memUsed = value.system.memoryUsedBytes ?? value.memory.processBytes;
  const memAvail = value.system.memoryAvailableBytes;
  const loadRatio = value.host.loadRatio;
  const loadSummary =
    value.host.load1 !== null && value.host.load5 !== null && value.host.load15 !== null
      ? `${value.host.load1.toFixed(2)} / ${value.host.load5.toFixed(2)} / ${value.host.load15.toFixed(2)}`
      : null;

  return (
    <div className="space-y-4">
      {/* Row 1: HotGo-inspired 4-column KPI cards with BB flush borders */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard
          title="CPU"
          icon={<Icon name="cpu" size={14} />}
          value={cpuPercent === null ? monitor.missingValue : `${monitor.formatNumber(cpuPercent)}%`}
          subtitle={
            value.host.cpuModel ? (
              <span title={value.host.cpuModel}>{value.host.cpuModel}</span>
            ) : (
              `进程 CPU：${monitor.formatNumber(value.cpu.usagePercent, '%')}`
            )
          }
          footerLabel="CPU 核心"
          footerValue={cpuCores === null ? monitor.missingValue : `${monitor.formatNumber(cpuCores)} 核心`}
        >
          <Progress value={cpuPercent} label="CPU 使用率" size="sm" />
        </MetricCard>

        <MetricCard
          title="内存"
          icon={<Icon name="memory" size={14} />}
          value={
            memPercent !== null
              ? `${monitor.formatNumber(memPercent)}%`
              : monitor.formatBytes(value.memory.processBytes)
          }
          subtitle={
            memAvail !== null
              ? `已用 ${monitor.formatBytes(memUsed)} · 剩余 ${monitor.formatBytes(memAvail)}`
              : `进程 RSS ${monitor.formatBytes(value.memory.processBytes)} · Go 分配 ${monitor.formatBytes(value.memory.allocBytes)}`
          }
          footerLabel={value.scope === 'container' ? '容器内存上限' : '总内存'}
          footerValue={monitor.formatBytes(memTotal)}
        >
          <Progress value={memPercent} label="内存使用率" size="sm" />
        </MetricCard>

        <MetricCard
          title="磁盘"
          icon={<Icon name="disk" size={14} />}
          value={
            value.disk.usedBytes === null
              ? <span aria-label="不可用">—</span>
              : `已用 ${monitor.formatBytes(value.disk.usedBytes)}`
          }
          subtitle={
            value.disk.freeBytes !== null
              ? `剩余可用 ${monitor.formatBytes(value.disk.freeBytes)}`
              : '应用数据所在文件系统'
          }
          footerLabel="总容量"
          footerValue={<ScopedBytes value={value.disk.totalBytes} />}
        >
          <Progress
            value={value.disk.usedPercent}
            label="磁盘使用率"
            showLabel
            size="md"
          />
        </MetricCard>

        <MetricCard
          title="系统负载"
          icon={<Icon name="activity" size={14} />}
          value={loadRatio !== null ? `${monitor.formatNumber(loadRatio)}%` : monitor.formatUptime(value.uptimeSeconds)}
          subtitle={loadSummary ? `负载均值 ${loadSummary}` : `协程数 ${monitor.formatNumber(value.goRoutines)}`}
          footerLabel={value.host.processCount !== null ? '总进程数' : '运行范围'}
          footerValue={
            value.host.processCount !== null
              ? `${monitor.formatNumber(value.host.processCount)} 个`
              : value.scope === 'container'
                ? '本容器'
                : '本服务进程'
          }
        >
          <LoadSparkline samples={value.history} />
        </MetricCard>
      </div>

      {/* Row 2: Full-width Real-time Network Traffic Card (HotGo signature) */}
      <NetworkTrafficCard metrics={value} />

      {/* Row 3: Resource Trends (CPU & Memory + Process RSS / Disk) */}
      <ResourceTrends samples={value.history} />

      {/* Row 4: Structured Server & Runtime Info Grids */}
      <div className="grid grid-cols-1 gap-4">
        <Card className="overflow-hidden">
          <CardHeader className="border-b border-border-seam">
            <CardTitle className="flex items-center gap-2">
              <Icon name="server" size={14} className="text-muted-foreground" />
              <span>服务器信息</span>
            </CardTitle>
          </CardHeader>
          <DescriptionGrid columns={4}>
            <DescriptionItem
              label="节点名称"
              value={value.host.nodeName ?? monitor.missingValue}
              mono
            />
            <DescriptionItem
              label="操作系统"
              value={value.host.os ?? value.platform ?? monitor.missingValue}
            />
            <DescriptionItem
              label="系统架构"
              value={value.host.arch ?? value.platform ?? monitor.missingValue}
              mono
            />
            <DescriptionItem
              label="运行环境"
              value={
                <Badge pill tone={value.scope === 'container' ? 'info' : 'neutral'}>
                  {value.scope === 'container' ? '本容器' : '本服务进程'}
                </Badge>
              }
            />
            <DescriptionItem
              label="处理器型号"
              value={value.host.cpuModel ?? monitor.missingValue}
              span={2}
            />
            <DescriptionItem
              label="内核版本"
              value={value.host.kernelVersion ?? monitor.missingValue}
              mono
            />
            <DescriptionItem
              label="负载均值 (1 / 5 / 15m)"
              value={loadSummary ?? monitor.missingValue}
              mono
            />
          </DescriptionGrid>
        </Card>

        <Card className="overflow-hidden">
          <CardHeader className="border-b border-border-seam">
            <CardTitle className="flex items-center gap-2">
              <Icon name="clock" size={14} className="text-muted-foreground" />
              <span>运行信息</span>
            </CardTitle>
          </CardHeader>
          <DescriptionGrid columns={4}>
            <DescriptionItem
              label="Go 版本"
              value={value.goVersion ?? monitor.missingValue}
              mono
            />
            <DescriptionItem
              label="平台目标"
              value={value.platform ?? monitor.missingValue}
              mono
            />
            <DescriptionItem
              label="启动时间"
              value={<Timestamp value={value.startTime} />}
            />
            <DescriptionItem
              label="运行时长"
              value={monitor.formatUptime(value.uptimeSeconds)}
            />
            <DescriptionItem
              label="Goroutine 数量"
              value={monitor.formatNumber(value.goRoutines)}
            />
            <DescriptionItem
              label="进程内存 (RSS)"
              value={monitor.formatBytes(value.memory.processBytes)}
            />
            <DescriptionItem
              label="Go 堆分配 / Sys"
              value={
                value.memory.sysBytes !== null
                  ? `${monitor.formatBytes(value.memory.allocBytes)} / ${monitor.formatBytes(value.memory.sysBytes)}`
                  : monitor.formatBytes(value.memory.allocBytes)
              }
            />
            <DescriptionItem
              label="累计 CPU / GC"
              value={
                value.memory.numGC !== null
                  ? `${monitor.formatNumber(value.cpu.processSeconds, ' 秒')} · GC ${monitor.formatNumber(value.memory.numGC)} 次`
                  : monitor.formatNumber(value.cpu.processSeconds, ' 秒')
              }
            />
          </DescriptionGrid>
        </Card>
      </div>
    </div>
  );
}

export function ServiceMonitorPage() {
  const { session } = useSession();
  const access = useAccess();
  const allowed = access.can(monitor.servicePath);
  const { state, connect } = useServiceStream(allowed ? session?.token : undefined);

  const labels = {
    connecting: '正在连接实时监控…',
    live: '实时推送 · 5s',
    reconnecting: '实时连接中断，正在重连',
    offline: '自动重连已暂停',
    forbidden: '实时监控授权已失效',
    insecure: '需要 HTTPS 或本机地址',
    unsupported: '浏览器不支持 WebSocket',
  } as const;

  const stale = state.snapshot !== null && state.phase !== 'live';
  const retryable = state.phase === 'offline' || state.phase === 'reconnecting';
  const tone =
    state.phase === 'live'
      ? 'positive'
      : state.phase === 'forbidden' || state.phase === 'insecure' || state.phase === 'unsupported'
        ? 'destructive'
        : stale
          ? 'warning'
          : 'neutral';

  return (
    <PageShell>
      <PageHeader
        title="服务监控"
        subtitle="实时观测当前实例的计算资源、网络流量与运行时状态。"
        badge={
          allowed && (
            <Badge dot pill pulse={state.phase === 'live'} tone={tone}>
              {labels[state.phase]}
            </Badge>
          )
        }
        actions={
          allowed && (
            <div className="flex items-center gap-2">
              {state.snapshot && (
                <Tooltip label="磁盘表示应用数据所在文件系统，网络为当前命名空间聚合速率">
                  <span className="inline-flex items-center gap-1 text-xs text-subtle-foreground tabular-nums">
                    <Icon name="info" size={13} />
                    <span>
                      采样于 <Timestamp value={state.snapshot.sampleTime} />
                    </span>
                  </span>
                </Tooltip>
              )}
              {retryable && <Button onClick={connect}>重新连接</Button>}
            </div>
          )
        }
      />

      <PageContent size="wide">
        {!allowed ? (
          <Unavailable />
        ) : (
          <>
            {stale && (
              <AlertBanner
                tone="warning"
                icon={<Icon name="alert" size={15} />}
                title="实时流暂时中断"
                action={retryable ? <Button onClick={connect}>立即重连</Button> : undefined}
              >
                以下为最后一次收到的真实采样，连接恢复后将自动继续刷新。
              </AlertBanner>
            )}
            {!state.snapshot && state.phase === 'forbidden' && (
              <AlertBanner
                tone="destructive"
                icon={<Icon name="alert" size={15} />}
                title="实时监控授权已失效或权限已撤销"
              >
                如需继续查看，请重新登录或联系管理员。
              </AlertBanner>
            )}
            {!state.snapshot && (state.phase === 'connecting' || state.phase === 'reconnecting') && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4" role="status">
                <span className="sr-only">正在连接实时监控</span>
                <SkeletonMetricCard />
                <SkeletonMetricCard />
                <SkeletonMetricCard />
                <SkeletonMetricCard />
              </div>
            )}
            {state.snapshot && <ServiceMetricsView value={state.snapshot} />}
          </>
        )}
      </PageContent>
    </PageShell>
  );
}

export function SessionRevokeConfirmation({
  value,
  token,
  cancel,
  done,
}: {
  value: monitor.OnlineSession;
  token: string;
  cancel(): void;
  done(): void;
}) {
  const mutation = useMutation({
    mutationFn: () => monitor.revokeSession(token, value.id),
    onSuccess: done,
  });
  useExpired(mutation.error);

  return (
    <ConfirmDialog
      title={`下线会话：${value.username}`}
      description="仅结束此会话，对方需要重新登录。同一账号的其他会话不会受此操作影响。"
      confirmText="确认下线"
      destructive
      pending={mutation.isPending}
      error={mutation.error ? <Failed error={mutation.error} /> : undefined}
      onCancel={cancel}
      onConfirm={() => {
        if (!value.current && !mutation.isPending) mutation.mutate();
      }}
    >
      <p className="tabular-nums">
        登录时间：<Timestamp value={value.startedAt} />
      </p>
    </ConfirmDialog>
  );
}

export function OnlineUsersPage() {
  const { session } = useSession();
  const access = useAccess();
  const [page, setPage] = useState(1);
  const [keyword, setKeyword] = useState('');
  const [selection, setSelection] = useState<monitor.OnlineSession | null>(null);
  const [notice, setNotice] = useState('');
  const query = useQueryClient();

  const readable = access.can(monitor.onlinePath);
  const revocable = readable && access.isSuper && access.can(monitor.revokePath, 'POST');
  const result = useQuery({
    ...polling,
    queryKey: monitor.onlineKey(session?.id, page),
    enabled: Boolean(session && readable),
    queryFn: ({ signal }) => monitor.readOnline({ token: session!.token, signal }, page),
  });
  useExpired(result.error);

  const data = result.data;
  useEffect(() => {
    if (data && !result.error && data.list.length === 0 && page > 1) {
      setPage(Math.min(page - 1, Math.max(1, data.pageCount)));
    }
  }, [page, data, result.error]);

  const filtered = useMemo(() => {
    const list = data?.list ?? [];
    const q = keyword.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (item) =>
        item.username.toLowerCase().includes(q) ||
        item.realName.toLowerCase().includes(q),
    );
  }, [data?.list, keyword]);

  const refresh = () => {
    void result.refetch();
  };

  return (
    <PageShell>
      <PageHeader
        title="在线用户"
        subtitle="显示过去 15 分钟内有活动且未到期的后台会话。"
        count={data ? `${data.totalCount} 个会话` : undefined}
        actions={
          readable && (
            <Button onClick={refresh} disabled={result.isFetching}>
              <Icon name="refresh" className={result.isFetching ? 'is-spinning' : undefined} />
              {result.isFetching ? '正在刷新' : '刷新'}
            </Button>
          )
        }
      />

      {!readable ? (
        <PageContent>
          <Unavailable />
        </PageContent>
      ) : (
        <>
          <PageToolbar>
            <FilterBar onSubmit={(e) => e.preventDefault()}>
              <SearchField
                value={keyword}
                onChange={setKeyword}
                onClear={() => setKeyword('')}
                placeholder="筛选当前页用户名或姓名…"
                ariaLabel="筛选在线会话"
              />
            </FilterBar>
            <span className="text-xs text-subtle-foreground">
              当前会话请通过右上角账户菜单退出登录
            </span>
          </PageToolbar>

          <PageContent>
            {notice && (
              <AlertBanner tone="success" icon={<Icon name="check" size={15} />}>
                {notice}
              </AlertBanner>
            )}

            {selection && revocable && !selection.current && session && (
              <SessionRevokeConfirmation
                value={selection}
                token={session.token}
                key={selection.id}
                cancel={() => setSelection(null)}
                done={() => {
                  setSelection(null);
                  setNotice('会话已下线。');
                  void query.invalidateQueries({ queryKey: ['monitor-online', session.id] });
                }}
              />
            )}

            {result.error ? (
              <Failed error={result.error} retry={refresh} />
            ) : !data ? (
              <Card>
                <PendingRows label="正在读取在线会话" />
              </Card>
            ) : filtered.length === 0 ? (
              <Card>
                <Empty
                  filtered={Boolean(keyword.trim())}
                  title={keyword.trim() ? '没有匹配的在线会话' : '暂无可用会话'}
                  text={
                    keyword.trim()
                      ? '请尝试调整筛选关键字。'
                      : '过去 15 分钟内没有符合条件的后台会话。'
                  }
                />
              </Card>
            ) : (
              <Card className="overflow-hidden">
                <DataTableWrap label="在线会话表格">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>用户</TableHead>
                        <TableHead>会话状态</TableHead>
                        <TableHead>登录时间</TableHead>
                        <TableHead>最后活动</TableHead>
                        <TableHead>到期时间</TableHead>
                        {revocable && <TableHead className="text-right">操作</TableHead>}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filtered.map((item) => (
                        <TableRow key={item.id}>
                          <TableCell className="text-foreground">
                            <div className="flex items-center gap-2.5">
                              <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-secondary text-xs font-semibold text-foreground">
                                {(item.realName || item.username).trim().slice(0, 1).toUpperCase() || '?'}
                              </span>
                              <div className="min-w-0">
                                <div className="truncate font-medium text-foreground">
                                  {item.realName || item.username}
                                </div>
                                {item.realName && (
                                  <div className="truncate font-mono text-[11px] text-subtle-foreground">
                                    {item.username}
                                  </div>
                                )}
                              </div>
                            </div>
                          </TableCell>
                          <TableCell>
                            {item.current ? (
                              <Badge dot pill tone="positive">
                                当前会话
                              </Badge>
                            ) : (
                              <Badge dot tone="positive">
                                在线活跃
                              </Badge>
                            )}
                          </TableCell>
                          <TableCell className="whitespace-nowrap tabular-nums">
                            <Timestamp value={item.startedAt} />
                          </TableCell>
                          <TableCell className="whitespace-nowrap tabular-nums">
                            <Timestamp value={item.lastSeenAt} />
                          </TableCell>
                          <TableCell className="whitespace-nowrap tabular-nums">
                            <Timestamp value={item.expiresAt} />
                          </TableCell>
                          {revocable && (
                            <TableCell className="text-right">
                              {!item.current ? (
                                <Button
                                  kind="destructive"
                                  aria-label={'下线会话：' + item.username}
                                  onClick={() => {
                                    setSelection(item);
                                    setNotice('');
                                  }}
                                >
                                  下线
                                </Button>
                              ) : (
                                <span className="text-[11px] text-subtle-foreground">—</span>
                              )}
                            </TableCell>
                          )}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </DataTableWrap>
                <PaginationBar
                  page={data.page}
                  pageCount={data.pageCount}
                  totalCount={data.totalCount}
                  onPageChange={(next) => {
                    setSelection(null);
                    setNotice('');
                    setPage(next);
                  }}
                />
              </Card>
            )}
          </PageContent>
        </>
      )}
    </PageShell>
  );
}
