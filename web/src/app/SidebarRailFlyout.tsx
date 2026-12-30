/* Veynode 56px sidebar icon-rail domain flyout popover. */
import { useState, type ReactNode } from 'react';
import {
  Icon,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tooltip,
  cn,
  type IconName,
} from '../components/ui';

export interface RailFlyoutItem {
  key: string;
  path: string;
  title: string;
  iconNode?: ReactNode;
  active: boolean;
  externalUrl?: string;
}

export interface SidebarRailFlyoutProps {
  title: string;
  icon: IconName;
  active: boolean;
  items: RailFlyoutItem[];
  onNavigate: (path: string) => void;
}

export function SidebarRailFlyout({
  title,
  icon,
  active,
  items,
  onNavigate,
}: SidebarRailFlyoutProps) {
  const [open, setOpen] = useState(false);

  if (items.length === 0) return null;

  if (items.length === 1 && !items[0].externalUrl) {
    const only = items[0];
    return (
      <Tooltip label={only.title} side="right">
        <button
          type="button"
          data-slot="sidebar-menu-button"
          aria-label={only.title}
          aria-current={only.active ? 'page' : undefined}
          onClick={() => onNavigate(only.path)}
          className={cn(
            'relative inline-flex size-9 items-center justify-center rounded-[10px] border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
            only.active
              ? 'border-[var(--a-primary-soft-border)] bg-[var(--a-primary-soft)] text-[var(--a-primary-text)]'
              : 'border-transparent text-[var(--a-fg-muted)] hover:bg-[var(--a-sidebar-hover)] hover:text-[var(--a-fg)]',
          )}
        >
          <Icon name={icon} size={17} />
        </button>
      </Tooltip>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip label={title} side="right">
        <PopoverTrigger asChild>
          <button
            type="button"
            data-slot="sidebar-menu-button"
            aria-label={title}
            aria-expanded={open}
            className={cn(
              'relative inline-flex size-9 items-center justify-center rounded-[10px] border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
              active
                ? 'border-[var(--a-primary-soft-border)] bg-[var(--a-primary-soft)] text-[var(--a-primary-text)]'
                : 'border-transparent text-[var(--a-fg-muted)] hover:bg-[var(--a-sidebar-hover)] hover:text-[var(--a-fg)]',
            )}
          >
            <Icon name={icon} size={17} />
            {active && (
              <span
                aria-hidden="true"
                className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-[var(--a-primary)]"
              />
            )}
          </button>
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent side="right" align="start" sideOffset={10} className="w-52 p-1.5">
        <div className="flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-semibold tracking-wide text-[var(--a-fg-subtle)]">
          <Icon name={icon} size={13} />
          <span className="truncate">{title}</span>
        </div>
        <div className="space-y-0.5">
          {items.map((item) =>
            item.externalUrl ? (
              <a
                key={item.key}
                href={item.externalUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setOpen(false)}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] text-[var(--a-fg)] no-underline transition-colors hover:bg-[var(--a-surface-hover)]"
              >
                {item.iconNode}
                <span className="min-w-0 flex-1 truncate">{item.title}</span>
                <Icon name="out" size={12} className="shrink-0 opacity-65" />
              </a>
            ) : (
              <button
                key={item.key}
                type="button"
                aria-current={item.active ? 'page' : undefined}
                onClick={() => {
                  setOpen(false);
                  onNavigate(item.path);
                }}
                className={cn(
                  'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition-colors',
                  item.active
                    ? 'bg-[var(--a-primary-soft)] font-medium text-[var(--a-primary-text)]'
                    : 'text-[var(--a-fg)] hover:bg-[var(--a-surface-hover)]',
                )}
              >
                {item.iconNode}
                <span className="min-w-0 flex-1 truncate">{item.title}</span>
              </button>
            ),
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
