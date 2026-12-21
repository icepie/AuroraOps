/* RDev monitor primitives ported for AuroraOps device cards and telemetry views. */
import { useId, type ReactNode } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Card, CardContent, CardHeader, CardTitle, cn } from '../../components/ui';

export type MeterTone = 'good' | 'warn' | 'crit';

export function getMeterTone(value: number, warn = 65, crit = 90): MeterTone {
  if (value >= crit) return 'crit';
  if (value >= warn) return 'warn';
  return 'good';
}

export function formatBytes(bytes?: number | null, decimals = 1): string {
  if (bytes === undefined || bytes === null || !Number.isFinite(bytes) || bytes < 0) {
    return '—';
  }
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / 1024 ** idx;
  const fixed = idx === 0 ? 0 : val >= 100 ? 0 : decimals;
  return `${val.toFixed(fixed)} ${units[idx]}`;
}

export function formatRate(bytesPerSec?: number | null): string {
  if (
    bytesPerSec === undefined ||
    bytesPerSec === null ||
    !Number.isFinite(bytesPerSec) ||
    bytesPerSec < 0
  ) {
    return '—';
  }
  if (bytesPerSec === 0) return '0 B/s';
  return `${formatBytes(bytesPerSec, 1)}/s`;
}

export function formatPercent(value?: number | null, decimals = 1): string {
  if (value === undefined || value === null || !Number.isFinite(value)) return '—';
  return `${value.toFixed(decimals)}%`;
}

export function formatUptime(seconds?: number | null): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return '—';
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  if (mins > 0) return `${mins}m`;
  return `${Math.floor(seconds)}s`;
}

