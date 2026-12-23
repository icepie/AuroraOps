/* HotGo-inspired KPI MetricCard styled with getbb's flush border-driven visual hierarchy. */
import * as React from 'react';
import { cn } from './utils';

export interface MetricCardProps extends React.HTMLAttributes<HTMLElement> {
  title: string;
  icon?: React.ReactNode;
  value: React.ReactNode;
  subtitle?: React.ReactNode;
  footerLabel?: React.ReactNode;
  footerValue?: React.ReactNode;
  children?: React.ReactNode;
}

export function MetricCard({
  title,
  icon,
  value,
  subtitle,
  footerLabel,
  footerValue,
  children,
  className,
  ...props
}: MetricCardProps) {
  return (
    <section
      className={cn(
        'console-card flex min-w-0 flex-col justify-between overflow-hidden rounded-lg border border-border bg-card text-card-foreground',
        className,
      )}
      {...props}
    >
      <div className="flex items-center justify-between gap-2 px-4 pt-4">
        <h3 className="truncate text-xs font-medium text-muted-foreground">{title}</h3>
        {icon && (
          <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-surface-recessed text-muted-foreground">
            {icon}
          </span>
        )}
      </div>

      <div className="flex flex-1 flex-col justify-between gap-3 px-4 pb-4 pt-1.5">
        <div className="min-w-0">
          <div className="truncate text-[26px] font-semibold leading-8 tracking-tight text-foreground tabular-nums">
            {value}
          </div>
          {subtitle && (
            <div className="mt-1 truncate text-xs text-muted-foreground tabular-nums">
              {subtitle}
            </div>
          )}
        </div>
        {children && <div className="min-w-0">{children}</div>}
      </div>

      {(footerLabel !== undefined || footerValue !== undefined) && (
        <div className="flex items-center justify-between gap-2 border-t border-border-seam bg-surface-raised-solid px-4 py-2 text-xs">
          <span className="truncate text-subtle-foreground">{footerLabel}</span>
          <span className="shrink-0 font-medium text-foreground tabular-nums">{footerValue}</span>
        </div>
      )}
    </section>
  );
}
