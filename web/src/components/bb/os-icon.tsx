/* Vector OS icons adapted from icepie/rdev (web/ui/components/os-icon.tsx). */
import { cn } from './utils';
import { OS_ICONS, resolveOsIconKey } from './os-icon-paths';

export { resolveOsIconKey, deviceOsProps } from './os-icon-paths';
export type { OsHintLike } from './os-icon-paths';

export function OsIcon({
  os,
  osName,
  osId,
  className,
}: {
  os?: string;
  osName?: string;
  osId?: string;
  className?: string;
}) {
  const key = resolveOsIconKey(os, osName, osId);
  if (!key) {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className={cn('size-3.5 shrink-0 text-muted-foreground', className)}
      >
        <rect x="3" y="4" width="18" height="12" rx="2" />
        <path d="M8 20h8M12 16v4" />
      </svg>
    );
  }
  const icon = OS_ICONS[key];
  return (
    <svg
      viewBox={icon.viewBox}
      fill="currentColor"
      aria-hidden="true"
      style={{ color: icon.tint }}
      className={cn('size-3.5 shrink-0 align-middle', className)}
    >
      <path d={icon.d} />
    </svg>
  );
}
