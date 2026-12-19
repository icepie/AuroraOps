/* Structured key-value description grid (HotGo info-card clarity + getbb hairline surface). */
import * as React from 'react';
import { cn } from './utils';

export interface DescriptionGridProps extends React.HTMLAttributes<HTMLDListElement> {
  columns?: 2 | 3 | 4;
  divided?: boolean;
}

const columnClasses: Record<2 | 3 | 4, string> = {
  2: 'grid-cols-1 sm:grid-cols-2',
  3: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3',
  4: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4',
};

export function DescriptionGrid({
  columns = 4,
  divided = true,
  className,
  ...props
}: DescriptionGridProps) {
  return (
    <dl
      className={cn(
        'grid min-w-0',
        columnClasses[columns],
        divided ? 'gap-px bg-border-seam' : 'gap-4',
        className,
      )}
      {...props}
    />
  );
}

export interface DescriptionItemProps extends React.HTMLAttributes<HTMLDivElement> {
  label: React.ReactNode;
  value: React.ReactNode;
  mono?: boolean;
  span?: 1 | 2;
}

export function DescriptionItem({
  label,
  value,
  mono = false,
  span = 1,
  className,
  ...props
}: DescriptionItemProps) {
  return (
    <div
      className={cn(
        'flex min-w-0 flex-col gap-1 bg-card px-4 py-3',
        span === 2 && 'sm:col-span-2',
        className,
      )}
      {...props}
    >
      <dt className="text-[11px] font-medium text-subtle-foreground">{label}</dt>
      <dd
        className={cn(
          'min-w-0 break-words text-sm font-medium text-foreground tabular-nums',
          mono && 'font-mono text-xs font-normal',
        )}
      >
        {value}
      </dd>
    </div>
  );
}
