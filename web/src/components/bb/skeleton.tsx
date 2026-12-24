/* Directional shimmer skeleton loading system (aligned with NiceClaw panel-loading-skeleton). */
import * as React from 'react';
import { cn } from './utils';

export type PanelLoadingSkeletonVariant =
  | 'page'
  | 'desktop'
  | 'terminal'
  | 'files'
  | 'chat'
  | 'telemetry'
  | 'table'
  | 'cards';

export interface SkeletonProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Optional stagger delay in milliseconds for wave shimmer motion. */
  delayMs?: number;
}

export function Skeleton({ className, delayMs, style, ...props }: SkeletonProps) {
  const mergedStyle =
    delayMs !== undefined
      ? ({ ...style, '--skeleton-delay': `${delayMs}ms` } as React.CSSProperties)
      : style;
  return (
    <div
      aria-hidden="true"
      className={cn('ao-skeleton', className)}
      style={mergedStyle}
      {...props}
    />
  );
}

function SkeletonRowList({ count = 5 }: { count?: number }) {
  return (
    <div className="grid gap-3">
      {Array.from({ length: count }, (_, idx) => {
        const delay = idx * 70;
        return (
          <div key={idx} className="flex items-center gap-3">
            <Skeleton delayMs={delay} className="size-4.5 shrink-0 rounded-[5px]" />
            <div className="grid flex-1 gap-1.5">
              <Skeleton
                delayMs={delay + 35}
                className={cn('h-2.5 rounded', idx % 2 === 0 ? 'w-[84%]' : 'w-[62%]')}
              />
              <Skeleton delayMs={delay + 70} className="h-[7px] w-[28%] rounded" />
            </div>
            <Skeleton delayMs={delay + 105} className="hidden h-2.5 w-16 rounded sm:block" />
          </div>
        );
      })}
    </div>
  );
}

export function SkeletonTableRows({
  rows = 5,
  label = '正在加载数据',
}: {
  rows?: number;
  label?: string;
}) {
  return (
    <div className="divide-y divide-border-seam px-4 py-1" role="status">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => {
        const delay = i * 75;
        return (
          <div
            key={i}
            aria-hidden="true"
            className="grid h-12 grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)] items-center gap-4"
          >
            <div className="flex items-center gap-2.5">
              <Skeleton delayMs={delay} className="size-4 shrink-0 rounded" />
              <div className="grid flex-1 gap-1.5">
                <Skeleton
                  delayMs={delay + 35}
                  className={cn('h-2.5 rounded', i % 2 === 0 ? 'w-3/4' : 'w-3/5')}
                />
                <Skeleton delayMs={delay + 70} className="h-[7px] w-1/3 rounded" />
              </div>
            </div>
            <Skeleton delayMs={delay + 105} className="h-2.5 w-2/3 rounded" />
            <Skeleton delayMs={delay + 140} className="h-2.5 w-1/2 rounded" />
          </div>
        );
      })}
    </div>
  );
}

export function SkeletonMetricCard({ delayMs = 0 }: { delayMs?: number }) {
  return (
    <div aria-hidden="true" className="rounded-xl border border-border-seam bg-card p-4">
      <div className="flex items-center justify-between">
        <Skeleton delayMs={delayMs} className="h-3 w-16 rounded" />
        <Skeleton delayMs={delayMs + 40} className="size-7 rounded-lg" />
      </div>
      <Skeleton delayMs={delayMs + 80} className="mt-3 h-7 w-24 rounded" />
      <Skeleton delayMs={delayMs + 120} className="mt-4 h-1.5 w-full rounded-full" />
      <div className="mt-3.5 flex items-center justify-between border-t border-border-seam pt-2.5">
        <Skeleton delayMs={delayMs + 160} className="h-2.5 w-14 rounded" />
        <Skeleton delayMs={delayMs + 200} className="h-2.5 w-16 rounded" />
      </div>
    </div>
  );
}

