import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Icon, cn } from '../ui';

export interface DrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  headerExtra?: React.ReactNode;
  footer?: React.ReactNode;
  widthClassName?: string;
  children: React.ReactNode;
}

export function Drawer({
  open,
  onOpenChange,
  title,
  subtitle,
  headerExtra,
  footer,
  widthClassName = 'max-w-[700px]',
  children,
}: DrawerProps) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          data-slot="sheet-overlay"
          className="fixed inset-0 z-50 bg-[var(--a-backdrop)] backdrop-blur-[1px] transition-opacity"
        />
        <DialogPrimitive.Content
          data-slot="sheet-content"
          data-side="right"
          className={cn(
            'fixed inset-y-0 right-0 z-50 flex w-full flex-col border-l border-border bg-card text-card-foreground shadow-[var(--a-shadow-float)] outline-none',
            widthClassName,
          )}
        >
          <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border-seam bg-surface-raised/60 px-5 py-4">
            <div className="min-w-0 flex-1">
              <DialogPrimitive.Title className="truncate text-base font-semibold tracking-tight text-foreground">
                {title}
              </DialogPrimitive.Title>
              {subtitle ? (
                <DialogPrimitive.Description className="mt-0.5 text-xs text-muted-foreground">
                  {subtitle}
                </DialogPrimitive.Description>
              ) : (
                <DialogPrimitive.Description className="sr-only">{title}</DialogPrimitive.Description>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {headerExtra}
              <DialogPrimitive.Close
                aria-label="关闭抽屉"
                className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                <Icon name="close" size={16} />
              </DialogPrimitive.Close>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>

          {footer && (
            <div className="flex shrink-0 items-center justify-end gap-2 border-t border-border-seam bg-surface-raised/40 px-5 py-3">
              {footer}
            </div>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
