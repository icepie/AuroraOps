import { Icon, cn, type IconName } from '../../components/ui';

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
  positive: 'text-positive-text',
  warning: 'text-warning-text',
  destructive: 'text-destructive-text',
  info: 'text-primary',
};

export function AssetStatStrip({ items, className }: { items: AssetStatItem[]; className?: string }) {
  return (
    <div
      className={cn(
        'grid grid-cols-2 divide-y divide-border-seam overflow-hidden rounded-lg border border-border bg-card sm:grid-cols-3 lg:flex lg:divide-x lg:divide-y-0',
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
              'flex min-w-0 flex-1 items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors',
              interactive && 'cursor-pointer hover:bg-state-hover focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring',
              item.active && 'bg-surface-selected',
            )}
          >
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                {item.icon && <Icon name={item.icon} size={13} className="shrink-0 opacity-80" />}
                <span className="truncate">{item.label}</span>
              </div>
              <div className="mt-0.5 flex items-baseline gap-2">
                <span className={cn('text-lg font-semibold leading-6 tracking-tight tabular-nums', TONE_VALUE[item.tone ?? 'default'])}>
                  {item.value}
                </span>
                {item.hint && (
                  <span className="truncate text-[11px] text-muted-foreground">{item.hint}</span>
                )}
              </div>
            </div>
          </Tag>
        );
      })}
    </div>
  );
}
