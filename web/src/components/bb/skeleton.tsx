/* Quiet loading placeholders aligned with getbb neutral recessed surfaces. */
import * as React from 'react';
import { cn } from './utils';

export function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      aria-hidden="true"
      className={cn('animate-pulse rounded bg-surface-recessed motion-reduce:animate-none', className)}
      {...props}
    />
  );
}

export function SkeletonTableRows({ rows = 5, label = '正在加载数据' }: { rows?: number; label?: string }) {
  return (
    <div className="divide-y divide-border-seam px-4" role="status">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} aria-hidden="true" className="grid h-11 grid-cols-[2fr_1fr_1fr] items-center gap-4">
          <Skeleton className="h-2.5 w-3/4" />
          <Skeleton className="h-2.5 w-2/3" />
          <Skeleton className="h-2.5 w-1/2" />
        </div>
      ))}
    </div>
  );
}

export function SkeletonMetricCard() {
  return (
    <div aria-hidden="true" className="rounded-lg border border-border bg-card p-4">
      <div className="flex items-center justify-between">
        <Skeleton className="h-3.5 w-16" />
        <Skeleton className="size-4 rounded" />
      </div>
      <Skeleton className="mt-3 h-7 w-28" />
      <Skeleton className="mt-4 h-2 w-full rounded-full" />
      <div className="mt-4 flex items-center justify-between border-t border-border-seam pt-2.5">
        <Skeleton className="h-3 w-14" />
        <Skeleton className="h-3 w-16" />
      </div>
    </div>
  );
}
