/* RDev-style Default Monitor View ported for AuroraOps /ops/telemetry. */
import { useCallback, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Device } from '../../api/contracts';
import {
  Badge,
  Button,
  Card,
  CardContent,
  DescriptionGrid,
  DescriptionItem,
  Icon,
  SegmentedControl,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Tooltip,
  appToast,
  cn,
} from '../../components/ui';
import { OsIcon } from '../../components/bb/os-icon';
import { DeviceObservedInventorySection } from '../inventory/ObservedInventoryPanel';
import { timeLabel } from './device-model';
import {
  MetricChartCard,
  StatusDot,
  formatBytes,
  formatPercent,
  formatRate,
  type ChartPoint,
} from './monitor-primitives';

export type MonitorTimeRange = '2m' | '15m' | '1h';
export type MonitorDisplayMode = 'default' | 'tabs';

const GRID_PREF_KEY = 'auroraops.monitor.grid';
const DISPLAY_MODE_PREF_KEY = 'auroraops.monitor.displayMode';
const MONITOR_SYNC_ID = 'auroraops-device-monitor';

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

export interface TelemetrySample {
  ts: number;
  cpuPct?: number;
  memUsed?: number;
  memTotal?: number;
  diskReadBps?: number;
  diskWriteBps?: number;
  diskPct?: number;
  netRxBps?: number;
  netTxBps?: number;
}

export interface DeviceTelemetryMonitorProps {
  device: Device;
  online: boolean;
  samples?: TelemetrySample[];
  onRefresh?: () => void;
  refreshing?: boolean;
}

