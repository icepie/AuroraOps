import { Link } from 'react-router-dom';
import { Icon, type IconName, cn } from '../../ui';

export interface WorkspaceContextLink {
  key: string;
  path: string;
  label: string;
  icon: IconName;
}

export interface WorkspaceContextSwitcherProps {
  items: WorkspaceContextLink[];
  activeKey: string;
  deviceId: string | number;
  detailPath?: string;
  className?: string;
}

/**
 * Compact segmented pill switcher for jumping between device workspace views
 * (Desktop / Terminal / Files / Telemetry / Detail) while keeping device context.
 */
export function WorkspaceContextSwitcher({
  items,
  activeKey,
  deviceId,
  detailPath,
  className,
}: WorkspaceContextSwitcherProps) {
  return (
    <div
      className={cn(
        'inline-flex items-center gap-0.5 rounded-lg border border-border-seam bg-surface-recessed/70 p-0.5',
        className,
      )}
    >
      {items.map((item) => {
        const active = item.key === activeKey;
        return (
          <Link
            key={item.key}
            to={`${item.path}?deviceId=${deviceId}`}
            className={cn(
              'inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-xs no-underline transition-colors',
              active
                ? 'bg-card font-medium text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <Icon name={item.icon} size={12} />
            <span>{item.label}</span>
          </Link>
        );
      })}
      {detailPath && (
        <Link
          to={detailPath}
          className="inline-flex h-6 items-center whitespace-nowrap rounded-md px-2 text-xs text-muted-foreground no-underline transition-colors hover:text-foreground"
        >
          详情
        </Link>
      )}
    </div>
  );
}
