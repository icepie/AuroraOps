/* Linear progress bar with semantic threshold tones and accessible ARIA semantics. */
import * as React from 'react';
import { cn } from './utils';

export type ProgressTone = 'auto' | 'default' | 'positive' | 'warning' | 'destructive' | 'info';

export interface ProgressProps extends React.HTMLAttributes<HTMLDivElement> {
  value: number | null | undefined;
  max?: number;
  tone?: ProgressTone;
  size?: 'sm' | 'md';
  showLabel?: boolean;
  label?: string;
}

function resolveTone(percent: number, tone: ProgressTone): Exclude<ProgressTone, 'auto'> {
  if (tone !== 'auto') return tone;
  if (percent >= 85) return 'destructive';
  if (percent >= 70) return 'warning';
  return 'info';
}

const fillClasses: Record<Exclude<ProgressTone, 'auto'>, string> = {
  default: 'bg-foreground',
  positive: 'bg-success',
  warning: 'bg-warning',
  destructive: 'bg-destructive',
  info: 'bg-timeline-accent',
};

export function Progress({
  value,
  max = 100,
  tone = 'auto',
  size = 'md',
  showLabel = false,
  label,
  className,
  ...props
}: ProgressProps) {
  const valid = typeof value === 'number' && Number.isFinite(value) && max > 0;
  const percent = valid ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  const activeTone = resolveTone(percent, tone);

  return (
    <div className={cn('flex items-center gap-2.5', className)} {...props}>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={valid ? Math.round(percent * 10) / 10 : undefined}
        className={cn(
          'relative w-full min-w-0 flex-1 overflow-hidden rounded-full bg-surface-recessed',
          size === 'sm' ? 'h-1.5' : 'h-2',
        )}
      >
        <div
          className={cn(
            'h-full rounded-full transition-[width] duration-300 ease-out motion-reduce:transition-none',
            valid ? fillClasses[activeTone] : 'bg-transparent',
          )}
          style={{ width: `${percent}%` }}
        />
      </div>
      {showLabel && (
        <span className="shrink-0 text-xs font-medium tabular-nums text-muted-foreground">
          {valid ? `${percent.toFixed(1)}%` : '—'}
        </span>
      )}
    </div>
  );
}
