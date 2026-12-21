/* RDev-style virtualized DeviceCard grid with multi-select, OS icons, metric meters, and quick-jump actions. */
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import type { DeviceRow } from '../../api/contracts';
import type { MetricsSummary } from '../../api/telemetry';
import { OsIcon } from '../../components/bb/os-icon';
import { Badge, Checkbox, Icon, Tooltip, cn } from '../../components/ui';
import { deviceId, missing, statusText, timeLabel } from './device-model';
import { MetricMeter, formatRate, formatUptime } from './monitor-primitives';

const CARD_ROW_HEIGHT = 214;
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
  returnSearch,
}: {
  device: DeviceRow;
  metrics?: MetricsSummary;
  selected: boolean;
  onToggleSelect: (id: string, checked: boolean) => void;
  canDetail: boolean;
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

  const footerMeta =
    netRate ||
    [device.groupName, device.architecture, timeLabel(device.heartbeatAt) !== '—' ? timeLabel(device.heartbeatAt) : '']
      .filter(Boolean)
      .join(' · ') ||
    '暂未上报心跳';

  return (
    <div
      data-device-card={device.id}
      className={cn(
        'flex flex-col justify-between gap-3.5 rounded-lg border bg-card p-4 transition-colors',
        selected
          ? 'border-primary/60 bg-state-active/30'
          : 'border-border-seam hover:border-border',
      )}
    >
      <div className="flex items-start justify-between gap-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <Checkbox
            aria-label={`选择设备 ${displayName}`}
            checked={selected}
            onCheckedChange={(checked) => onToggleSelect(String(device.id), checked)}
          />
          <Link
            to={id ? `/ops/telemetry?deviceId=${id}` : '/devices'}
            className="group flex min-w-0 items-center gap-2.5 text-foreground no-underline"
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border-seam bg-surface-raised">
              <OsIcon osName={device.osName} className="size-4 shrink-0" />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold text-foreground group-hover:underline">
                {displayName}
              </span>
              <span className="block truncate font-mono text-2xs font-normal text-muted-foreground">
                {subParts.join(' · ') || `#${device.id}`}
              </span>
            </span>
          </Link>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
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
          <Badge dot tone={device.online ? 'positive' : 'neutral'}>
            {device.online ? '在线' : '离线'}
          </Badge>
        </div>
      </div>

      {/* RDev-style live metric meters */}
      <div className="space-y-2">
        <div className="flex items-center gap-2.5 text-xs">
          <span className="w-8 shrink-0 text-muted-foreground">CPU</span>
          <MetricMeter value={metrics?.cpu ?? null} ariaLabel="CPU" compact className="min-w-0 flex-1" />
        </div>
        <div className="flex items-center gap-2.5 text-xs">
          <span className="w-8 shrink-0 text-muted-foreground">内存</span>
          <MetricMeter value={metrics?.memPct ?? null} ariaLabel="内存" compact className="min-w-0 flex-1" />
        </div>
        <div className="flex items-center gap-2.5 text-xs">
          <span className="w-8 shrink-0 text-muted-foreground">磁盘</span>
          <MetricMeter value={metrics?.diskPct ?? null} warn={75} crit={90} ariaLabel="磁盘" compact className="min-w-0 flex-1" />
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-border-seam/70 pt-2.5 text-2xs text-muted-foreground">
        <span className="truncate font-mono tabular-nums" title={`最近心跳：${timeLabel(device.heartbeatAt)}`}>
          {footerMeta}
        </span>

        {id && (
          <div className="flex shrink-0 items-center gap-0.5">
            <Tooltip label="桌面控制">
              <Link
                to={`/ops/desktop?deviceId=${id}`}
                aria-label={`桌面控制 ${displayName}`}
                className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
              >
                <Icon name="device" size={14} />
              </Link>
            </Tooltip>
            <Tooltip label="终端控制">
              <Link
                to={`/ops/terminal?deviceId=${id}`}
                aria-label={`终端控制 ${displayName}`}
                className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
              >
                <Icon name="terminal" size={14} />
              </Link>
            </Tooltip>
            <Tooltip label="文件管理">
              <Link
                to={`/ops/files?deviceId=${id}`}
                aria-label={`文件管理 ${displayName}`}
                className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
              >
                <Icon name="folder" size={14} />
              </Link>
            </Tooltip>
            <Tooltip label="性能监控">
              <Link
                to={`/ops/telemetry?deviceId=${id}`}
                aria-label={`性能监控 ${displayName}`}
                className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
              >
                <Icon name="activity" size={14} />
              </Link>
            </Tooltip>
            {canDetail && (
              <Tooltip label="设备详情">
                <Link
                  to={`/devices/${id}`}
                  state={{ returnTo: '/devices' + returnSearch }}
                  aria-label={`查看详情 ${displayName}`}
                  className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
                >
                  <Icon name="info" size={14} />
                </Link>
              </Tooltip>
            )}
          </div>
        )}
      </div>
    </div>
  );
});

export interface DeviceCardGridProps {
  devices: DeviceRow[];
  metricsByDevice?: Record<string, MetricsSummary>;
  selectedIds: Record<string, boolean>;
  onToggleSelect: (id: string, checked: boolean) => void;
  canDetail: boolean;
}

export function DeviceCardGrid({
  devices,
  metricsByDevice,
  selectedIds,
  onToggleSelect,
  canDetail,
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
