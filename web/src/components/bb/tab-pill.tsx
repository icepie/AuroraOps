/* Adapted from get-bb/bb apps/app/src/components/ui/tab-pill.tsx (MIT); see LICENSE.MIT. */
import type { ReactNode } from 'react';
import { cn } from './utils';

export interface TabPillProps {
  label: string;
  ariaLabel?: string;
  title?: string;
  leadingVisual?: ReactNode;
  isActive: boolean;
  onSelect: () => void;
  className?: string;
}

export function TabPill({
  label,
  ariaLabel,
  title,
  leadingVisual,
  isActive,
  onSelect,
  className,
}: TabPillProps) {
  return (
    <div
      data-tab-pill=""
      className={cn(
        'group/tab-pill relative inline-flex h-7 shrink-0 items-center rounded-md text-xs transition-colors max-md:pointer-coarse:h-9',
        isActive
          ? 'bg-card font-medium text-foreground shadow-[var(--a-shadow-btn)] ring-1 ring-inset ring-border'
          : 'text-muted-foreground hover:bg-state-hover hover:text-foreground',
        className,
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        title={title ?? label}
        aria-label={ariaLabel ?? label}
        aria-pressed={isActive}
        className="flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        {leadingVisual && (
          <span className="inline-flex size-3.5 shrink-0 items-center justify-center">
            {leadingVisual}
          </span>
        )}
        <span className="max-w-[160px] truncate">{label}</span>
      </button>
    </div>
  );
}
