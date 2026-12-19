/* Semantic inline alert banner (inspired by getbb's sidebar & settings warning banners). */
import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from './utils';

const alertVariants = cva(
  'flex flex-wrap items-start gap-3 rounded-lg border px-3.5 py-2.5 text-xs leading-5',
  {
    variants: {
      tone: {
        info: 'border-border bg-surface-raised-solid text-foreground',
        success: 'border-surface-success-border bg-surface-success text-success-foreground',
        warning: 'border-surface-warning-border bg-surface-warning text-warning-text',
        destructive: 'border-surface-destructive-border bg-surface-destructive text-destructive-text',
      },
    },
    defaultVariants: {
      tone: 'info',
    },
  },
);

export interface AlertBannerProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof alertVariants> {
  icon?: React.ReactNode;
  title?: string;
  action?: React.ReactNode;
}

export function AlertBanner({
  tone = 'info',
  icon,
  title,
  action,
  children,
  className,
  role,
  ...props
}: AlertBannerProps) {
  const effectiveRole = role ?? (tone === 'destructive' ? 'alert' : 'status');
  return (
    <div role={effectiveRole} className={cn(alertVariants({ tone }), className)} {...props}>
      {icon && <span className="mt-0.5 shrink-0">{icon}</span>}
      <div className="min-w-0 flex-1 space-y-0.5">
        {title && <strong className="block font-semibold">{title}</strong>}
        {children && <div className="opacity-95">{children}</div>}
      </div>
      {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
    </div>
  );
}
