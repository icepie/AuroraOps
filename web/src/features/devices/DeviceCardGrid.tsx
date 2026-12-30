/* RDev-style virtualized DeviceCard grid with multi-select, OS icons, metric meters, and quick-jump actions. */
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import type { DeviceRow } from '../../api/contracts';
import type { MetricsSummary } from '../../api/telemetry';
import { OsIcon } from '../../components/bb/os-icon';
import { Badge, Checkbox, Icon, Tooltip, cn } from '../../components/ui';
import { deviceId, missing, statusText, timeLabel } from './device-model';
import { DeviceActionMenu, type DeviceSingleActionHandlers } from './DeviceActionMenu';
import { MetricMeter, StatusDot, formatRate, formatUptime } from './monitor-primitives';

const CARD_ROW_HEIGHT = 276;
const CARD_ROW_GAP = 12;
const VIRTUALIZE_THRESHOLD = 24;
const ROW_OVERSCAN = 2;

function resolveColumnCount(width: number): number {
  if (width >= 1120) return 3;
  if (width >= 680) return 2;
  return 1;
}

const DeviceCard = memo(function DeviceCard({
  device,
  metrics,
  selected,
  onToggleSelect,
  canDetail,
  onRename,
  actionHandlers,
  returnSearch,
}: {
  device: DeviceRow;
  metrics?: MetricsSummary;
  selected: boolean;
  onToggleSelect: (id: string, checked: boolean) => void;
  canDetail: boolean;
  onRename?: (device: DeviceRow) => void;
  actionHandlers?: DeviceSingleActionHandlers;
  returnSearch: string;
}) {
  const id = deviceId(String(device.id));
  const displayName = device.name || '未命名设备';
  const locText = missing(device.locationPath || device.locationName || device.location);
  const subParts = [
    device.ip || (device.hostname && device.hostname !== displayName ? device.hostname : ''),
    locText !== '—' ? locText : '',
    device.clientVersion || '',
  ].filter(Boolean);
  const netRate =
    metrics && (metrics.netRxBps !== undefined || metrics.netTxBps !== undefined)
      ? `↓ ${formatRate(metrics.netRxBps)} · ↑ ${formatRate(metrics.netTxBps)}`
      : '';

  const telemetryRate =
    netRate ||
    [device.groupName, timeLabel(device.heartbeatAt) !== '—' ? timeLabel(device.heartbeatAt) : '']
      .filter(Boolean)
      .join(' · ') ||
    '—';

  return (
    <div
      data-device-card={device.id}
      className={cn(
        'flex flex-col justify-between gap-3 rounded-lg border bg-card p-3.5 transition-colors',
        selected
          ? 'border-primary/60 bg-state-active/30'
          : 'border-border-seam hover:border-border',
      )}
    >
      {/* Row 1: RDev-aligned Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Checkbox
            aria-label={`选择设备 ${displayName}`}
            checked={selected}
            onCheckedChange={(checked) => onToggleSelect(String(device.id), checked)}
          />
          {id && canDetail ? (
            <Link
              to={`/devices/${id}`}
              state={{ returnTo: '/devices' + returnSearch }}
              className="group/title flex min-w-0 items-center gap-2.5 font-semibold text-foreground no-underline"
            >
              <span className="relative flex size-8 shrink-0 items-center justify-center rounded-lg border border-border-seam bg-surface-recessed/80">
                <OsIcon osName={device.osName} className="size-4 shrink-0" />
                <StatusDot
                  online={Boolean(device.online)}
                  pulse={false}
                  className="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-card"
                />
              </span>
              <span className="min-w-0">
                <span className="block truncate text-sm text-foreground group-hover/title:underline">
                  {displayName}
                </span>
                <span className="block truncate text-2xs font-normal text-muted-foreground">
                  {subParts.join(' · ') || `#${device.id}`}
                </span>
              </span>
            </Link>
          ) : (
            <div className="flex min-w-0 items-center gap-2.5 font-semibold text-foreground">
              <span className="relative flex size-8 shrink-0 items-center justify-center rounded-lg border border-border-seam bg-surface-recessed/80">
                <OsIcon osName={device.osName} className="size-4 shrink-0" />
                <StatusDot
                  online={Boolean(device.online)}
                  pulse={false}
                  className="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-card"
                />
              </span>
              <span className="min-w-0">
                <span className="block truncate text-sm text-foreground">
                  {displayName}
                </span>
                <span className="block truncate text-2xs font-normal text-muted-foreground">
                  {subParts.join(' · ') || `#${device.id}`}
                </span>
              </span>
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {metrics?.uptimeSec ? (
            <span className="font-mono text-2xs whitespace-nowrap text-muted-foreground">
              {formatUptime(metrics.uptimeSec)}
            </span>
          ) : null}
          {device.status === 2 && (
            <Badge pill tone="warning">
              {statusText(device.status)}
            </Badge>
          )}
          <span
            className={cn(
              'inline-flex items-center rounded-md px-2 py-0.5 text-2xs font-medium whitespace-nowrap',
              device.online
                ? 'bg-surface-success text-success-foreground'
                : 'bg-surface-warning text-warning-text',
            )}
          >
            {device.online ? '在线' : '离线'}
          </span>
        </div>
      </div>

      {/* Row 2: RDev-aligned live metric meters (label | value | bar) */}
      <div className="space-y-1.5">
        <div className="flex items-center gap-2 text-xs">
          <span className="w-12 shrink-0 text-muted-foreground">CPU</span>
          <MetricMeter value={metrics?.cpu ?? null} ariaLabel="CPU" compact className="min-w-0 flex-1" />
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span className="w-12 shrink-0 text-muted-foreground">内存</span>
          <MetricMeter value={metrics?.memPct ?? null} ariaLabel="内存" compact className="min-w-0 flex-1" />
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span className="w-12 shrink-0 text-muted-foreground">磁盘</span>
          <MetricMeter value={metrics?.diskPct ?? null} warn={75} crit={90} ariaLabel="磁盘" compact className="min-w-0 flex-1" />
        </div>
        {metrics?.gpuPct !== undefined && (
          <div className="flex items-center gap-2 text-xs">
            <span className="w-12 shrink-0 text-muted-foreground">GPU</span>
            <MetricMeter value={metrics.gpuPct} ariaLabel="GPU" compact className="min-w-0 flex-1" />
          </div>
        )}
      </div>

      {/* Row 3: RDev-aligned Network Rate + Temp / Battery strip */}
      <div className="flex items-center justify-between gap-2 border-t border-border-seam/70 pt-2 text-2xs text-muted-foreground tabular-nums">
        <span className="truncate font-mono" title={`最近心跳：${timeLabel(device.heartbeatAt)}`}>
          {telemetryRate}
        </span>
        <div className="flex shrink-0 items-center gap-2">
          {metrics?.tempMax !== undefined && (
            <span className="whitespace-nowrap">{metrics.tempMax.toFixed(0)}°C</span>
          )}
          {metrics?.batteryPct !== undefined && (
            <span className="whitespace-nowrap">{metrics.batteryPct.toFixed(0)}%</span>
          )}
        </div>
      </div>

      {/* Row 4: RDev-aligned Dedicated Action Row */}
      {id && (
        <div className="flex items-center justify-between gap-1 border-t border-border-seam/70 pt-2">
          <div className="flex items-center gap-1">
            <Tooltip label="终端控制">
              <Link
                to={`/ops/terminal?deviceId=${id}`}
                aria-label={`终端控制 ${displayName}`}
                className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
              >
                <Icon name="terminal" size={15} />
              </Link>
            </Tooltip>
            <Tooltip label="桌面控制">
              <Link
                to={`/ops/desktop?deviceId=${id}`}
                aria-label={`桌面控制 ${displayName}`}
                className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
              >
                <Icon name="device" size={15} />
              </Link>
            </Tooltip>
            <Tooltip label="文件管理">
              <Link
                to={`/ops/files?deviceId=${id}`}
                aria-label={`文件管理 ${displayName}`}
                className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
              >
                <Icon name="folder" size={15} />
              </Link>
            </Tooltip>
            <Tooltip label="性能监控">
              <Link
                to={`/ops/telemetry?deviceId=${id}`}
                aria-label={`性能监控 ${displayName}`}
                className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
              >
                <Icon name="activity" size={15} />
              </Link>
            </Tooltip>
          </div>
          <div className="flex items-center gap-1">
            {onRename && (
              <Tooltip label="修改名称">
                <button
                  type="button"
                  aria-label={`修改名称 ${displayName}`}
                  onClick={() => onRename(device)}
                  className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
                >
                  <Icon name="edit" size={15} />
                </button>
              </Tooltip>
            )}
            {actionHandlers ? (
              <DeviceActionMenu
                device={device}
                handlers={{ ...actionHandlers, returnSearch }}
              />
            ) : canDetail ? (
              <Tooltip label="设备详情">
                <Link
                  to={`/devices/${id}`}
                  state={{ returnTo: '/devices' + returnSearch }}
                  aria-label={`查看详情 ${displayName}`}
                  className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
                >
                  <Icon name="more" size={15} />
                </Link>
              </Tooltip>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
});

export interface DeviceCardGridProps {
  devices: DeviceRow[];
  metricsByDevice?: Record<string, MetricsSummary>;
  selectedIds: Record<string, boolean>;
  onToggleSelect: (id: string, checked: boolean) => void;
  canDetail: boolean;
  onRename?: (device: DeviceRow) => void;
  actionHandlers?: DeviceSingleActionHandlers;
}

export function DeviceCardGrid({
  devices,
  metricsByDevice,
  selectedIds,
  onToggleSelect,
  canDetail,
  onRename,
  actionHandlers,
}: DeviceCardGridProps) {
  const location = useLocation();
  const containerRef = useRef<HTMLDivElement>(null);
  const [cols, setCols] = useState(3);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(680);

  const shouldVirtualize = devices.length > VIRTUALIZE_THRESHOLD;

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const sync = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0) setCols(resolveColumnCount(rect.width));
      if (rect.height > 0) setViewportHeight(rect.height);
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const rows = useMemo(() => {
    const out: DeviceRow[][] = [];
    for (let i = 0; i < devices.length; i += cols) {
      out.push(devices.slice(i, i + cols));
    }
    return out;
  }, [devices, cols]);

  if (!shouldVirtualize) {
    return (
      <div
        ref={containerRef}
        data-device-card-grid=""
        className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3"
      >
        {devices.map((device) => (
          <DeviceCard
            key={device.id}
            device={device}
            metrics={metricsByDevice?.[String(device.id)]}
            selected={Boolean(selectedIds[String(device.id)])}
            onToggleSelect={onToggleSelect}
            canDetail={canDetail}
            onRename={onRename}
            actionHandlers={actionHandlers}
            returnSearch={location.search}
          />
        ))}
      </div>
    );
  }

  const stride = CARD_ROW_HEIGHT + CARD_ROW_GAP;
  const totalHeight = Math.max(0, rows.length * stride - CARD_ROW_GAP);
  const startRow = Math.max(0, Math.floor(scrollTop / stride) - ROW_OVERSCAN);
  const visibleRowCount = Math.ceil(viewportHeight / stride) + ROW_OVERSCAN * 2;
  const endRow = Math.min(rows.length, startRow + visibleRowCount);

  return (
    <div
      ref={containerRef}
      data-device-card-grid=""
      data-virtualized="true"
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      className="max-h-[72vh] overflow-y-auto pr-1"
    >
      <div className="relative w-full" style={{ height: `${totalHeight}px` }}>
        {rows.slice(startRow, endRow).map((rowItems, idx) => {
          const rowIndex = startRow + idx;
          return (
            <div
              key={rowIndex}
              className="absolute inset-x-0 grid gap-3"
              style={{
                top: `${rowIndex * stride}px`,
                gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
              }}
            >
              {rowItems.map((device) => (
                <DeviceCard
                  key={device.id}
                  device={device}
                  metrics={metricsByDevice?.[String(device.id)]}
                  selected={Boolean(selectedIds[String(device.id)])}
                  onToggleSelect={onToggleSelect}
                  canDetail={canDetail}
                  onRename={onRename}
                  actionHandlers={actionHandlers}
                  returnSearch={location.search}
                />
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
