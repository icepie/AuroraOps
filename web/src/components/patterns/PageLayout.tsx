/* Reusable admin page layout primitives: unified header, toolbar, content rhythm across all modules. */
import * as React from 'react';
import { cn } from '../bb/utils';

export function PageShell({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('min-w-0 flex flex-col', className)} {...props} />;
}

export interface PageHeaderProps extends Omit<React.HTMLAttributes<HTMLElement>, 'title'> {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  count?: React.ReactNode;
  badge?: React.ReactNode;
  leading?: React.ReactNode;
  actions?: React.ReactNode;
}

export function PageHeader({
  title,
  subtitle,
  count,
  badge,
  leading,
  actions,
  className,
  ...props
}: PageHeaderProps) {
  return (
    <header
      className={cn(
        'console-header flex flex-wrap items-center justify-between gap-3 border-b border-border-seam bg-background px-4 py-3 sm:px-6',
        className,
      )}
      {...props}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {leading && <div className="shrink-0">{leading}</div>}
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="truncate text-base font-semibold tracking-tight text-foreground">
              {title}
            </h1>
            {count !== undefined && (
              <span
                className="rounded-md bg-[var(--a-surface-subtle,var(--surface-recessed))] px-1.5 py-0.5 font-mono text-[11.5px] font-medium text-muted-foreground tabular-nums"
                aria-live="polite"
              >
                {count}
              </span>
            )}
            {badge}
          </div>
          {subtitle && (
            <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{subtitle}</p>
          )}
        </div>
      </div>
      {actions && (
        <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>
      )}
    </header>
  );
}

export function PageToolbar({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-2 border-b border-border-seam bg-background px-4 py-2.5 sm:px-6',
        className,
      )}
      {...props}
    />
  );
}

export interface PageContentProps extends React.HTMLAttributes<HTMLDivElement> {
  size?: 'full' | 'wide' | 'narrow';
  padded?: boolean;
}

const widthMap: Record<'full' | 'wide' | 'narrow', string> = {
  full: 'w-full',
  wide: 'w-full',
  narrow: 'mx-auto w-full max-w-5xl',
};

export function PageContent({
  size = 'full',
  padded = true,
  className,
  ...props
}: PageContentProps) {
  return (
    <div
      className={cn(
        'min-w-0 space-y-4',
        widthMap[size],
        padded && 'p-4 sm:p-6',
        className,
      )}
      {...props}
    />
  );
}

export interface PageSectionProps extends React.HTMLAttributes<HTMLElement> {
  title?: string;
  description?: string;
  actions?: React.ReactNode;
}

export function PageSection({
  title,
  description,
  actions,
  children,
  className,
  ...props
}: PageSectionProps) {
  return (
    <section className={cn('min-w-0 space-y-3', className)} {...props}>
      {(title || actions) && (
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div className="min-w-0">
            {title && (
              <h2 className="text-sm font-semibold tracking-tight text-foreground">
                {title}
              </h2>
            )}
            {description && (
              <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
            )}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}
