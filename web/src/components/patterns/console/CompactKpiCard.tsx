import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { RollingNumber, Skeleton, cn } from '../../ui';

export interface CompactKpiCardProps {
  title: string;
  value?: ReactNode;
  /** Optional session syncKey to render numeric values with Veynode RollingNumber. */
  rollingSyncKey?: string;
  meta?: ReactNode;
  topRight?: ReactNode;
  visual?: ReactNode;
  children?: ReactNode;
  loading?: boolean;
  delayMs?: number;
  to?: string;
  className?: string;
}

export function CompactKpiCard({
  title,
  value,
  rollingSyncKey,
  meta,
  topRight,
  visual,
  children,
  loading = false,
  delayMs,
  to,
  className,
}: CompactKpiCardProps) {
  const baseClass = cn(
    'group flex flex-col justify-between rounded-xl border border-border bg-card px-4 py-3.5 shadow-[var(--a-shadow-card)] transition-colors',
    to && 'hover:border-[var(--a-border-strong)]',
    className,
  );

  const renderedValue =
    value == null
      ? '—'
      : rollingSyncKey && (typeof value === 'string' || typeof value === 'number')
        ? <RollingNumber value={value} syncKey={rollingSyncKey} />
        : value;

  const inner = (
    <>
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="truncate font-medium">{title}</span>
        {topRight && <div className="shrink-0">{topRight}</div>}
      </div>
      {children ? (
        <div className="mt-2.5">{loading ? <Skeleton delayMs={delayMs} className="h-7 w-full rounded" /> : children}</div>
      ) : (
        <div className="mt-2 flex items-end justify-between gap-2">
          <div className="flex min-w-0 items-baseline gap-2">
            {loading ? (
              <Skeleton delayMs={delayMs} className="h-7 w-16 rounded" />
            ) : (
              <span className="font-mono text-2xl font-semibold tracking-tight text-foreground tabular-nums">
                {renderedValue}
              </span>
            )}
            {meta && <span className="truncate text-2xs text-muted-foreground tabular-nums">{meta}</span>}
          </div>
          {visual && <div className="shrink-0">{visual}</div>}
        </div>
      )}
    </>
  );

  if (to) {
    return (
      <Link to={to} className={baseClass}>
        {inner}
      </Link>
    );
  }
  return <div className={baseClass}>{inner}</div>;
}

export function SparklineVisual({ className }: { className?: string }) {
  return (
    <svg
      width="56"
      height="22"
      viewBox="0 0 56 22"
      className={cn('shrink-0 text-success', className)}
      aria-hidden="true"
    >
      <path
        d="M2 18 L14 14 L24 16 L36 8 L46 10 L54 4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function EqualizerVisual({ className }: { className?: string }) {
  return (
    <div className={cn('flex h-5 items-end gap-1', className)} aria-hidden="true">
      <span className="h-2.5 w-1 rounded-full bg-timeline-accent/55" />
      <span className="h-4 w-1 rounded-full bg-timeline-accent" />
      <span className="h-3 w-1 rounded-full bg-timeline-accent/70" />
      <span className="h-4.5 w-1 rounded-full bg-timeline-accent" />
    </div>
  );
}

export interface DualMeterItem {
  label: string;
  valueText: string;
  percent: number;
  barClassName?: string;
}

export function DualMeterVisual({ items }: { items: [DualMeterItem, DualMeterItem] }) {
  return (
    <div className="grid grid-cols-2 gap-3 text-2xs tabular-nums">
      {items.map((item) => (
        <div key={item.label}>
          <div className="flex items-center justify-between text-muted-foreground">
            <span>{item.label}</span>
            <span className="font-mono text-foreground">{item.valueText}</span>
          </div>
          <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-surface-recessed">
            <div
              className={cn('h-full rounded-full', item.barClassName ?? 'bg-timeline-accent')}
              style={{ width: `${Math.min(100, Math.max(4, item.percent))}%` }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}
