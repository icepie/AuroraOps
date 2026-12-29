import { cn } from '../../ui';

export interface DayDividerProps {
  label: string;
  className?: string;
}

/** Centered timeline date separator used in Chat and Agent conversation feeds. */
export function DayDivider({ label, className }: DayDividerProps) {
  return (
    <div className={cn('my-4 flex items-center gap-3', className)}>
      <span className="h-px flex-1 bg-border-seam" />
      <span className="rounded-full border border-border-seam bg-surface-recessed px-2.5 py-0.5 text-[11px] font-medium text-subtle-foreground">
        {label}
      </span>
      <span className="h-px flex-1 bg-border-seam" />
    </div>
  );
}
