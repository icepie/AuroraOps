import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge, Button, Empty, Icon } from '../../components/ui';
import { Failed, Pager, Panel, Unavailable, useExpired } from '../admin';
import { AdminDialog } from '../admin/AdminDialog';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import * as monitor from './data';
import { ResourceTrends } from './ResourceTrends';
import { useServiceStream } from './use-service-stream';
import './monitor.css';

const polling = { refetchInterval: 30_000, refetchIntervalInBackground: false, retry: false } as const;
const formatter = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

function Timestamp({ value }: { value: string }) {
  return <time dateTime={value}>{formatter.format(new Date(value))}</time>;
}

function Refresh({ running, onClick }: { running: boolean; onClick(): void }) {
  return <Button onClick={onClick} disabled={running}><Icon name="refresh" className={running ? 'is-spinning' : undefined} />
    {running ? '正在刷新' : '刷新'}
  </Button>;
}

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return <div><dt>{label}</dt><dd>{value}</dd></div>;
}

function PendingMonitor() {
  return <p className="monitor-hint" role="status">正在读取监控数据…</p>;
}

function ScopedBytes({ value }: { value: number | null }) {
  return value === null ? <span aria-label="不可用">—</span> : monitor.formatBytes(value);
}

export function ServiceMetricsView({ value }: { value: monitor.ServiceMetrics }) {
  return <>
    <div className="monitor-summary">
      <Badge>{value.scope === 'container' ? '本容器' : '本服务进程'}</Badge>
      <span>采样于 <Timestamp value={value.sampleTime} /></span>
    </div>
    <div className="monitor-panels">
      <section className="monitor-card"><h2>运行时</h2><dl>
        <Stat label="运行时间" value={monitor.formatUptime(value.uptimeSeconds)} />
        <Stat label="系统 / 架构" value={value.platform ?? monitor.missingValue} />
        <Stat label="Go 版本" value={value.goVersion ?? monitor.missingValue} />
        <Stat label="协程数" value={monitor.formatNumber(value.goRoutines)} />
      </dl></section>
      <section className="monitor-card"><h2>处理器</h2><dl>
        <Stat label="Go 可用 CPU 并行度" value={monitor.formatNumber(value.logicalCPUs)} />
        <Stat label="进程累计 CPU 时间" value={monitor.formatNumber(value.cpu.processSeconds, ' 秒')} />
        <Stat label="进程 CPU 使用率" value={monitor.formatNumber(value.cpu.usagePercent, '%')} />
      </dl></section>
      <section className="monitor-card"><h2>内存</h2><dl>
        <Stat label="进程内存" value={monitor.formatBytes(value.memory.processBytes)} />
        <Stat label="Go 已分配内存" value={monitor.formatBytes(value.memory.allocBytes)} />
        <Stat label="容器内存上限" value={monitor.formatBytes(value.memory.limitBytes)} />
      </dl></section>
      <section className="monitor-card"><h2>磁盘</h2>
        <p className="monitor-card-scope">应用数据所在文件系统，不是应用独占用量。</p><dl>
          <Stat label="文件系统已用" value={<ScopedBytes value={value.disk.usedBytes} />} />
          <Stat label="文件系统总容量" value={<ScopedBytes value={value.disk.totalBytes} />} />
        </dl></section>
      <section className="monitor-card"><h2>网络</h2>
        <p className="monitor-card-scope">当前网络命名空间的累计流量，不是此应用的独占流量。</p><dl>
          <Stat label="累计接收" value={<ScopedBytes value={value.network.receivedBytes} />} />
          <Stat label="累计发送" value={<ScopedBytes value={value.network.sentBytes} />} />
        </dl></section>
    </div>
    <p className="monitor-hint">仅展示此实例可观测的指标，不代表整台宿主机。在线时约每 5 秒推送一次。</p>
    <ResourceTrends samples={value.history} />
  </>;
}

export function ServiceMonitorPage() {
  const { session } = useSession();
  const access = useAccess();
  const allowed = access.can(monitor.servicePath);
  const { state, connect } = useServiceStream(allowed ? session?.token : undefined);
  const labels = {
    connecting: '正在连接实时监控…',
    live: '实时连接已建立',
    reconnecting: '实时连接中断，正在重新连接',
    offline: '自动重连已暂停',
    forbidden: '实时监控授权已失效或权限已撤销',
    insecure: '实时监控需要 HTTPS 或本机地址',
    unsupported: '当前浏览器不支持 WebSocket',
  } as const;
  const stale = state.snapshot !== null && state.phase !== 'live';
  const retryable = state.phase === 'offline' || state.phase === 'reconnecting';
  return <Panel title="服务监控" subtitle="查看 AuroraOps 当前实例的实时运行指标。"
    actions={allowed && retryable && <Button onClick={connect}>重新连接</Button>}>
    {!allowed ? <Unavailable /> : <>
      <p className="monitor-hint monitor-live-status" role="status">
        <Badge dot tone={state.phase === 'live' ? 'positive' : stale ? 'warning' : 'neutral'}>{labels[state.phase]}</Badge>
        {stale && <span>以下为最后收到的采样，不是实时数据。</span>}
      </p>
      {state.snapshot && <ServiceMetricsView value={state.snapshot} />}
      {!state.snapshot && state.phase === 'forbidden' && <p className="monitor-hint">如需继续查看，请重新登录或联系管理员。</p>}
    </>}
  </Panel>;
}

