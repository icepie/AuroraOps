import type { ReactNode } from 'react';
import { cn } from '../../ui';

export interface SplitWorkspaceProps {
  rail: ReactNode;
  children: ReactNode;
  /** Locks the split workspace height to the remaining viewport under the topbar. */
  fillViewport?: boolean;
  className?: string;
}

/**
 * Token-driven two-pane workspace shell (Left Rail + Main Workspace Pane).
 * Uses `--ao-space-page-x`, `--ao-space-page-y`, `--ao-space-pane-gap`, and `--ao-rail-width`
 * so Chat, Desktop, Terminal, Files, and Telemetry share identical outer margins and pane gaps.
 */
export function SplitWorkspace({
  rail,
  children,
  fillViewport = false,
  className,
}: SplitWorkspaceProps) {
  return (
    <div
      className={cn(
        'ao-split-workspace',
        fillViewport && 'ao-split-workspace--fill',
        className,
      )}
    >
      {rail}
      {children}
    </div>
  );
}

export interface PaneHeaderProps {
  left: ReactNode;
  right?: ReactNode;
  className?: string;
}

/**
 * Token-driven pane header bar (`--ao-space-bar-h` min-height, unified horizontal padding).
 */
export function PaneHeader({ left, right, className }: PaneHeaderProps) {
  return (
    <div className={cn('ao-pane-header bg-sidebar/60', className)}>
      <div className="flex min-w-0 items-center gap-2.5">{left}</div>
      {right && <div className="flex flex-wrap items-center gap-1.5">{right}</div>}
    </div>
  );
}