export function DeviceTelemetryMonitor({
  device,
  online,
  samples = [],
  onRefresh,
  refreshing = false,
}: DeviceTelemetryMonitorProps) {
  const [timeRange, setTimeRange] = useState<MonitorTimeRange>('2m');
  const [displayMode, setDisplayMode] = useState<MonitorDisplayMode>(() => readModePref());
  const [grid, setGrid] = useState<boolean>(() => readBoolPref(GRID_PREF_KEY, true));
  const [paused, setPaused] = useState(false);
  const [sectionTab, setSectionTab] = useState('core');
  const [detailTab, setDetailTab] = useState('hardware');
  const [copied, setCopied] = useState(false);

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

  const latest = samples.length > 0 ? samples[samples.length - 1] : null;
  const cpuData = useMemo<ChartPoint[]>(
    () =>
      samples
        .filter((s) => s.cpuPct !== undefined)
        .map((s) => ({ ts: s.ts, cpu: s.cpuPct })),
    [samples],
  );
  const memData = useMemo<ChartPoint[]>(
    () =>
      samples
        .filter((s) => s.memUsed !== undefined)
        .map((s) => ({ ts: s.ts, used: s.memUsed })),
    [samples],
  );
  const diskData = useMemo<ChartPoint[]>(
    () =>
      samples
        .filter((s) => s.diskReadBps !== undefined || s.diskWriteBps !== undefined)
        .map((s) => ({
          ts: s.ts,
          read: s.diskReadBps ?? 0,
          write: s.diskWriteBps ?? 0,
        })),
    [samples],
  );
  const netData = useMemo<ChartPoint[]>(
    () =>
      samples
        .filter((s) => s.netRxBps !== undefined || s.netTxBps !== undefined)
        .map((s) => ({
          ts: s.ts,
          rx: s.netRxBps ?? 0,
          tx: s.netTxBps ?? 0,
        })),
    [samples],
  );

  const copySummary = useCallback(() => {
    const lines = [
      `设备名称: ${device.name} (#${device.id})`,
      `主机名: ${device.hostname || '—'}`,
      `IP 地址: ${device.ip || '—'}`,
      `操作系统: ${[device.osName, device.architecture].filter(Boolean).join(' / ') || '—'}`,
      `内核版本: ${device.kernelVersion || '—'}`,
      `客户端版本: ${device.clientVersion || '—'}`,
      `位置: ${device.locationPath || device.locationName || device.location || '—'}`,
      `在线状态: ${online ? '在线' : '离线'}`,
      `最近心跳: ${timeLabel(device.heartbeatAt)}`,
    ];
    const text = lines.join('\n');
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).then(() => {
        setCopied(true);
        appToast.success('已复制设备摘要信息');
        window.setTimeout(() => setCopied(false), 1800);
      });
    }
  }, [device, online]);

  const waitingText = online
    ? paused
      ? '已暂停实时刷新，点击「恢复」继续接收性能采样。'
      : '等待客户端上报实时性能采样…'
    : '设备当前未在线，上线并接入实时监控通道后自动展示趋势。';

  const specs = [
    ...(device.hostname && device.hostname !== device.name
      ? [{ key: 'host', icon: 'device' as const, value: device.hostname }]
      : []),
    { key: 'os', isOs: true, value: [device.osName || '未知系统', device.architecture].filter(Boolean).join(' · ') },
    ...(device.ip ? [{ key: 'ip', icon: 'globe' as const, value: device.ip }] : []),
    ...(device.locationPath || device.locationName || device.location
      ? [{ key: 'loc', icon: 'pin' as const, value: device.locationPath || device.locationName || device.location }]
      : []),
    ...(device.heartbeatAt
      ? [{ key: 'hb', icon: 'clock' as const, value: `心跳 ${timeLabel(device.heartbeatAt)}` }]
      : []),
  ];

  const cpuCard = (
    <MetricChartCard
      title="处理器使用率"
      value={latest?.cpuPct !== undefined ? formatPercent(latest.cpuPct) : '—'}
      subtitle={device.architecture ? `架构 ${device.architecture}` : undefined}
      data={cpuData}
      series={[{ key: 'cpu', label: 'CPU', color: 'var(--timeline-accent)' }]}
      domain={[0, 100]}
      syncId={MONITOR_SYNC_ID}
      valueFormatter={(v) => formatPercent(v)}
      yTickFormatter={(v) => `${Math.round(v)}%`}
      emptyLabel={waitingText}
    />
  );

  const memCard = (
    <MetricChartCard
      title="内存使用"
      value={latest?.memUsed !== undefined ? formatBytes(latest.memUsed) : '—'}
      subtitle={
        latest?.memTotal
          ? `总计 ${formatBytes(latest.memTotal)} (${formatPercent(((latest.memUsed ?? 0) / latest.memTotal) * 100)})`
          : undefined
      }
      data={memData}
      series={[{ key: 'used', label: '已用内存', color: 'var(--success)' }]}
      domain={[0, latest?.memTotal || 'auto']}
      syncId={MONITOR_SYNC_ID}
      valueFormatter={(v) => formatBytes(v)}
      yTickFormatter={(v) => formatBytes(v, 0)}
      emptyLabel={waitingText}
    />
  );

  const diskCard = (
    <MetricChartCard
      title="磁盘吞吐"
      value={
        latest && (latest.diskReadBps !== undefined || latest.diskWriteBps !== undefined)
          ? `读 ${formatRate(latest.diskReadBps)} · 写 ${formatRate(latest.diskWriteBps)}`
          : '—'
      }
      subtitle={latest?.diskPct !== undefined ? `根分区占用 ${formatPercent(latest.diskPct)}` : undefined}
      data={diskData}
      series={[
        { key: 'read', label: '读取', color: 'var(--timeline-accent)' },
        { key: 'write', label: '写入', color: 'var(--attention)' },
      ]}
      syncId={MONITOR_SYNC_ID}
      valueFormatter={(v) => formatRate(v)}
      yTickFormatter={(v) => formatRate(v)}
      emptyLabel={waitingText}
    />
  );

  const netCard = (
    <MetricChartCard
      title="网络带宽"
      value={
        latest && (latest.netRxBps !== undefined || latest.netTxBps !== undefined)
          ? `↓ ${formatRate(latest.netRxBps)} · ↑ ${formatRate(latest.netTxBps)}`
          : '—'
      }
      subtitle={device.ip ? `主地址 ${device.ip}` : undefined}
      data={netData}
      series={[
        { key: 'rx', label: '接收', color: 'var(--success)' },
        { key: 'tx', label: '发送', color: 'var(--timeline-accent)' },
      ]}
      syncId={MONITOR_SYNC_ID}
      valueFormatter={(v) => formatRate(v)}
      yTickFormatter={(v) => formatRate(v)}
      emptyLabel={waitingText}
    />
  );

  const gridClass = grid ? 'grid grid-cols-1 gap-3.5 xl:grid-cols-2' : 'grid grid-cols-1 gap-3.5';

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
                online={online}
                tone={online ? (paused ? 'warning' : 'success') : 'destructive'}
                pulse={online && !paused}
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

              {onRefresh && (
                <Tooltip label="刷新设备信息">
                  <Button
                    size="icon"
                    aria-label="刷新设备信息"
                    disabled={refreshing}
                    onClick={onRefresh}
                  >
                    <Icon
                      name="refresh"
                      size={14}
                      className={cn(refreshing && 'animate-spin motion-reduce:animate-none')}
                    />
                  </Button>
                </Tooltip>
              )}

              <Button onClick={copySummary}>
                <Icon name={copied ? 'check' : 'file'} size={14} />
                <span>{copied ? '已复制' : '复制摘要'}</span>
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-seam/70 pt-2.5 text-xs text-muted-foreground">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
              <span className="inline-flex items-center gap-1.5 font-medium whitespace-nowrap text-foreground">
                <StatusDot online={online} tone={online ? 'success' : 'destructive'} />
                {online ? '在线' : '离线'}
              </span>
              {specs.map((spec) => (
                <span
                  key={spec.key}
                  className="inline-flex max-w-64 items-center gap-1.5 truncate"
                >
                  {spec.isOs ? (
                    <OsIcon osName={device.osName} className="size-3.5 shrink-0" />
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
        </div>
      ) : (
        <Tabs value={sectionTab} onValueChange={setSectionTab}>
          <TabsList>
            <TabsTrigger value="core">CPU 与内存</TabsTrigger>
            <TabsTrigger value="io">磁盘与网络</TabsTrigger>
          </TabsList>
          <TabsContent value="core" className={cn('mt-3', gridClass)}>
            {cpuCard}
            {memCard}
          </TabsContent>
          <TabsContent value="io" className={cn('mt-3', gridClass)}>
            {diskCard}
            {netCard}
          </TabsContent>
        </Tabs>
      )}

      {/* Detail Tabs (Hardware Profile / Disks / Network / Processes) */}
      <Tabs value={detailTab} onValueChange={setDetailTab}>
        <TabsList>
          <TabsTrigger value="hardware">硬件配置与观测</TabsTrigger>
          <TabsTrigger value="network">网络与标识</TabsTrigger>
          <TabsTrigger value="processes">运行进程</TabsTrigger>
        </TabsList>
        <TabsContent value="hardware" className="mt-3 space-y-3">
          <DeviceObservedInventorySection deviceId={String(device.id)} />
        </TabsContent>
        <TabsContent value="network" className="mt-3">
          <Card className="overflow-hidden">
            <DescriptionGrid columns={3}>
              <DescriptionItem label="主机名" value={device.hostname || '未填写'} />
              <DescriptionItem label="IP 地址" value={device.ip || '未上报'} />
              <DescriptionItem label="MAC 地址" value={device.macAddress || '未上报'} />
              <DescriptionItem label="操作系统" value={device.osName || '未知'} />
              <DescriptionItem label="系统架构" value={device.architecture || '未知'} />
              <DescriptionItem label="内核版本" value={device.kernelVersion || '未知'} />
            </DescriptionGrid>
          </Card>
        </TabsContent>
        <TabsContent value="processes" className="mt-3">
          <Card>
            <CardContent className="py-8 text-center text-xs text-muted-foreground">
              当前设备暂未推送实时进程快照，客户端启用性能遥测通道后将自动展示进程占用排行。
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
