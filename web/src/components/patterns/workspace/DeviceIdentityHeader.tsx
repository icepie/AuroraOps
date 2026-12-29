import type { ReactNode } from 'react';
import { OsIcon } from '../../bb/os-icon';
import { Badge, Button, Icon, cn } from '../../ui';

export interface DeviceIdentityHeaderProps {
  name: string;
  osName?: string;
  online?: boolean;
  onlineLabel?: string;
  offlineLabel?: string;
  subtitle?: string;
  onBack?: () => void;
  backLabel?: string;
  extra?: ReactNode;
  className?: string;
}

/**
 * Shared device identity summary (OS icon + name + online badge + monospace IP/hostname)
 * used in Chat, Agent, Device Hub, and Asset detail headers.
 */
export function DeviceIdentityHeader({
  name,
  osName,
  online = false,
  onlineLabel = '在线',
  offlineLabel = '离线',
  subtitle,
  onBack,
  backLabel = '返回列表',
  extra,
  className,
}: DeviceIdentityHeaderProps) {
  return (
    <div className={cn('flex min-w-0 items-center gap-2.5', className)}>
      {onBack && (
        <Button
          kind="quiet"
          size="icon"
          className="md:hidden"
          aria-label={backLabel}
          onClick={onBack}
        >
          <Icon name="prev" size={14} />
        </Button>
      )}
      <OsIcon osName={osName} className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className="truncate text-sm font-semibold text-foreground">{name}</span>
          <Badge dot tone={online ? 'positive' : 'neutral'}>
            {online ? onlineLabel : offlineLabel}
          </Badge>
          {extra}
        </div>
        {subtitle && (
          <div className="truncate font-mono text-[11px] text-muted-foreground tabular-nums">
            {subtitle}
          </div>
        )}
      </div>
    </div>
  );
}
