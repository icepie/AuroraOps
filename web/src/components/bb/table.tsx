/* Unified data table primitives with getbb hairline seams, quiet header tint, and horizontal scroll container. */
import * as React from 'react';
import { cn } from './utils';

export interface DataTableWrapProps extends React.HTMLAttributes<HTMLDivElement> {
  label?: string;
  bordered?: boolean;
}

export function DataTableWrap({
  label = '数据表格（可横向滚动）',
  bordered = false,
  className,
  children,
  ...props
}: DataTableWrapProps) {
  return (
    <div
      tabIndex={0}
      role="region"
      aria-label={label}
      className={cn(
        'min-w-0 overflow-x-auto focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring',
        bordered && 'rounded-lg border border-border bg-card',
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

export interface TableProps extends React.TableHTMLAttributes<HTMLTableElement> {
  compact?: boolean;
}

export const Table = React.forwardRef<HTMLTableElement, TableProps>(
  ({ compact = false, className, ...props }, ref) => (
    <table
      ref={ref}
      data-compact={compact ? 'true' : undefined}
      className={cn(
        'w-full min-w-[600px] border-collapse text-left text-xs text-foreground',
        compact && '[&_tbody_td]:py-1.5 [&_tbody_th]:py-1.5',
        className,
      )}
      {...props}
    />
  ),
);
Table.displayName = 'Table';

export const TableHeader = React.forwardRef<HTMLTableSectionElement, React.HTMLAttributes<HTMLTableSectionElement>>(
  ({ className, ...props }, ref) => (
    <thead
      ref={ref}
      className={cn('bg-surface-raised-solid text-muted-foreground', className)}
      {...props}
    />
  ),
);
TableHeader.displayName = 'TableHeader';

export const TableBody = React.forwardRef<HTMLTableSectionElement, React.HTMLAttributes<HTMLTableSectionElement>>(
  ({ className, ...props }, ref) => (
    <tbody
      ref={ref}
      className={cn('[&_tr:last-child_td]:border-b-0 [&_tr:last-child_th]:border-b-0', className)}
      {...props}
    />
  ),
);
TableBody.displayName = 'TableBody';

export const TableRow = React.forwardRef<HTMLTableRowElement, React.HTMLAttributes<HTMLTableRowElement>>(
  ({ className, ...props }, ref) => (
    <tr
      ref={ref}
      className={cn(
        'transition-colors duration-100 hover:bg-surface-raised',
        className,
      )}
      {...props}
    />
  ),
);
TableRow.displayName = 'TableRow';

export const TableHead = React.forwardRef<HTMLTableCellElement, React.ThHTMLAttributes<HTMLTableCellElement>>(
  ({ className, scope = 'col', ...props }, ref) => (
    <th
      ref={ref}
      scope={scope}
      className={cn(
        'h-9 whitespace-nowrap border-b border-border-seam px-3 text-[11px] font-medium text-subtle-foreground first:pl-4 last:pr-4',
        className,
      )}
      {...props}
    />
  ),
);
TableHead.displayName = 'TableHead';

export const TableCell = React.forwardRef<HTMLTableCellElement, React.TdHTMLAttributes<HTMLTableCellElement>>(
  ({ className, ...props }, ref) => (
    <td
      ref={ref}
      className={cn(
        'border-b border-border-seam px-3 py-2.5 align-middle text-muted-foreground first:pl-4 last:pr-4',
        className,
      )}
      {...props}
    />
  ),
);
TableCell.displayName = 'TableCell';