export function formatClockTime(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function StatusDot({
  online = true,
  pulse = false,
  tone,
  className,
}: {
  online?: boolean;
  pulse?: boolean;
  tone?: 'success' | 'warning' | 'destructive' | 'muted';
  className?: string;
}) {
  const resolved = tone ?? (online ? 'success' : 'muted');
  const color =
    resolved === 'success'
      ? 'bg-success'
      : resolved === 'warning'
        ? 'bg-attention'
        : resolved === 'destructive'
          ? 'bg-destructive'
          : 'bg-muted-foreground/45';
  return (
    <span className={cn('relative inline-flex size-2 shrink-0', className)} aria-hidden="true">
      {pulse && resolved === 'success' && (
        <span
          className={cn(
            'absolute inline-flex size-full animate-ping rounded-full opacity-55 motion-reduce:animate-none',
            color,
          )}
        />
      )}
      <span className={cn('relative inline-flex size-full rounded-full', color)} />
    </span>
  );
}

const BAR_COLORS: Record<MeterTone, string> = {
  good: 'bg-success',
  warn: 'bg-attention',
  crit: 'bg-destructive',
};

const TEXT_COLORS: Record<MeterTone, string> = {
  good: 'text-foreground',
  warn: 'text-warning-text',
  crit: 'text-destructive-text',
};

export function MetricMeter({
  value,
  warn = 65,
  crit = 90,
  label,
  ariaLabel,
  compact = false,
  className,
}: {
  value?: number | null;
  warn?: number;
  crit?: number;
  label?: string;
  ariaLabel?: string;
  compact?: boolean;
  className?: string;
}) {
  if (value === undefined || value === null || !Number.isFinite(value)) {
    return (
      <div className={cn('flex items-center gap-2.5', compact ? 'w-24' : 'min-w-28', className)}>
        <div className="h-1.5 min-w-8 flex-1 overflow-hidden rounded-full bg-surface-recessed" />
        <span className="w-10 shrink-0 text-right text-xs text-muted-foreground tabular-nums">
          —
        </span>
      </div>
    );
  }
  const clamped = Math.max(0, Math.min(100, value));
  const tone = getMeterTone(clamped, warn, crit);
  return (
    <div className={cn('flex items-center gap-2.5', compact ? 'w-24' : 'min-w-28', className)}>
      <div
        className="h-1.5 min-w-8 flex-1 overflow-hidden rounded-full bg-surface-recessed"
        role="progressbar"
        aria-label={ariaLabel}
        aria-valuenow={Math.round(clamped)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className={cn('h-full rounded-full transition-[width] duration-300', BAR_COLORS[tone])}
          style={{ width: `${clamped}%` }}
        />
      </div>
      <span
        className={cn(
          'w-10 shrink-0 text-right tabular-nums',
          compact ? 'text-xs font-medium' : 'text-xs font-semibold',
          TEXT_COLORS[tone],
        )}
      >
        {label ?? `${clamped.toFixed(clamped >= 100 ? 0 : 1)}%`}
      </span>
    </div>
  );
}

export interface ChartSeries {
  key: string;
  label: string;
  color: string;
  stackId?: string;
}

export interface ChartPoint {
  ts: number;
  [key: string]: number | string | undefined;
}

export function MetricChartCard({
  title,
  value,
  subtitle,
  action,
  data,
  series,
  domain,
  syncId,
  loading = false,
  valueFormatter,
  yTickFormatter,
  emptyLabel,
  height = 200,
  footer,
  className,
}: {
  title: string;
  value?: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  data: ChartPoint[];
  series: ChartSeries[];
  domain?: [number | 'auto' | 'dataMin', number | 'auto' | 'dataMax'];
  syncId?: string;
  loading?: boolean;
  valueFormatter: (v: number) => string;
  yTickFormatter?: (v: number) => string;
  emptyLabel: string;
  height?: number;
  footer?: ReactNode;
  className?: string;
}) {
  const uid = useId().replace(/:/g, '');
  const gradId = (idx: number) => `ao-grad-${uid}-${idx}`;
  const isDenseOverlap = series.length > 2 && series.every((s) => !s.stackId);
  const topOpacity = isDenseOverlap ? 0.14 : 0.32;

  return (
    <Card className={cn('flex min-w-0 flex-col overflow-hidden', className)}>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-2 space-y-0 pb-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <CardTitle className="text-sm font-semibold text-foreground">{title}</CardTitle>
            {action && <div className="flex shrink-0 items-center gap-1.5">{action}</div>}
          </div>
          {(value !== undefined || subtitle !== undefined) && (
            <div className="mt-1 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
              {value !== undefined && (
                <span className="text-lg font-semibold tracking-tight tabular-nums text-foreground">
                  {value}
                </span>
              )}
              {subtitle !== undefined && (
                <span className="min-w-0 break-words text-xs text-muted-foreground tabular-nums">
                  {subtitle}
                </span>
              )}
            </div>
          )}
          {series.length > 1 && (
            <div
              className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-muted-foreground"
              data-chart-legend=""
            >
              {series.map((s) => (
                <span key={s.key} className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  <span
                    className="size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: s.color }}
                    aria-hidden="true"
                  />
                  <span>{s.label}</span>
                </span>
              ))}
            </div>
          )}
        </div>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col pt-1">
        {loading && data.length === 0 ? (
          <div
            className="animate-pulse rounded-md bg-surface-recessed motion-reduce:animate-none"
            style={{ height }}
            role="status"
            aria-label={emptyLabel}
          />
        ) : data.length === 0 ? (
          <div
            className="flex items-center justify-center rounded-md border border-dashed border-border-seam text-xs text-muted-foreground"
            style={{ height }}
          >
            {emptyLabel}
          </div>
        ) : (
          <div style={{ height }} className="w-full min-w-0">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart
                data={data}
                syncId={syncId}
                margin={{ top: 6, right: 14, left: -4, bottom: 0 }}
              >
                <defs>
                  {series.map((s, idx) => (
                    <linearGradient key={s.key} id={gradId(idx)} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor={s.color} stopOpacity={topOpacity} />
                      <stop offset="95%" stopColor={s.color} stopOpacity={0.02} />
                    </linearGradient>
                  ))}
                </defs>
                <CartesianGrid
                  vertical={false}
                  stroke="var(--border-seam)"
                  strokeDasharray="3 3"
                  opacity={0.75}
                />
                <XAxis
                  dataKey="ts"
                  type="number"
                  domain={['dataMin', 'dataMax']}
                  tickFormatter={(v) => formatClockTime(Number(v))}
                  tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
                  tickLine={false}
                  axisLine={false}
                  minTickGap={40}
                />
                <YAxis
                  domain={domain ?? [0, 'auto']}
                  tickFormatter={(v) =>
                    yTickFormatter ? yTickFormatter(Number(v)) : valueFormatter(Number(v))
                  }
                  tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
                  tickLine={false}
                  axisLine={false}
                  width={58}
                />
                <Tooltip
                  isAnimationActive={false}
                  content={({ active, payload, label }) => {
                    if (!active || !payload || payload.length === 0) return null;
                    return (
                      <div className="rounded-lg border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
                        <div className="mb-1 font-mono text-2xs text-muted-foreground">
                          {formatClockTime(Number(label))}
                        </div>
                        <div className="flex flex-col gap-1">
                          {payload.map((entry) => {
                            const key = String(entry.dataKey ?? '');
                            const meta = series.find((s) => s.key === key);
                            const num = Number(entry.value ?? 0);
                            return (
                              <div key={key} className="flex items-center justify-between gap-4">
                                <span className="flex items-center gap-1.5 text-muted-foreground">
                                  <span
                                    className="size-2 shrink-0 rounded-full"
                                    style={{ backgroundColor: meta?.color ?? entry.color }}
                                  />
                                  <span>{meta?.label ?? entry.name}</span>
                                </span>
                                <span className="font-medium tabular-nums text-foreground">
                                  {valueFormatter(num)}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  }}
                />
                {series.map((s, idx) => (
                  <Area
                    key={s.key}
                    type="monotone"
                    dataKey={s.key}
                    name={s.label}
                    stackId={s.stackId}
                    stroke={s.color}
                    strokeWidth={1.75}
                    fill={`url(#${gradId(idx)})`}
                    isAnimationActive={false}
                    dot={false}
                    activeDot={{ r: 3.5, strokeWidth: 0 }}
                  />
                ))}
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
        {footer && <div className="mt-auto border-t border-border-seam pt-2.5">{footer}</div>}
      </CardContent>
    </Card>
  );
}