export function PanelLoadingSkeleton({
  variant = 'page',
  compact = false,
  overlay = false,
  label = '正在加载…',
  className,
}: {
  variant?: PanelLoadingSkeletonVariant;
  compact?: boolean;
  overlay?: boolean;
  label?: string;
  className?: string;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        'box-border w-full',
        compact ? 'p-2.5' : 'p-4',
        overlay &&
          'pointer-events-none absolute inset-0 z-10 bg-background/92 backdrop-blur-[1px]',
        className,
      )}
    >
      <span className="sr-only">{label}</span>

      {variant === 'desktop' && (
        <div aria-hidden="true" className="flex h-full flex-col gap-3">
          <div className="flex items-center gap-2 border-b border-border-seam pb-3">
            <Skeleton className="h-6 w-20 rounded-full" />
            <Skeleton className="h-6 w-28 rounded-full" />
            <Skeleton className="ml-auto h-7 w-7 rounded-md" />
            <Skeleton className="h-7 w-7 rounded-md" />
            <Skeleton className="h-7 w-16 rounded-md" />
          </div>
          <Skeleton
            className={cn('w-full flex-1 rounded-lg', compact ? 'min-h-[160px]' : 'min-h-[340px]')}
          />
        </div>
      )}

      {variant === 'terminal' && (
        <div aria-hidden="true" className="flex h-full flex-col gap-3">
          <div className="flex items-center gap-2 border-b border-border-seam pb-3">
            <Skeleton className="h-6 w-16 rounded-full" />
            <Skeleton className="h-6 w-20 rounded-full" />
            <Skeleton className="ml-auto h-6 w-14 rounded-md" />
          </div>
          <div
            className={cn(
              'grid content-start gap-3 rounded-lg border border-border-seam bg-surface-recessed p-3.5',
              compact ? 'min-h-[160px]' : 'min-h-[320px]',
            )}
          >
            <Skeleton delayMs={0} className="h-2.5 w-[44%] rounded-sm" />
            <Skeleton delayMs={70} className="h-2.5 w-[82%] rounded-sm" />
            <Skeleton delayMs={140} className="h-2.5 w-[36%] rounded-sm" />
            <Skeleton delayMs={210} className="h-2.5 w-[74%] rounded-sm" />
            <Skeleton delayMs={280} className="h-2.5 w-[56%] rounded-sm" />
          </div>
        </div>
      )}

      {variant === 'files' && (
        <div aria-hidden="true" className="space-y-3.5">
          <div className="flex items-center gap-2 border-b border-border-seam pb-3">
            <Skeleton className="h-7 flex-1 rounded-md" />
            <Skeleton className="size-7 shrink-0 rounded-md" />
            <Skeleton className="size-7 shrink-0 rounded-md" />
          </div>
          <SkeletonRowList count={compact ? 4 : 6} />
        </div>
      )}

      {variant === 'chat' && (
        <div aria-hidden="true" className="grid gap-3">
          <div className="w-[80%] rounded-xl border border-border-seam bg-surface-recessed p-3">
            <div className="grid gap-2">
              <Skeleton className="h-2.5 w-[88%] rounded" />
              <Skeleton className="h-2.5 w-[60%] rounded" />
            </div>
          </div>
          <div className="ml-auto w-[56%] rounded-xl border border-border-seam bg-surface-recessed p-3">
            <Skeleton className="h-2.5 w-[78%] rounded" />
          </div>
          <div className="w-[74%] rounded-xl border border-border-seam bg-surface-recessed p-3">
            <div className="grid gap-2">
              <Skeleton className="h-2.5 w-[84%] rounded" />
              <Skeleton className="h-2.5 w-[42%] rounded" />
            </div>
          </div>
        </div>
      )}

      {variant === 'telemetry' && (
        <div aria-hidden="true" className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <SkeletonMetricCard delayMs={0} />
            <SkeletonMetricCard delayMs={70} />
            <SkeletonMetricCard delayMs={140} />
            <SkeletonMetricCard delayMs={210} />
          </div>
          <Skeleton delayMs={260} className={cn('w-full rounded-xl', compact ? 'h-36' : 'h-56')} />
        </div>
      )}

      {variant === 'cards' && (
        <div aria-hidden="true" className="grid gap-3">
          {Array.from({ length: 3 }, (_, idx) => (
            <div
              key={idx}
              className="flex items-center gap-3 rounded-xl border border-border-seam bg-card p-3.5"
            >
              <Skeleton className="size-8 shrink-0 rounded-lg" />
              <div className="grid flex-1 gap-1.5">
                <Skeleton className={cn('h-3 rounded', idx % 2 === 0 ? 'w-[58%]' : 'w-[44%]')} />
                <Skeleton className="h-2 w-[32%] rounded" />
              </div>
              <Skeleton className="h-6 w-14 rounded-md" />
            </div>
          ))}
        </div>
      )}

      {variant === 'table' && (
        <div aria-hidden="true" className="space-y-3">
          <div className="flex items-center gap-2 border-b border-border-seam pb-3">
            <Skeleton className="h-7 w-48 rounded-md" />
            <Skeleton className="h-7 w-24 rounded-md" />
            <Skeleton className="ml-auto h-7 w-20 rounded-md" />
          </div>
          <SkeletonRowList count={5} />
        </div>
      )}

      {variant === 'page' && (
        <div aria-hidden="true" className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="grid gap-2">
              <Skeleton className="h-5 w-36 rounded-md" />
              <Skeleton className="h-3 w-64 rounded" />
            </div>
            <div className="flex items-center gap-2">
              <Skeleton className="h-8 w-20 rounded-md" />
              <Skeleton className="h-8 w-24 rounded-md" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <SkeletonMetricCard delayMs={0} />
            <SkeletonMetricCard delayMs={70} />
            <SkeletonMetricCard delayMs={140} />
            <SkeletonMetricCard delayMs={210} />
          </div>
          <div className="rounded-xl border border-border-seam bg-card p-4">
            <SkeletonRowList count={5} />
          </div>
        </div>
      )}
    </div>
  );
}
