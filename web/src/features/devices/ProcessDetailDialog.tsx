/* RDev-aligned on-demand Process Detail modal with live refresh, parent/child drill-down, ports, and sockets. */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getDeviceProcessDetail,
  type HostProcess,
  type HostProcessDetail,
} from '../../api/telemetry';
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Icon,
  cn,
} from '../../components/ui';
import { formatBytes, formatPercent, formatRate, formatUptime } from './monitor-primitives';
import { formatCpuTime, resolveProcessIconSrc } from './process-tree';

function stateBadgeTone(state?: string): 'positive' | 'warning' | 'destructive' | 'neutral' {
  switch ((state || '').toLowerCase()) {
    case 'running':
      return 'positive';
    case 'disk':
      return 'warning';
    case 'zombie':
    case 'stopped':
      return 'destructive';
    default:
      return 'neutral';
  }
}

export function ProcessDetailDialog({
  token,
  deviceId,
  online,
  initialProcess,
  listIcons,
  onClose,
}: {
  token?: string;
  deviceId: number | string;
  online: boolean;
  initialProcess: HostProcess | null;
  listIcons?: Record<string, string> | null;
  onClose: () => void;
}) {
  const open = initialProcess !== null;
  const [navStack, setNavStack] = useState<HostProcess[]>([]);
  const [detail, setDetail] = useState<HostProcessDetail | null>(null);
  const [detailIcons, setDetailIcons] = useState<Record<string, string> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [copiedField, setCopiedField] = useState('');
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (initialProcess) {
      setNavStack([initialProcess]);
      setDetail(null);
      setDetailIcons(null);
      setError('');
      setAutoRefresh(true);
    } else {
      setNavStack([]);
      setDetail(null);
      setDetailIcons(null);
      setError('');
    }
  }, [initialProcess]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const currentSeed = navStack.length > 0 ? navStack[navStack.length - 1] : null;
  const activePid = currentSeed?.pid ?? 0;

  const fetchDetail = useCallback(
    async (pid: number, silent = false) => {
      if (!token || !deviceId || !online || pid <= 0) return;
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      if (!silent) setLoading(true);
      try {
        const res = await getDeviceProcessDetail(token, deviceId, pid, ctrl.signal);
        if (ctrl.signal.aborted) return;
        if (res.error) {
          setError(res.error);
        } else if (res.processDetail) {
          setError('');
          setDetail(res.processDetail);
          if (res.icons) {
            setDetailIcons((prev) => ({ ...(prev ?? {}), ...res.icons }));
          }
        }
      } catch (err) {
        if (ctrl.signal.aborted) return;
        setError(err instanceof Error ? err.message : '加载进程详情失败');
      } finally {
        if (!ctrl.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [token, deviceId, online],
  );

  useEffect(() => {
    if (!open || activePid <= 0 || !online) return;
    setDetail(null);
    setError('');
    void fetchDetail(activePid, false);
  }, [open, activePid, online, fetchDetail]);

  useEffect(() => {
    if (!open || !autoRefresh || !online || activePid <= 0) return;
    const timer = window.setInterval(() => {
      void fetchDetail(activePid, true);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [open, autoRefresh, online, activePid, fetchDetail]);

  const handleCopy = (field: string, value?: string) => {
    if (!value || typeof navigator === 'undefined' || !navigator.clipboard) return;
    void navigator.clipboard.writeText(value).then(() => {
      setCopiedField(field);
      window.setTimeout(() => setCopiedField((cur) => (cur === field ? '' : cur)), 1600);
    });
  };

  const navigateToProcess = (proc: HostProcess) => {
    if (proc.pid === activePid) return;
    setNavStack((prev) => [...prev, proc]);
  };

  const navigateBack = () => {
    setNavStack((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev));
  };

  const proc = detail?.process ?? currentSeed;
  const mergedIcons = { ...(listIcons ?? {}), ...(detailIcons ?? {}) };
  const iconSrc = proc ? resolveProcessIconSrc(proc, mergedIcons) : undefined;
  const nowSec = Math.floor(Date.now() / 1000);
  const procUptimeSec =
    proc?.startTime && proc.startTime > 0 && nowSec > proc.startTime
      ? nowSec - proc.startTime
      : 0;
  const fullCmd = detail?.commandFull || proc?.command || '';
  const children = detail?.children ?? [];
  const connections = detail?.connections ?? [];
  const ports = detail?.ports ?? [];
  const awakeReasons = detail?.awakeReasons ?? [];

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent wide className="flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="border-b border-border-seam px-5 py-4">
          <div className="flex items-start justify-between gap-3 pr-7">
            <div className="flex min-w-0 items-start gap-2.5">
              {navStack.length > 1 && (
                <Button
                  type="button"
                  kind="quiet"
                  size="icon"
                  onClick={navigateBack}
                  className="-ml-1.5 mt-0.5 size-7 shrink-0"
                  aria-label="返回上一进程"
                >
                  <Icon name="left" size={14} />
                </Button>
              )}
              {iconSrc ? (
                <img
                  src={iconSrc}
                  alt=""
                  className="mt-0.5 size-7 shrink-0 rounded-sm object-contain"
                />
              ) : (
                <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-sm border border-border-seam bg-surface-recessed">
                  <Icon name="terminal" size={14} className="text-muted-foreground" />
                </div>
              )}
              <div className="min-w-0">
                <DialogTitle className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                  <span className="truncate">{proc?.appName || proc?.name || `PID ${activePid}`}</span>
                  <span className="font-mono text-xs font-normal text-muted-foreground tabular-nums">
                    PID {activePid}
                  </span>
                  {proc?.state && (
                    <Badge pill tone={stateBadgeTone(proc.state)}>
                      {proc.state}
                    </Badge>
                  )}
                  {proc?.isHelper && (
                    <Badge tone="neutral">Helper</Badge>
                  )}
                  {proc?.restricted && (
                    <Badge tone="warning">受限</Badge>
                  )}
                </DialogTitle>
                <DialogDescription className="mt-0.5 truncate text-xs text-muted-foreground">
                  {proc?.appName && proc.appName !== proc.name
                    ? `${proc.name}${proc.user ? ` · ${proc.user}` : ''}`
                    : proc?.user || '进程详情'}
                </DialogDescription>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                type="button"
                kind="secondary"
                disabled={!online}
                onClick={() => setAutoRefresh((prev) => !prev)}
                aria-label={autoRefresh ? '暂停实时刷新' : '恢复实时刷新'}
              >
                <Icon name="clock" size={13} />
                <span className="hidden sm:inline">{autoRefresh ? '实时刷新' : '已暂停'}</span>
              </Button>
              <Button
                type="button"
                kind="secondary"
                size="icon"
                disabled={!online || loading}
                onClick={() => activePid > 0 && void fetchDetail(activePid, false)}
                aria-label="刷新进程详情"
              >
                <Icon name="refresh" size={14} className={cn(loading && 'animate-spin motion-reduce:animate-none')} />
              </Button>
            </div>
          </div>
        </DialogHeader>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {error && (
            <div role="alert" className="rounded-md border border-surface-destructive-border bg-surface-destructive px-3 py-2 text-xs text-destructive-text">
              {error}
            </div>
          )}

          {proc && (
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="rounded-md border border-border-seam bg-surface-recessed/60 p-2.5">
                <div className="text-2xs text-muted-foreground">CPU</div>
                <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-foreground">
                  {formatPercent(proc.cpuPct)}
                </div>
                {proc.cpuTimeSec !== undefined && proc.cpuTimeSec > 0 && (
                  <div className="mt-0.5 font-mono text-2xs text-muted-foreground tabular-nums">
                    累计：{formatCpuTime(proc.cpuTimeSec)}
                  </div>
                )}
              </div>

              <div className="rounded-md border border-border-seam bg-surface-recessed/60 p-2.5">
                <div className="text-2xs text-muted-foreground">内存</div>
                <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-foreground">
                  {formatBytes(proc.memBytes)}
                </div>
                <div className="mt-0.5 font-mono text-2xs text-muted-foreground tabular-nums">
                  {formatPercent(proc.memPct)}
                  {detail?.memVms ? ` · VMS ${formatBytes(detail.memVms)}` : ''}
                </div>
              </div>

              <div className="rounded-md border border-border-seam bg-surface-recessed/60 p-2.5">
                <div className="text-2xs text-muted-foreground">磁盘 I/O</div>
                <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-foreground">
                  R {formatRate(proc.diskReadBps ?? 0)}
                </div>
                <div className="mt-0.5 font-mono text-2xs text-muted-foreground tabular-nums">
                  W {formatRate(proc.diskWriteBps ?? 0)}
                  {(detail?.diskReadTotal || detail?.diskWriteTotal) ? (
                    <span> · Σ {formatBytes((detail.diskReadTotal ?? 0) + (detail.diskWriteTotal ?? 0))}</span>
                  ) : null}
                </div>
              </div>

              <div className="rounded-md border border-border-seam bg-surface-recessed/60 p-2.5">
                <div className="text-2xs text-muted-foreground">
                  {proc.gpuPct ? 'GPU / ' : ''}线程数
                </div>
                <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-foreground">
                  {proc.gpuPct ? `${formatPercent(proc.gpuPct)} · ` : ''}
                  {proc.threads || '—'}
                </div>
                <div className="mt-0.5 font-mono text-2xs text-muted-foreground tabular-nums">
                  {detail?.openFds ? `句柄：${detail.openFds}` : `子进程：${children.length}`}
                </div>
              </div>
            </div>
          )}

          {awakeReasons.length > 0 && (
            <div className="rounded-md border border-surface-warning-border bg-surface-warning px-3 py-2">
              <div className="flex items-center gap-1.5 text-xs font-medium text-warning-text">
                <Icon name="alert" size={14} />
                <span>阻止系统休眠</span>
              </div>
              <ul className="mt-1 space-y-0.5 font-mono text-2xs text-warning-text">
                {awakeReasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            </div>
          )}

          {proc && (
            <section className="space-y-2">
              <h4 className="text-xs font-semibold text-foreground">进程元数据</h4>
              <dl className="grid grid-cols-1 gap-x-5 gap-y-2.5 rounded-md border border-border-seam p-3 sm:grid-cols-2">
                <div>
                  <dt className="text-2xs text-muted-foreground">父进程</dt>
                  <dd className="mt-0.5 text-xs">
                    {detail?.parent ? (
                      <button
                        type="button"
                        onClick={() => navigateToProcess(detail.parent!)}
                        className="inline-flex cursor-pointer items-center gap-1.5 font-mono text-xs text-primary hover:underline"
                      >
                        <span>{detail.parent.appName || detail.parent.name}</span>
                        <span className="text-muted-foreground">({detail.parent.pid})</span>
                      </button>
                    ) : proc.ppid ? (
                      <span className="font-mono text-xs text-foreground tabular-nums">PID {proc.ppid}</span>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </dd>
                </div>

                <div>
                  <dt className="text-2xs text-muted-foreground">用户 / Nice</dt>
                  <dd className="mt-0.5 font-mono text-xs text-foreground">
                    {proc.user || '—'}
                    {proc.nice !== undefined && proc.nice !== 0 ? ` · nice ${proc.nice}` : ''}
                  </dd>
                </div>

                <div>
                  <dt className="text-2xs text-muted-foreground">启动时间</dt>
                  <dd className="mt-0.5 font-mono text-xs text-foreground tabular-nums">
                    {proc.startTime ? (
                      <>
                        {new Date(proc.startTime * 1000).toLocaleString('zh-CN', { hour12: false })}
                        {procUptimeSec > 0 ? ` (${formatUptime(procUptimeSec)})` : ''}
                      </>
                    ) : (
                      '—'
                    )}
                  </dd>
                </div>

                <div>
                  <dt className="text-2xs text-muted-foreground">监听端口</dt>
                  <dd className="mt-0.5 flex flex-wrap items-center gap-1">
                    {ports.length > 0 ? (
                      ports.map((port) => (
                        <Badge key={port} tone="neutral" className="font-mono text-2xs tabular-nums">
                          :{port}
                        </Badge>
                      ))
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
                  </dd>
                </div>

                {proc.exe && (
                  <div className="sm:col-span-2">
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-2xs text-muted-foreground">可执行文件</dt>
                      <button
                        type="button"
                        onClick={() => handleCopy('exe', proc.exe)}
                        className="inline-flex cursor-pointer items-center gap-1 text-2xs text-muted-foreground hover:text-foreground"
                      >
                        <Icon name={copiedField === 'exe' ? 'check' : 'copy'} size={12} />
                        <span>{copiedField === 'exe' ? '已复制' : '复制'}</span>
                      </button>
                    </div>
                    <dd className="mt-0.5 break-all font-mono text-2xs text-foreground">{proc.exe}</dd>
                  </div>
                )}

                {detail?.cwd && (
                  <div className="sm:col-span-2">
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-2xs text-muted-foreground">工作目录</dt>
                      <button
                        type="button"
                        onClick={() => handleCopy('cwd', detail.cwd)}
                        className="inline-flex cursor-pointer items-center gap-1 text-2xs text-muted-foreground hover:text-foreground"
                      >
                        <Icon name={copiedField === 'cwd' ? 'check' : 'copy'} size={12} />
                        <span>{copiedField === 'cwd' ? '已复制' : '复制'}</span>
                      </button>
                    </div>
                    <dd className="mt-0.5 break-all font-mono text-2xs text-foreground">{detail.cwd}</dd>
                  </div>
                )}

                {fullCmd && (
                  <div className="sm:col-span-2">
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-2xs text-muted-foreground">完整命令</dt>
                      <button
                        type="button"
                        onClick={() => handleCopy('cmd', fullCmd)}
                        className="inline-flex cursor-pointer items-center gap-1 text-2xs text-muted-foreground hover:text-foreground"
                      >
                        <Icon name={copiedField === 'cmd' ? 'check' : 'copy'} size={12} />
                        <span>{copiedField === 'cmd' ? '已复制' : '复制'}</span>
                      </button>
                    </div>
                    <dd className="mt-1 max-h-28 overflow-y-auto break-all rounded-sm bg-surface-recessed p-2 font-mono text-2xs text-foreground">
                      {fullCmd}
                    </dd>
                  </div>
                )}
              </dl>
            </section>
          )}

          <section className="space-y-2">
            <h4 className="text-xs font-semibold text-foreground">子进程 ({children.length})</h4>
            {children.length === 0 ? (
              <p className="rounded-md border border-dashed border-border-seam px-3 py-3 text-xs text-muted-foreground">
                {loading && !detail ? '正在加载…' : '暂无直接子进程'}
              </p>
            ) : (
              <div className="max-h-52 overflow-y-auto rounded-md border border-border-seam bg-card">
                <table className="w-full border-separate border-spacing-0 text-left text-xs">
                  <thead className="text-2xs text-muted-foreground">
                    <tr>
                      <th className="sticky top-0 z-10 border-b border-border-seam bg-surface-recessed-solid px-2.5 py-1.5 font-medium">PID</th>
                      <th className="sticky top-0 z-10 border-b border-border-seam bg-surface-recessed-solid px-2.5 py-1.5 font-medium">进程</th>
                      <th className="sticky top-0 z-10 hidden border-b border-border-seam bg-surface-recessed-solid px-2.5 py-1.5 text-right font-medium sm:table-cell">线程</th>
                      <th className="sticky top-0 z-10 border-b border-border-seam bg-surface-recessed-solid px-2.5 py-1.5 text-right font-medium">CPU</th>
                      <th className="sticky top-0 z-10 border-b border-border-seam bg-surface-recessed-solid px-2.5 py-1.5 text-right font-medium">内存</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-seam/60">
                    {children.map((child) => {
                      const childIcon = resolveProcessIconSrc(child, mergedIcons);
                      return (
                        <tr
                          key={child.pid}
                          onClick={() => navigateToProcess(child)}
                          className="cursor-pointer transition-colors hover:bg-surface-recessed/80"
                        >
                          <td className="px-2.5 py-1.5 font-mono text-2xs tabular-nums text-muted-foreground">
                            {child.pid}
                          </td>
                          <td className="max-w-xs px-2.5 py-1.5">
                            <div className="flex items-center gap-1.5">
                              {childIcon ? (
                                <img src={childIcon} alt="" className="size-3.5 shrink-0 rounded-xs object-contain" />
                              ) : (
                                <Icon name="terminal" size={13} className="shrink-0 text-muted-foreground/60" />
                              )}
                              <span className="truncate font-medium text-foreground">{child.name}</span>
                              {child.isHelper && (
                                <Badge tone="neutral" className="text-[10px]">Helper</Badge>
                              )}
                            </div>
                          </td>
                          <td className="hidden px-2.5 py-1.5 text-right font-mono text-2xs tabular-nums text-muted-foreground sm:table-cell">
                            {child.threads || '—'}
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-mono text-2xs tabular-nums">
                            {formatPercent(child.cpuPct)}
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-mono text-2xs tabular-nums text-muted-foreground">
                            {formatBytes(child.memBytes)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="space-y-2">
            <h4 className="text-xs font-semibold text-foreground">网络连接 ({connections.length})</h4>
            {connections.length === 0 ? (
              <p className="rounded-md border border-dashed border-border-seam px-3 py-3 text-xs text-muted-foreground">
                {loading && !detail ? '正在加载…' : '暂无活跃网络连接或监听套接字'}
              </p>
            ) : (
              <div className="max-h-52 overflow-y-auto rounded-md border border-border-seam bg-card">
                <table className="w-full border-separate border-spacing-0 text-left text-xs">
                  <thead className="text-2xs text-muted-foreground">
                    <tr>
                      <th className="sticky top-0 z-10 border-b border-border-seam bg-surface-recessed-solid px-2.5 py-1.5 font-medium">协议</th>
                      <th className="sticky top-0 z-10 border-b border-border-seam bg-surface-recessed-solid px-2.5 py-1.5 font-medium">本地地址</th>
                      <th className="sticky top-0 z-10 border-b border-border-seam bg-surface-recessed-solid px-2.5 py-1.5 font-medium">远端地址</th>
                      <th className="sticky top-0 z-10 border-b border-border-seam bg-surface-recessed-solid px-2.5 py-1.5 text-right font-medium">状态</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-seam/60 font-mono text-2xs">
                    {connections.map((conn, idx) => (
                      <tr key={`${conn.proto}-${conn.localAddr}-${conn.remoteAddr || ''}-${idx}`}>
                        <td className="px-2.5 py-1.5 uppercase text-muted-foreground">{conn.proto}</td>
                        <td className="break-all px-2.5 py-1.5 text-foreground">{conn.localAddr}</td>
                        <td className="break-all px-2.5 py-1.5 text-muted-foreground">{conn.remoteAddr || '—'}</td>
                        <td className="px-2.5 py-1.5 text-right">
                          {conn.state ? <Badge tone="neutral">{conn.state}</Badge> : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
