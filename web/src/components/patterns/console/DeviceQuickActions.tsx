import { Link } from 'react-router-dom';
import { Icon, Tooltip, type IconName, cn } from '../../ui';

const QUICK_LINKS: { path: string; label: string; icon: IconName }[] = [
  { path: '/ops/desktop', label: '远程桌面', icon: 'monitor' },
  { path: '/ops/terminal', label: '远程终端', icon: 'terminal' },
  { path: '/ops/files', label: '文件管理', icon: 'folder' },
  { path: '/ops/telemetry', label: '性能监控', icon: 'activity' },
];

export interface DeviceQuickActionsProps {
  deviceId: string | number;
  showDetail?: boolean;
  className?: string;
}

/**
 * Reusable compact icon-only quick-launch strip for any device row or card
 * (Desktop / Terminal / Files / Telemetry / optional Detail).
 */
export function DeviceQuickActions({
  deviceId,
  showDetail = false,
  className,
}: DeviceQuickActionsProps) {
  return (
    <div className={cn('flex items-center justify-end gap-0.5', className)}>
      {QUICK_LINKS.map((item) => (
        <Tooltip key={item.path} label={item.label}>
          <Link
            to={`${item.path}?deviceId=${deviceId}`}
            aria-label={item.label}
            className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
          >
            <Icon name={item.icon} size={14} />
          </Link>
        </Tooltip>
      ))}
      {showDetail && (
        <Tooltip label="设备详情">
          <Link
            to={`/devices/${deviceId}`}
            aria-label="设备详情"
            className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
          >
            <Icon name="next" size={14} />
          </Link>
        </Tooltip>
      )}
    </div>
  );
}
