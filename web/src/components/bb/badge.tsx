/* Reusable status badge / pill primitive aligned with getbb's restrained status semantics. */
import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from './utils';

const badgeVariants = cva(
  'inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium leading-4 tabular-nums',
  {
    variants: {
      tone: {
        neutral: 'text-muted-foreground',
        positive: 'text-success-foreground',
        warning: 'text-warning-text',
        destructive: 'text-destructive-text',
        info: 'text-timeline-accent',
      },
      variant: {
        plain: '',
        pill: 'rounded-full border px-2 py-0.5 text-[11px]',
        subtle: 'rounded-md px-1.5 py-0.5 text-[11px]',
      },
    },
    compoundVariants: [
      { variant: 'pill', tone: 'neutral', className: 'border-border bg-surface-raised-solid text-muted-foreground' },
      { variant: 'pill', tone: 'positive', className: 'border-surface-success-border bg-surface-success text-success-foreground' },
      { variant: 'pill', tone: 'warning', className: 'border-surface-warning-border bg-surface-warning text-warning-text' },
      { variant: 'pill', tone: 'destructive', className: 'border-surface-destructive-border bg-surface-destructive text-destructive-text' },
      { variant: 'pill', tone: 'info', className: 'border-border bg-surface-raised-solid text-timeline-accent' },
      { variant: 'subtle', tone: 'neutral', className: 'bg-surface-recessed text-muted-foreground' },
      { variant: 'subtle', tone: 'positive', className: 'bg-surface-success text-success-foreground' },
      { variant: 'subtle', tone: 'warning', className: 'bg-surface-warning text-warning-text' },
      { variant: 'subtle', tone: 'destructive', className: 'bg-surface-destructive text-destructive-text' },
      { variant: 'subtle', tone: 'info', className: 'bg-surface-recessed text-timeline-accent' },
    ],
    defaultVariants: {
      tone: 'neutral',
      variant: 'plain',
    },
  },
);

export type BadgeTone = NonNullable<VariantProps<typeof badgeVariants>['tone']>;

export interface BBBadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {
  dot?: boolean;
  pulse?: boolean;
}

export function BBBadge({
  className,
  tone = 'neutral',
  variant = 'plain',
  dot = false,
  pulse = false,
  children,
  ...props
}: BBBadgeProps) {
  return (
    <span
      data-slot="badge"
      className={cn(
        'badge',
        tone && `badge--${tone}`,
        badgeVariants({ tone, variant }),
        className,
      )}
      {...props}
    >
      {dot && (
        <span className="relative flex size-1.5 shrink-0" aria-hidden="true">
          {pulse && (
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-current opacity-60 motion-reduce:hidden" />
          )}
          <span
            className={cn(
              'badge-dot relative inline-flex size-1.5 rounded-full bg-current',
              tone === 'neutral' && 'opacity-65',
            )}
          />
        </span>
      )}
      {children}
    </span>
  );
}