export function OnlineSessionRow({ value, revoke }: { value: monitor.OnlineSession; revoke?: () => void }) {
  return <li className="monitor-session">
    <div className="monitor-session-person">
      <strong>{value.realName || value.username}</strong>
      {value.realName && <small>{value.username}</small>}
      {value.current && <Badge tone="positive">当前会话</Badge>}
    </div>
    <dl className="monitor-session-times">
      <Stat label="登录时间" value={<Timestamp value={value.startedAt} />} />
      <Stat label="最后活动" value={<Timestamp value={value.lastSeenAt} />} />
      <Stat label="到期时间" value={<Timestamp value={value.expiresAt} />} />
    </dl>
    {!value.current && revoke && <Button className="monitor-revoke" onClick={revoke} aria-label={'下线会话：' + value.username}>下线</Button>}
  </li>;
}

export function SessionRevokeConfirmation({ value, token, cancel, done }: {
  value: monitor.OnlineSession; token: string; cancel(): void; done(): void;
}) {
  const mutation = useMutation({ mutationFn: () => monitor.revokeSession(token, value.id), onSuccess: done });
  useExpired(mutation.error);
  return <AdminDialog title={`下线会话：${value.username}`} onClose={cancel} pending={mutation.isPending}
    caption="仅结束此会话，对方需要重新登录。同一账号的其他会话不会受此操作影响。">
    <p>登录时间：<Timestamp value={value.startedAt} /></p>
    {mutation.error && <Failed error={mutation.error} />}
    <div className="admin-actions ao-dialog-footer">
      <Button data-dialog-focus onClick={cancel} disabled={mutation.isPending}>取消</Button>
      <Button kind="primary" disabled={mutation.isPending} onClick={() => { if (!value.current && !mutation.isPending) mutation.mutate(); }}>确认下线</Button>
    </div>
  </AdminDialog>;
}

export function OnlineUsersPage() {
  const { session } = useSession();
  const access = useAccess();
  const [page, setPage] = useState(1);
  const [selection, setSelection] = useState<monitor.OnlineSession | null>(null);
  const [notice, setNotice] = useState('');
  const query = useQueryClient();
  const readable = access.can(monitor.onlinePath);
  const revocable = readable && access.isSuper && access.can(monitor.revokePath, 'POST');
  const result = useQuery({
    ...polling, queryKey: monitor.onlineKey(session?.id, page), enabled: Boolean(session && readable),
    queryFn: ({ signal }) => monitor.readOnline({ token: session!.token, signal }, page),
  });
  useExpired(result.error);
  const data = result.data;
  useEffect(() => {
    if (data && !result.error && data.list.length === 0 && page > 1) setPage(Math.min(page - 1, Math.max(1, data.pageCount)));
  }, [page, data, result.error]);
  const refresh = () => { void result.refetch(); };
  return <Panel title="在线用户" subtitle="显示过去 15 分钟内有活动且未到期的后台会话。当前会话请通过退出登录结束。"
    actions={readable && <Refresh running={result.isFetching} onClick={refresh} />}>
    {!readable ? <Unavailable /> : result.error ? <Failed error={result.error} retry={refresh} /> : !data ? <PendingMonitor /> : <>
      {notice && <p className="admin-notice" role="status">{notice}</p>}
      {selection && revocable && !selection.current && session && <SessionRevokeConfirmation
        value={selection} token={session.token} key={selection.id} cancel={() => setSelection(null)} done={() => {
          setSelection(null);
          setNotice('会话已下线。');
          void query.invalidateQueries({ queryKey: ['monitor-online', session.id] });
        }} />}
      {data.list.length === 0 ? <Empty title="暂无可用会话" text="过去 15 分钟内没有符合条件的后台会话。" /> :
        <ul className="monitor-sessions" aria-label="后台会话">
          {data.list.map((item) => <OnlineSessionRow value={item} key={item.id}
            revoke={revocable ? () => { setSelection(item); setNotice(''); } : undefined} />)}
        </ul>}
      <Pager page={data.page} count={data.pageCount} total={data.totalCount} setPage={(next) => { setSelection(null); setNotice(''); setPage(next); }} />
    </>}
  </Panel>;
}
