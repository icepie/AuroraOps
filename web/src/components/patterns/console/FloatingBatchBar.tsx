import type { ReactNode } from 'react';
import { Button, cn } from '../../ui';

export interface FloatingBatchBarProps {
  count: number;
  unitLabel?: string;
  detail?: string;
  onClear: () => void;
  children: ReactNode;
  className?: string;
}

/**
 * Stitch v2 centered frosted-glass floating bottom batch action pill.
 * Keeps all action buttons strictly single-line with hairline dividers.
 */
export function FloatingBatchBar({
  count,
  unitLabel = '台设备',
  detail,
  onClear,
  children,
  className,
}: FloatingBatchBarProps) {
  if (count <= 0) return null;

  return (
    <div
      data-device-bulk-bar=""
      className={cn(
        'sticky bottom-4 z-30 mx-auto flex w-fit max-w-[calc(100vw-24px)] flex-wrap items-center justify-center gap-2 rounded-2xl border border-border-hairline bg-card/95 px-3.5 py-2 shadow-[var(--bb-shadow-overlay)] backdrop-blur-md sm:rounded-full sm:px-4 sm:py-1.5',
        className,
      )}
    >
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium text-foreground tabular-nums">
        <span aria-hidden="true" className="size-1.5 rounded-full bg-timeline-accent" />
        已选 {count} {unitLabel}
        {detail && <span className="font-normal text-muted-foreground">({detail})</span>}
      </span>
      <span aria-hidden="true" className="hidden h-3.5 w-px bg-border-seam sm:inline-block" />
      <div className="flex flex-wrap items-center justify-center gap-1">{children}</div>
      <span aria-hidden="true" className="hidden h-3.5 w-px bg-border-seam sm:inline-block" />
      <Button
        kind="quiet"
        className="h-7 whitespace-nowrap px-2 text-xs text-muted-foreground hover:text-foreground"
        onClick={onClear}
      >
        取消选择
      </Button>
    </div>
  );
}
