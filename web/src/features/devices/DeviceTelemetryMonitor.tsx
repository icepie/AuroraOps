/* RDev-style Default Monitor View wired to live AuroraOps telemetry WS + inspect APIs. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Device } from '../../api/contracts';
import {
  getDeviceProcesses,
  getDeviceTelemetry,
  openTelemetryWS,
  refreshDeviceProfile,
  type HostMetrics,
  type HostProcess,
  type HostProfile,
} from '../../api/telemetry';
import {
  Badge,
  Button,
  Card,
  CardContent,
  DescriptionGrid,
  DescriptionItem,
  Icon,
  Input,
  SegmentedControl,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Tooltip,
  appToast,
  cn,
} from '../../components/ui';
import { OsIcon } from '../../components/bb/os-icon';
import { useSession } from '../../state/session';
import { DeviceObservedInventorySection } from '../inventory/ObservedInventoryPanel';
import { timeLabel } from './device-model';
import {
  MetricChartCard,
  MetricMeter,
  StatusDot,
  formatBytes,
  formatPercent,
  formatRate,
  formatUptime,
  type ChartPoint,
} from './monitor-primitives';

export type MonitorTimeRange = '2m' | '15m' | '1h';
export type MonitorDisplayMode = 'default' | 'tabs';

const GRID_PREF_KEY = 'auroraops.monitor.grid';
const DISPLAY_MODE_PREF_KEY = 'auroraops.monitor.displayMode';
const MONITOR_SYNC_ID = 'auroraops-device-monitor';

const RANGE_WINDOW_MS: Record<MonitorTimeRange, number> = {
  '2m': 2 * 60 * 1000,
  '15m': 15 * 60 * 1000,
  '1h': 60 * 60 * 1000,
};

const TEMP_PALETTE = [
  'var(--timeline-accent)',
  'var(--attention)',
  'var(--destructive)',
  'var(--success)',
];

function appendBounded(list: HostMetrics[], sample: HostMetrics, maxLen: number): HostMetrics[] {
  if (list.length > 0 && list[list.length - 1].ts === sample.ts) {
    const next = list.slice();
    next[next.length - 1] = sample;
    return next;
  }
  const next = list.length >= maxLen ? list.slice(list.length - maxLen + 1) : list.slice();
  next.push(sample);
  return next;
}

function readBoolPref(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return fallback;
    return raw !== '0';
  } catch {
    return fallback;
  }
}

function readModePref(): MonitorDisplayMode {
  try {
    return window.localStorage.getItem(DISPLAY_MODE_PREF_KEY) === 'tabs' ? 'tabs' : 'default';
  } catch {
    return 'default';
  }
}

export interface DeviceTelemetryMonitorProps {
  device: Device;
  online: boolean;
  onRefresh?: () => void;
  refreshing?: boolean;
}

export function DeviceTelemetryMonitor({
  device,
  online: initialOnline,
  onRefresh,
  refreshing = false,
}: DeviceTelemetryMonitorProps) {
  const { session } = useSession();
  const token = session?.token ?? '';

  const [timeRange, setTimeRange] = useState<MonitorTimeRange>('2m');
  const [displayMode, setDisplayMode] = useState<MonitorDisplayMode>(() => readModePref());
  const [grid, setGrid] = useState<boolean>(() => readBoolPref(GRID_PREF_KEY, true));
  const [paused, setPaused] = useState(false);
  const [sectionTab, setSectionTab] = useState('core');
  const [detailTab, setDetailTab] = useState('disks');
  const [copied, setCopied] = useState(false);
  const [showCpuCores, setShowCpuCores] = useState(false);

  const [streamOnline, setStreamOnline] = useState(initialOnline);
  const [profile, setProfile] = useState<HostProfile | null>(null);
  const [latest, setLatest] = useState<HostMetrics | null>(null);
  const [history, setHistory] = useState<HostMetrics[]>([]);
  const [liveHistory, setLiveHistory] = useState<HostMetrics[]>([]);
  const [loadingSnap, setLoadingSnap] = useState(false);
  const [refreshingProfile, setRefreshingProfile] = useState(false);

  const [processes, setProcesses] = useState<HostProcess[] | null>(null);
  const [procTotal, setProcTotal] = useState(0);
  const [procLoading, setProcLoading] = useState(false);
  const [procError, setProcError] = useState('');
  const [procQuery, setProcQuery] = useState('');

  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  useEffect(() => {
    setStreamOnline(initialOnline);
  }, [initialOnline]);

  // Load initial snapshot whenever device changes
  useEffect(() => {
    setProfile(null);
    setLatest(null);
    setHistory([]);
    setLiveHistory([]);
    setProcesses(null);
    setProcError('');
    if (!token || !device.id) return;

    const ac = new AbortController();
    setLoadingSnap(true);
    getDeviceTelemetry(token, device.id, ac.signal)
      .then((snap) => {
        if (ac.signal.aborted) return;
        setStreamOnline(Boolean(snap.online));
        setProfile(snap.profile ?? null);
        setLatest(snap.latest ?? null);
        setHistory(Array.isArray(snap.history) ? snap.history : []);
        setLiveHistory(Array.isArray(snap.liveHistory) ? snap.liveHistory : []);
        setLoadingSnap(false);
      })
      .catch(() => {
        if (!ac.signal.aborted) setLoadingSnap(false);
      });
    return () => ac.abort();
  }, [token, device.id]);

  // Subscribe to real-time WebSocket telemetry stream
  useEffect(() => {
    if (!token || !device.id || paused) return;
    return openTelemetryWS(token, device.id, {
      onSnapshot: (snap) => {
        setStreamOnline(Boolean(snap.online));
        if (snap.profile) setProfile(snap.profile);
        if (snap.latest) setLatest(snap.latest);
        if (Array.isArray(snap.history)) setHistory(snap.history);
        if (Array.isArray(snap.liveHistory)) setLiveHistory(snap.liveHistory);
      },
      onProfile: (prof) => {
        setStreamOnline(true);
        setProfile(prof);
      },
      onMetrics: (sample) => {
        setStreamOnline(true);
        if (pausedRef.current) return;
        setLatest(sample);
        setLiveHistory((prev) => appendBounded(prev, sample, 120));
        setHistory((prev) => {
          const last = prev[prev.length - 1];
          if (!last || sample.ts - last.ts >= 10_000) {
            return appendBounded(prev, sample, 240);
          }
          return prev;
        });
      },
      onOffline: () => {
        setStreamOnline(false);
      },
    });
  }, [token, device.id, paused]);

  const loadProcesses = useCallback(async () => {
    if (!token || !device.id) return;
    setProcLoading(true);
    setProcError('');
    try {
      const res = await getDeviceProcesses(token, device.id);
      if (res.error) {
        setProcError(res.error);
      } else {
        setProcesses(res.processes ?? []);
        setProcTotal(res.totalCount ?? (res.processes?.length ?? 0));
      }
    } catch (err) {
      setProcError(err instanceof Error ? err.message : '获取进程列表失败');
    } finally {
      setProcLoading(false);
    }
  }, [token, device.id]);

  useEffect(() => {
    if (detailTab === 'processes' && processes === null && streamOnline && !procLoading) {
      void loadProcesses();
    }
  }, [detailTab, processes, streamOnline, procLoading, loadProcesses]);

  const handleRefreshAll = useCallback(async () => {
    onRefresh?.();
    if (!token || !device.id || !streamOnline) return;
    setRefreshingProfile(true);
    try {
      const res = await refreshDeviceProfile(token, device.id);
      if (res.profile) setProfile(res.profile);
    } catch {
      /* ignore if offline */
    } finally {
      setRefreshingProfile(false);
    }
  }, [token, device.id, streamOnline, onRefresh]);

  const handleGridChange = (next: boolean) => {
    setGrid(next);
    try {
      window.localStorage.setItem(GRID_PREF_KEY, next ? '1' : '0');
    } catch {
      /* ignore */
    }
  };

  const handleDisplayModeChange = (next: MonitorDisplayMode) => {
    setDisplayMode(next);
    try {
      window.localStorage.setItem(DISPLAY_MODE_PREF_KEY, next);
    } catch {
      /* ignore */
    }
  };

  const activeSeries = useMemo(() => {
    const src = timeRange === '2m' && liveHistory.length > 0 ? liveHistory : history.length > 0 ? history : liveHistory;
    if (src.length === 0) return [];
    const cutoff = src[src.length - 1].ts - RANGE_WINDOW_MS[timeRange];
    return src.filter((m) => m.ts >= cutoff);
  }, [timeRange, liveHistory, history]);

  const cpuData = useMemo<ChartPoint[]>(
    () => activeSeries.map((s) => ({ ts: s.ts, cpu: s.cpu })),
    [activeSeries],
  );
  const memData = useMemo<ChartPoint[]>(
    () => activeSeries.map((s) => ({ ts: s.ts, used: s.memUsed, cache: s.memBuffCache ?? 0 })),
    [activeSeries],
  );
  const diskData = useMemo<ChartPoint[]>(
    () => activeSeries.map((s) => ({ ts: s.ts, read: s.diskReadBps ?? 0, write: s.diskWriteBps ?? 0 })),
    [activeSeries],
  );
  const netData = useMemo<ChartPoint[]>(
    () => activeSeries.map((s) => ({ ts: s.ts, rx: s.netRxBps ?? 0, tx: s.netTxBps ?? 0 })),
    [activeSeries],
  );
  const loadData = useMemo<ChartPoint[]>(
    () =>
      activeSeries
        .filter((s) => s.hasLoadAvg && s.loadAvg)
        .map((s) => ({ ts: s.ts, l1: s.loadAvg![0], l5: s.loadAvg![1], l15: s.loadAvg![2] })),
    [activeSeries],
  );

  const tempKeys = useMemo(() => {
    const set = new Set<string>();
    for (const s of activeSeries) {
      if (s.temperatures) {
        for (const k of Object.keys(s.temperatures)) set.add(k);
      }
    }
    return Array.from(set).slice(0, 6);
  }, [activeSeries]);

  const tempData = useMemo<ChartPoint[]>(() => {
    if (tempKeys.length === 0) return [];
    return activeSeries
      .filter((s) => s.temperatures && Object.keys(s.temperatures).length > 0)
      .map((s) => {
        const pt: ChartPoint = { ts: s.ts };
        for (const k of tempKeys) {
          if (s.temperatures?.[k] !== undefined) pt[k] = s.temperatures[k];
        }
        return pt;
      });
  }, [activeSeries, tempKeys]);

  const copySummary = useCallback(() => {
    const lines = [
      `设备名称: ${device.name} (#${device.id})`,
      `主机名: ${profile?.hostname || device.hostname || '—'}`,
      `IP 地址: ${(profile?.localIps?.join(', ') || device.ip) || '—'}`,
      `操作系统: ${[profile?.osName || device.osName, profile?.arch || device.architecture].filter(Boolean).join(' / ') || '—'}`,
      `处理器: ${profile?.cpuModel || '—'}${profile?.cpuCores ? ` (${profile.cpuCores}C/${profile.cpuThreads ?? profile.cpuCores}T)` : ''}`,
      `内存: ${latest?.memTotal ? `${formatBytes(latest.memUsed)} / ${formatBytes(latest.memTotal)} (${formatPercent(latest.memPct)})` : formatBytes(profile?.memoryTotal)}`,
      `在线状态: ${streamOnline ? '在线' : '离线'}`,
      ...(latest?.uptimeSec ? [`运行时长: ${formatUptime(latest.uptimeSec)}`] : []),
    ];
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(lines.join('\n')).then(() => {
        setCopied(true);
        appToast.success('已复制设备摘要信息');
        window.setTimeout(() => setCopied(false), 1800);
      });
    }
  }, [device, profile, latest, streamOnline]);

  const waitingText = streamOnline
    ? paused
      ? '已暂停实时刷新，点击「恢复实时」继续接收性能采样。'
      : '等待客户端上报实时性能采样…'
    : '设备当前未在线，客户端上线后自动建立实时监控流。';

  const totalMem = latest?.memTotal || profile?.memoryTotal;
  const specs = [
    ...(profile?.hostname && profile.hostname !== device.name
      ? [{ key: 'host', icon: 'device' as const, value: profile.hostname }]
      : device.hostname && device.hostname !== device.name
        ? [{ key: 'host', icon: 'device' as const, value: device.hostname }]
        : []),
    ...(latest?.uptimeSec
      ? [{ key: 'uptime', icon: 'clock' as const, value: formatUptime(latest.uptimeSec) }]
      : []),
    {
      key: 'os',
      isOs: true,
      value: [profile?.osName || device.osName || '未知系统', profile?.arch || device.architecture]
        .filter(Boolean)
        .join(' · '),
    },
    ...(profile?.cpuModel
      ? [
          {
            key: 'cpu',
            icon: 'cpu' as const,
            value: `${profile.cpuModel}${profile.cpuCores ? ` (${profile.cpuCores}C)` : ''}`,
          },
        ]
      : []),
    ...(totalMem ? [{ key: 'mem', icon: 'memory' as const, value: formatBytes(totalMem) }] : []),
    ...(profile?.localIps?.[0] || device.ip
      ? [{ key: 'ip', icon: 'globe' as const, value: profile?.localIps?.[0] || device.ip }]
      : []),
    ...(device.locationPath || device.locationName || device.location
      ? [{ key: 'loc', icon: 'pin' as const, value: device.locationPath || device.locationName || device.location }]
      : []),
  ];

  const cpuCard = (
    <MetricChartCard
      title="处理器使用率"
      value={latest ? formatPercent(latest.cpu) : '—'}
      subtitle={
        [
          profile?.cpuCores ? `${profile.cpuCores} 核 / ${profile.cpuThreads ?? profile.cpuCores} 线程` : '',
          latest?.hasLoadAvg && latest.loadAvg ? `负载 ${latest.loadAvg.map((v) => v.toFixed(2)).join(' / ')}` : '',
        ]
          .filter(Boolean)
          .join(' · ') || undefined
      }
      action={
        latest?.cpuPerCore && latest.cpuPerCore.length > 0 ? (
          <Button kind="quiet" onClick={() => setShowCpuCores((v) => !v)}>
            {showCpuCores ? '收起核心' : `${latest.cpuPerCore.length} 核心`}
          </Button>
        ) : undefined
      }
      data={cpuData}
      series={[{ key: 'cpu', label: 'CPU 总占用', color: 'var(--timeline-accent)' }]}
      domain={[0, 100]}
      syncId={MONITOR_SYNC_ID}
      loading={loadingSnap}
      valueFormatter={(v) => formatPercent(v)}
      yTickFormatter={(v) => `${Math.round(v)}%`}
      emptyLabel={waitingText}
      footer={
        showCpuCores && latest?.cpuPerCore?.length ? (
          <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 sm:grid-cols-4">
            {latest.cpuPerCore.map((pct, idx) => (
              <div key={idx} className="flex items-center gap-1.5 text-2xs">
                <span className="w-7 shrink-0 font-mono text-muted-foreground">C{idx}</span>
                <MetricMeter value={pct} ariaLabel={`CPU C${idx}`} compact className="min-w-0 flex-1" />
              </div>
            ))}
          </div>
        ) : undefined
      }
    />
  );

  const memCard = (
    <MetricChartCard
      title="内存使用"
      value={latest ? formatBytes(latest.memUsed) : '—'}
      subtitle={
        latest?.memTotal
          ? `总计 ${formatBytes(latest.memTotal)} (${formatPercent(latest.memPct)})${latest.memBuffCache ? ` · 缓存 ${formatBytes(latest.memBuffCache)}` : ''}`
          : undefined
      }
      data={memData}
      series={[
        { key: 'used', label: '已用内存', color: 'var(--success)' },
        { key: 'cache', label: '缓存/缓冲', color: 'var(--timeline-accent)' },
      ]}
      domain={[0, latest?.memTotal || 'auto']}
      syncId={MONITOR_SYNC_ID}
      loading={loadingSnap}
      valueFormatter={(v) => formatBytes(v)}
      yTickFormatter={(v) => formatBytes(v, 0)}
      emptyLabel={waitingText}
      footer={
        latest?.swapTotal ? (
          <div className="flex items-center justify-between gap-3 text-xs">
            <span className="text-muted-foreground">
              Swap: {formatBytes(latest.swapUsed)} / {formatBytes(latest.swapTotal)}
            </span>
            <MetricMeter
              value={latest.swapTotal > 0 ? ((latest.swapUsed ?? 0) / latest.swapTotal) * 100 : 0}
              ariaLabel="Swap"
              compact
            />
          </div>
        ) : undefined
      }
    />
  );

  const diskCard = (
    <MetricChartCard
      title="磁盘吞吐"
      value={
        latest
          ? `读 ${formatRate(latest.diskReadBps)} · 写 ${formatRate(latest.diskWriteBps)}`
          : '—'
      }
      subtitle={
        latest?.diskTotal
          ? `根分区 ${formatBytes(latest.diskUsed)} / ${formatBytes(latest.diskTotal)} (${formatPercent(latest.diskPct)})`
          : undefined
      }
      data={diskData}
      series={[
        { key: 'read', label: '读取', color: 'var(--timeline-accent)' },
        { key: 'write', label: '写入', color: 'var(--attention)' },
      ]}
      syncId={MONITOR_SYNC_ID}
      loading={loadingSnap}
      valueFormatter={(v) => formatRate(v)}
      yTickFormatter={(v) => formatRate(v)}
      emptyLabel={waitingText}
      footer={
        latest?.diskTotal ? (
          <div className="flex items-center justify-between gap-3 text-xs">
            <span className="text-muted-foreground">根分区容量</span>
            <MetricMeter
              value={latest.diskPct}
              warn={75}
              crit={90}
              ariaLabel="根分区容量"
              compact
              className="w-40"
            />
          </div>
        ) : undefined
      }
    />
  );

  const netCard = (
    <MetricChartCard
      title="网络带宽"
      value={
        latest ? `↓ ${formatRate(latest.netRxBps)} · ↑ ${formatRate(latest.netTxBps)}` : '—'
      }
      subtitle={
        latest && (latest.netRxTotal || latest.netTxTotal)
          ? `累计流量 ↓ ${formatBytes(latest.netRxTotal)} / ↑ ${formatBytes(latest.netTxTotal)}`
          : device.ip
            ? `主地址 ${device.ip}`
            : undefined
      }
      data={netData}
      series={[
        { key: 'rx', label: '接收', color: 'var(--success)' },
        { key: 'tx', label: '发送', color: 'var(--timeline-accent)' },
      ]}
      syncId={MONITOR_SYNC_ID}
      loading={loadingSnap}
      valueFormatter={(v) => formatRate(v)}
      yTickFormatter={(v) => formatRate(v)}
      emptyLabel={waitingText}
    />
  );

  const loadCard =
    loadData.length > 0 ? (
      <MetricChartCard
        title="系统负载"
        value={latest?.loadAvg ? latest.loadAvg.map((v) => v.toFixed(2)).join(' / ') : '—'}
        data={loadData}
        series={[
          { key: 'l1', label: '1m', color: 'var(--timeline-accent)' },
          { key: 'l5', label: '5m', color: 'var(--success)' },
          { key: 'l15', label: '15m', color: 'var(--attention)' },
        ]}
        syncId={MONITOR_SYNC_ID}
        valueFormatter={(v) => v.toFixed(2)}
        emptyLabel={waitingText}
      />
    ) : null;

  const tempCard =
    tempData.length > 0 ? (
      <MetricChartCard
        title="硬件温度"
        value={
          latest?.temperatures && Object.keys(latest.temperatures).length > 0
            ? `${Math.max(...Object.values(latest.temperatures)).toFixed(1)} °C`
            : '—'
        }
        data={tempData}
        series={tempKeys.map((k, idx) => ({
          key: k,
          label: k,
          color: TEMP_PALETTE[idx % TEMP_PALETTE.length],
        }))}
        syncId={MONITOR_SYNC_ID}
        valueFormatter={(v) => `${v.toFixed(1)} °C`}
        yTickFormatter={(v) => `${Math.round(v)}°`}
        emptyLabel={waitingText}
      />
    ) : null;

  const gridClass = grid ? 'grid grid-cols-1 gap-3.5 xl:grid-cols-2' : 'grid grid-cols-1 gap-3.5';

  const visibleProcesses = useMemo(() => {
    if (!processes) return [];
    const q = procQuery.trim().toLocaleLowerCase();
    if (!q) return processes;
    return processes.filter(
      (p) =>
        p.name.toLocaleLowerCase().includes(q) ||
        String(p.pid).includes(q) ||
        (p.user ?? '').toLocaleLowerCase().includes(q) ||
        (p.command ?? '').toLocaleLowerCase().includes(q),
    );
  }, [processes, procQuery]);

  return (
    <div className="min-w-0 space-y-4">
      {/* RDev-style MonitorInfoBar */}
      <Card className="min-w-0">
        <div className="flex flex-col gap-2.5 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <Tooltip label="返回设备目录">
                <Link
                  to="/devices"
                  aria-label="返回设备目录"
                  className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
                >
                  <Icon name="left" size={16} />
                </Link>
              </Tooltip>
              <StatusDot
                online={streamOnline}
                tone={streamOnline ? (paused ? 'warning' : 'success') : 'destructive'}
                pulse={streamOnline && !paused}
                className="size-2.5"
              />
              <h2 className="truncate text-base font-semibold tracking-tight text-foreground">
                {device.name}
              </h2>
              <span className="font-mono text-xs text-muted-foreground">#{device.id}</span>
              {device.clientVersion && (
                <Badge pill tone="neutral">
                  {device.clientVersion}
                </Badge>
              )}
              {paused && (
                <Badge pill tone="warning">
                  已暂停
                </Badge>
              )}
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              <SegmentedControl<MonitorTimeRange>
                value={timeRange}
                onChange={setTimeRange}
                ariaLabel="时间窗口"
                options={[
                  { value: '2m', label: '2分钟' },
                  { value: '15m', label: '15分钟' },
                  { value: '1h', label: '1小时' },
                ]}
              />

              <Button onClick={() => setPaused((p) => !p)}>
                <Icon name={paused ? 'activity' : 'clock'} size={14} />
                <span>{paused ? '恢复实时' : '实时'}</span>
              </Button>

              <SegmentedControl<MonitorDisplayMode>
                value={displayMode}
                onChange={handleDisplayModeChange}
                ariaLabel="监控视图模式"
                options={[
                  { value: 'default', label: '默认平铺' },
                  { value: 'tabs', label: '分页签' },
                ]}
              />

              <SegmentedControl<'2' | '1'>
                value={grid ? '2' : '1'}
                onChange={(v) => handleGridChange(v === '2')}
                ariaLabel="图表列数"
                options={[
                  { value: '2', label: '2列' },
                  { value: '1', label: '1列' },
                ]}
              />

              <Tooltip label="刷新硬件配置">
                <Button
                  size="icon"
                  aria-label="刷新设备信息"
                  disabled={refreshing || refreshingProfile}
                  onClick={() => void handleRefreshAll()}
                >
                  <Icon
                    name="refresh"
                    size={14}
                    className={cn(
                      (refreshing || refreshingProfile) &&
                        'animate-spin motion-reduce:animate-none',
                    )}
                  />
                </Button>
              </Tooltip>

              <Button onClick={copySummary}>
                <Icon name={copied ? 'check' : 'file'} size={14} />
                <span>{copied ? '已复制' : '复制摘要'}</span>
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-seam/70 pt-2.5 text-xs text-muted-foreground">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
              <span className="inline-flex items-center gap-1.5 font-medium whitespace-nowrap text-foreground">
                <StatusDot online={streamOnline} tone={streamOnline ? 'success' : 'destructive'} />
                {streamOnline ? '在线' : '离线'}
              </span>
              {specs.map((spec) => (
                <span key={spec.key} className="inline-flex max-w-64 items-center gap-1.5 truncate">
                  {spec.isOs ? (
                    <OsIcon
                      os={profile?.os}
                      osName={profile?.osName || device.osName}
                      osId={profile?.osId}
                      className="size-3.5 shrink-0"
                    />
                  ) : (
                    spec.icon && <Icon name={spec.icon} size={13} className="shrink-0 opacity-75" />
                  )}
                  <span className="truncate">{spec.value}</span>
                </span>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Link
                to={`/ops/desktop?deviceId=${device.id}`}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground no-underline transition-colors hover:bg-state-hover hover:text-foreground"
              >
                <Icon name="device" size={13} />
                桌面
              </Link>
              <Link
                to={`/ops/terminal?deviceId=${device.id}`}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground no-underline transition-colors hover:bg-state-hover hover:text-foreground"
              >
                <Icon name="server" size={13} />
                终端
              </Link>
              <Link
                to={`/ops/files?deviceId=${device.id}`}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground no-underline transition-colors hover:bg-state-hover hover:text-foreground"
              >
                <Icon name="folder" size={13} />
                文件
              </Link>
              <Link
                to={`/devices/${device.id}`}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground no-underline transition-colors hover:bg-state-hover hover:text-foreground"
              >
                <Icon name="info" size={13} />
                详情
              </Link>
            </div>
          </div>
        </div>
      </Card>

      {/* Main Charts Section — Default tiled vs Tabbed */}
      {displayMode === 'default' ? (
        <div className={gridClass}>
          {cpuCard}
          {memCard}
          {diskCard}
          {netCard}
          {loadCard}
          {tempCard}
        </div>
      ) : (
        <Tabs value={sectionTab} onValueChange={setSectionTab}>
          <TabsList>
            <TabsTrigger value="core">CPU 与内存</TabsTrigger>
            <TabsTrigger value="io">磁盘与网络</TabsTrigger>
            {(loadCard || tempCard) && <TabsTrigger value="extra">负载与传感器</TabsTrigger>}
          </TabsList>
          <TabsContent value="core" className={cn('mt-3', gridClass)}>
            {cpuCard}
            {memCard}
          </TabsContent>
          <TabsContent value="io" className={cn('mt-3', gridClass)}>
            {diskCard}
            {netCard}
          </TabsContent>
          {(loadCard || tempCard) && (
            <TabsContent value="extra" className={cn('mt-3', gridClass)}>
              {loadCard}
              {tempCard}
            </TabsContent>
          )}
        </Tabs>
      )}

      {/* Detail Tabs: Disks / Network / Processes / Hardware */}
      <Tabs value={detailTab} onValueChange={setDetailTab}>
        <TabsList>
          <TabsTrigger value="disks">磁盘分区</TabsTrigger>
          <TabsTrigger value="network">网络接口</TabsTrigger>
          <TabsTrigger value="processes">运行进程</TabsTrigger>
          <TabsTrigger value="hardware">硬件配置与观测</TabsTrigger>
        </TabsList>

        <TabsContent value="disks" className="mt-3">
          <Card>
            <CardContent className="p-3">
              {latest?.disks && latest.disks.length > 0 ? (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>挂载点</TableHead>
                        <TableHead>设备</TableHead>
                        <TableHead>文件系统</TableHead>
                        <TableHead>使用率</TableHead>
                        <TableHead className="text-right">容量</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {latest.disks.map((d) => (
                        <TableRow key={`${d.mountpoint}:${d.device ?? ''}`}>
                          <TableCell className="font-mono text-xs font-medium">{d.mountpoint}</TableCell>
                          <TableCell className="font-mono text-xs text-muted-foreground">{d.device || '—'}</TableCell>
                          <TableCell className="text-xs text-muted-foreground">{d.fsType || '—'}</TableCell>
                          <TableCell>
                            <MetricMeter value={d.pct} warn={75} crit={90} ariaLabel={d.mountpoint} compact className="w-40" />
                          </TableCell>
                          <TableCell className="text-right font-mono text-xs tabular-nums text-muted-foreground">
                            {formatBytes(d.used)} / {formatBytes(d.total)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              ) : (
                <div className="py-8 text-center text-xs text-muted-foreground">{waitingText}</div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="network" className="mt-3 space-y-3">
          <Card>
            <CardContent className="p-3">
              {latest?.netIfaces && latest.netIfaces.length > 0 ? (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>网卡接口</TableHead>
                        <TableHead>IP 地址</TableHead>
                        <TableHead className="text-right">接收速率</TableHead>
                        <TableHead className="text-right">发送速率</TableHead>
                        <TableHead className="text-right">累计流量</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {latest.netIfaces.map((nic) => (
                        <TableRow key={nic.name}>
                          <TableCell className="font-mono text-xs font-medium">{nic.name}</TableCell>
                          <TableCell className="font-mono text-xs text-muted-foreground">
                            {nic.addrs?.length ? nic.addrs.join(', ') : '—'}
                          </TableCell>
                          <TableCell className="text-right font-mono text-xs tabular-nums">{formatRate(nic.rxBps)}</TableCell>
                          <TableCell className="text-right font-mono text-xs tabular-nums">{formatRate(nic.txBps)}</TableCell>
                          <TableCell className="text-right font-mono text-xs tabular-nums text-muted-foreground">
                            ↓ {formatBytes(nic.totalRx)} / ↑ {formatBytes(nic.totalTx)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              ) : (
                <DescriptionGrid columns={3}>
                  <DescriptionItem label="主机名" value={device.hostname || '未填写'} />
                  <DescriptionItem label="IP 地址" value={device.ip || '未上报'} />
                  <DescriptionItem label="MAC 地址" value={device.macAddress || '未上报'} />
                  <DescriptionItem label="操作系统" value={device.osName || '未知'} />
                  <DescriptionItem label="系统架构" value={device.architecture || '未知'} />
                  <DescriptionItem label="最近心跳" value={timeLabel(device.heartbeatAt)} />
                </DescriptionGrid>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="processes" className="mt-3">
          <Card>
            <CardContent className="space-y-3 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Input
                    value={procQuery}
                    onChange={(e) => setProcQuery(e.target.value)}
                    placeholder="按进程名、PID、用户或命令行筛选…"
                    className="w-64"
                  />
                  {procTotal > 0 && (
                    <span className="text-xs text-muted-foreground tabular-nums">
                      共 {procTotal} 个进程（展示前 {visibleProcesses.length} 个）
                    </span>
                  )}
                </div>
                <Button disabled={!streamOnline || procLoading} onClick={() => void loadProcesses()}>
                  <Icon
                    name="refresh"
                    size={14}
                    className={cn(procLoading && 'animate-spin motion-reduce:animate-none')}
                  />
                  刷新进程
                </Button>
              </div>
              {procError ? (
                <div className="py-6 text-center text-xs text-destructive-text">{procError}</div>
              ) : procLoading && !processes ? (
                <div className="py-8 text-center text-xs text-muted-foreground">正在采集设备进程列表…</div>
              ) : visibleProcesses.length > 0 ? (
                <div className="max-h-[420px] overflow-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>PID</TableHead>
                        <TableHead>进程名称</TableHead>
                        <TableHead>用户</TableHead>
                        <TableHead className="text-right">CPU</TableHead>
                        <TableHead className="text-right">内存</TableHead>
                        <TableHead>命令行</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {visibleProcesses.slice(0, 100).map((p) => (
                        <TableRow key={p.pid}>
                          <TableCell className="font-mono text-xs tabular-nums text-muted-foreground">{p.pid}</TableCell>
                          <TableCell className="text-xs font-medium text-foreground">{p.appName || p.name}</TableCell>
                          <TableCell className="text-xs text-muted-foreground">{p.user || '—'}</TableCell>
                          <TableCell className="text-right font-mono text-xs tabular-nums">{formatPercent(p.cpuPct)}</TableCell>
                          <TableCell className="text-right font-mono text-xs tabular-nums">{formatBytes(p.memBytes)}</TableCell>
                          <TableCell className="max-w-md truncate font-mono text-xs text-muted-foreground" title={p.command}>
                            {p.command || '—'}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              ) : (
                <div className="py-8 text-center text-xs text-muted-foreground">
                  {streamOnline ? '点击「刷新进程」获取实时进程快照。' : waitingText}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="hardware" className="mt-3 space-y-3">
          {profile && (
            <Card className="overflow-hidden">
              <DescriptionGrid columns={3}>
                <DescriptionItem label="处理器型号" value={profile.cpuModel || '未知'} />
                <DescriptionItem
                  label="核心 / 线程"
                  value={profile.cpuCores ? `${profile.cpuCores} 核 / ${profile.cpuThreads ?? profile.cpuCores} 线程` : '—'}
                />
                <DescriptionItem label="总内存" value={formatBytes(profile.memoryTotal)} />
                <DescriptionItem label="操作系统" value={profile.osName || device.osName || '未知'} />
                <DescriptionItem label="内核版本" value={profile.kernel || device.kernelVersion || '未知'} />
                <DescriptionItem label="GPU" value={profile.gpus?.map((g) => g.name).join(', ') || '未检测到独立 GPU'} />
              </DescriptionGrid>
            </Card>
          )}
          <DeviceObservedInventorySection deviceId={String(device.id)} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
