/* Quiet empty-state component following getbb's minimal typographic rhythm. */
import * as React from 'react';
import { cn } from './utils';

export interface EmptyStateProps extends React.HTMLAttributes<HTMLDivElement> {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
  compact?: boolean;
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  compact = false,
  className,
  ...props
}: EmptyStateProps) {
  return (
    <div
      role="status"
      className={cn(
        'flex flex-col items-center justify-center gap-2 text-center',
        compact ? 'min-h-32 px-4 py-6' : 'min-h-44 px-6 py-10',
        className,
      )}
      {...props}
    >
      {icon && (
        <div className="mb-0.5 flex size-9 items-center justify-center rounded-lg border border-border-seam bg-surface-raised-solid text-subtle-foreground">
          {icon}
        </div>
      )}
      <h2 className="text-sm font-medium text-foreground">{title}</h2>
      {description && (
        <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">{description}</p>
      )}
      {action && <div className="mt-2 flex flex-wrap items-center justify-center gap-2">{action}</div>}
    </div>
  );
}
