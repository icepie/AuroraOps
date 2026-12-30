/* Adapted from get-bb/bb & rdev/web/ui/components/textarea.tsx (MIT). */
import * as React from 'react';
import { cn } from './utils';

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.ComponentProps<'textarea'>>(
  ({ className, ...props }, ref) => (
    <textarea
      ref={ref}
      className={cn(
        'flex min-h-[60px] w-full rounded-lg border border-[var(--a-input-border,var(--border))] bg-[var(--a-input-bg,transparent)] px-3 py-2 text-sm text-foreground transition-colors duration-150 hover:border-[var(--a-input-border-hover,var(--input))] hover:duration-0 placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:bg-surface-recessed disabled:opacity-50 aria-invalid:border-destructive',
        className,
      )}
      {...props}
    />
  ),
);
Textarea.displayName = 'Textarea';
