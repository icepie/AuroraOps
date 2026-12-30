import type { ReactNode } from 'react';
import { cn } from '../../ui';

export interface DeliverySplitWorkspaceProps {
  /**
   * Layout proportions on wide screens:
   * - `main-inspector`: wide primary stage left + docked right inspector/rollout panel (`xl:` 2-col)
   * - `master-detail`: scrollable task/item rail left + wide detail pane right (`lg:` 2-col)
   */
  ratio?: 'main-inspector' | 'master-detail';
  primary: ReactNode;
  secondary: ReactNode;
  /** On narrow screens, optionally hide one pane when a mobile tab switcher controls visibility. */
  hidePrimaryBelowBreakpoint?: boolean;
  hideSecondaryBelowBreakpoint?: boolean;
  className?: string;
}

export function DeliverySplitWorkspace({
  ratio = 'main-inspector',
  primary,
  secondary,
  hidePrimaryBelowBreakpoint = false,
  hideSecondaryBelowBreakpoint = false,
  className,
}: DeliverySplitWorkspaceProps) {
  const isMasterDetail = ratio === 'master-detail';
  return (
    <div
      className={cn(
        'grid min-w-0 items-start gap-4',
        isMasterDetail
          ? 'lg:grid-cols-[340px_minmax(0,1fr)] xl:grid-cols-[380px_minmax(0,1fr)]'
          : 'xl:grid-cols-[minmax(0,1fr)_410px] 2xl:grid-cols-[minmax(0,1fr)_440px]',
        className,
      )}
    >
      <div
        className={cn(
          'min-w-0',
          hidePrimaryBelowBreakpoint && (isMasterDetail ? 'hidden lg:block' : 'hidden xl:block'),
        )}
      >
        {primary}
      </div>
      <div
        className={cn(
          'min-w-0',
          hideSecondaryBelowBreakpoint && (isMasterDetail ? 'hidden lg:block' : 'hidden xl:block'),
        )}
      >
        {secondary}
      </div>
    </div>
  );
}

export interface DeliveryStickyPaneProps {
  header?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  stickyAt?: 'lg' | 'xl' | 'none';
  className?: string;
  bodyClassName?: string;
}

/**
 * Sticky split-pane card shell with fixed header, scrollable body, and docked footer action bar.
 */
export function DeliveryStickyPane({
  header,
  footer,
  children,
  stickyAt = 'xl',
  className,
  bodyClassName,
}: DeliveryStickyPaneProps) {
  return (
    <section
      className={cn(
        'flex min-w-0 flex-col overflow-hidden rounded-xl border border-border-seam bg-card',
        stickyAt === 'xl' && 'xl:sticky xl:top-4 xl:max-h-[calc(100vh-140px)]',
        stickyAt === 'lg' && 'lg:sticky lg:top-4 lg:max-h-[calc(100vh-140px)]',
        className,
      )}
    >
      {header && (
        <div className="shrink-0 border-b border-border-seam bg-card px-4 py-3">
          {header}
        </div>
      )}
      <div className={cn('min-h-0 flex-1 overflow-y-auto px-4 py-3.5', bodyClassName)}>
        {children}
      </div>
      {footer && (
        <div className="shrink-0 border-t border-border-seam bg-surface-recessed/70 px-4 py-3">
          {footer}
        </div>
      )}
    </section>
  );
}
