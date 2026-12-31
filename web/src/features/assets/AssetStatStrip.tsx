import { Badge, Icon, RollingNumber, cn, type IconName } from '../../components/ui';

export interface AssetStatItem {
  key: string;
  label: string;
  value: string | number;
  hint?: string;
  icon?: IconName;
  tone?: 'default' | 'positive' | 'warning' | 'destructive' | 'info';
  active?: boolean;
  onClick?: () => void;
}

const TONE_VALUE: Record<NonNullable<AssetStatItem['tone']>, string> = {
  default: 'text-foreground',
  positive: 'text-success-foreground',
  warning: 'text-warning-text',
  destructive: 'text-destructive-text',
  info: 'text-timeline-accent',
};

export function ChangeCountBadges({
  added = 0,
  modified = 0,
  removed = 0,
}: {
  added?: number;
  modified?: number;
  removed?: number;
}) {
  if (!added && !modified && !removed) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {added > 0 && (
        <Badge pill tone="positive">
          新增 {added}
        </Badge>
      )}
      {modified > 0 && (
        <Badge pill tone="warning">
          变更 {modified}
        </Badge>
      )}
      {removed > 0 && (
        <Badge pill tone="destructive">
          移除 {removed}
        </Badge>
      )}
    </span>
  );
}

export function AssetStatStrip({ items, className }: { items: AssetStatItem[]; className?: string }) {
  return (
    <div
      className={cn(
        'grid grid-cols-2 divide-y divide-border-seam overflow-hidden rounded-xl border border-border bg-card shadow-[var(--a-shadow-card)] sm:grid-cols-3 lg:flex lg:divide-x lg:divide-y-0',
        className,
      )}
    >
      {items.map((item) => {
        const interactive = Boolean(item.onClick);
        const Tag = interactive ? 'button' : 'div';
        return (
          <Tag
            key={item.key}
            type={interactive ? 'button' : undefined}
            onClick={item.onClick}
            className={cn(
              'group relative flex min-w-0 flex-1 items-center justify-between gap-2 px-4 py-3 text-left transition-colors',
              interactive &&
                'cursor-pointer hover:bg-state-hover focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring',
              item.active && 'bg-surface-selected',
            )}
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                {item.icon && <Icon name={item.icon} size={13} className="shrink-0 opacity-80" />}
                <span className="truncate">{item.label}</span>
              </div>
              <div className="mt-1 flex flex-col gap-0.5">
                <span
                  className={cn(
                    'text-lg font-semibold leading-6 tracking-tight tabular-nums',
                    TONE_VALUE[item.tone ?? 'default'],
                  )}
                >
                  <RollingNumber value={item.value} syncKey={`asset-stat:${item.key}`} />
                </span>
                {item.hint && (
                  <span className="truncate text-[11px] leading-4 text-subtle-foreground" title={item.hint}>
                    {item.hint}
                  </span>
                )}
              </div>
            </div>
            {interactive && (
              <Icon
                name="next"
                size={12}
                className="shrink-0 text-subtle-foreground opacity-0 transition-opacity group-hover:opacity-100"
              />
            )}
            {item.active && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-primary"
              />
            )}
          </Tag>
        );
      })}
    </div>
  );
}
