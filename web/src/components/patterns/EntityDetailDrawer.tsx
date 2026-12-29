/* Standardized entity detail drawer shell with optional OS/status header, tabs, and description grid helpers. */
import type { ReactNode } from 'react';
import { OsIcon } from '../bb/os-icon';
import { StatusDot } from '../bb/status-dot';
import { Tabs, TabsList, TabsTrigger } from '../bb/tabs';
import { Badge, cn } from '../ui';
import { Drawer, type DrawerProps } from './Drawer';

export interface EntityDrawerTabItem<T extends string = string> {
  value: T;
  label: ReactNode;
  badge?: number | string;
}

export interface EntityDetailDrawerProps<T extends string = string>
  extends Omit<DrawerProps, 'title'> {
  /** Plain entity name (used when `titleNode` is omitted). */
  name?: string;
  /** Custom title content (overrides default status + OS icon + name header). */
  titleNode?: ReactNode;
  /** Optional OS name to render an OsIcon next to the title. */
  osName?: string | null;
  /** Optional online status dot. */
  online?: boolean;
  /** Optional trailing badges / menus rendered inline with the title. */
  titleBadges?: ReactNode;
  /** Optional action toolbar rendered above the tab bar or body. */
  toolbar?: ReactNode;
  /** Optional top-level tabs inside the drawer body. */
  tabs?: readonly EntityDrawerTabItem<T>[];
  activeTab?: T;
  onTabChange?: (tab: T) => void;
}

export function EntityDetailDrawer<T extends string = string>({
  name,
  titleNode,
  osName,
  online,
  titleBadges,
  toolbar,
  tabs,
  activeTab,
  onTabChange,
  children,
  ...drawerProps
}: EntityDetailDrawerProps<T>) {
  const title = titleNode ?? (
    <span className="flex items-center gap-2">
      {online !== undefined && <StatusDot online={online} className="size-2 shrink-0" />}
      {osName && <OsIcon osName={osName} className="size-4 shrink-0" />}
      <span className="truncate">{name ?? '详情'}</span>
      {titleBadges}
    </span>
  );

  return (
    <Drawer {...drawerProps} title={title}>
      <div className="space-y-4">
        {toolbar && (
          <div className="flex flex-wrap items-center gap-2 border-b border-border-seam pb-3">
            {toolbar}
          </div>
        )}
        {tabs && tabs.length > 0 && activeTab !== undefined && onTabChange ? (
          <Tabs value={activeTab} onValueChange={(v) => onTabChange(v as T)}>
            <TabsList className="w-full justify-start overflow-x-auto">
              {tabs.map((item) => (
                <TabsTrigger key={item.value} value={item.value} className="gap-1.5">
                  <span>{item.label}</span>
                  {item.badge !== undefined && item.badge !== 0 && item.badge !== '' && (
                    <Badge pill tone="neutral" className="px-1.5 py-0 text-[10px]">
                      {item.badge}
                    </Badge>
                  )}
                </TabsTrigger>
              ))}
            </TabsList>
            <div className="mt-4">{children}</div>
          </Tabs>
        ) : (
          children
        )}
      </div>
    </Drawer>
  );
}

export function DetailSection({
  title,
  actions,
  className,
  children,
}: {
  title: ReactNode;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      className={cn(
        'rounded-lg border border-border-seam bg-surface-raised/30 p-3.5',
        className,
      )}
    >
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold tracking-wide text-foreground">{title}</h3>
        {actions}
      </div>
      {children}
    </section>
  );
}

export function DetailField({
  label,
  value,
  mono,
  className,
}: {
  label: string;
  value: ReactNode;
  mono?: boolean;
  className?: string;
}) {
  return (
    <div className={cn('min-w-0', className)}>
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          'mt-0.5 break-words text-xs font-medium text-foreground',
          mono && 'font-mono',
        )}
      >
        {value ?? '—'}
      </dd>
    </div>
  );
}
