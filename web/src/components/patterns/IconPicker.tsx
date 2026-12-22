import { useEffect, useMemo, useRef, useState } from 'react';
import * as DropdownMenuPrimitive from '@radix-ui/react-dropdown-menu';
import {
  CatalogIcon,
  ICON_CATALOG,
  ICON_CATEGORIES,
  resolveCatalogIcon,
  type CatalogIconEntry,
  type IconCategoryId,
} from '../icon-library';
import { Icon, cn } from '../ui';

const CATEGORY_LABEL_MAP = new Map(ICON_CATEGORIES.map((c) => [c.id, c.fullLabel]));

export type IconPickerVariant = 'tile' | 'hero' | 'field';

export interface IconPickerProps {
  value: string;
  onChange: (next: string) => void;
  /** Accessible label for the trigger button */
  ariaLabel?: string;
  /** Visual presentation of the trigger:
   * - `tile`: compact 32x32 square trigger paired inline with a Name input (Notion/Linear style)
   * - `hero`: 40x40 rounded badge for entity detail headers with hover edit affordance
   * - `field`: compact selector pill with icon preview + label + caret (Menu editor)
   */
  variant?: IconPickerVariant;
  defaultCategory?: 'all' | IconCategoryId;
  fallbackIcon?: string;
  disabled?: boolean;
  allowClear?: boolean;
  clearLabel?: string;
  /** Optional custom preview URL (e.g. uploaded PNG/JPEG iconData in MenuAdminPage) */
  customPreviewUrl?: string;
  onClearAll?: () => void;
  /** Horizontal alignment relative to trigger */
  align?: 'start' | 'end' | 'center';
  className?: string;
}

export function IconPicker({
  value,
  onChange,
  ariaLabel = '选择图标',
  variant = 'tile',
  defaultCategory = 'all',
  fallbackIcon = 'map-pin',
  disabled = false,
  allowClear = true,
  clearLabel = '恢复默认',
  customPreviewUrl,
  onClearAll,
  align = 'start',
  className,
}: IconPickerProps) {
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<'all' | IconCategoryId>(defaultCategory);
  const [search, setSearch] = useState('');
  const [hovered, setHovered] = useState<CatalogIconEntry | null>(null);

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  const resolvedCurrent = resolveCatalogIcon(value);
  const fallbackEntry = resolveCatalogIcon(fallbackIcon);
  const hasCustomSelection = Boolean(value || customPreviewUrl);

  const filtered = useMemo(() => {
    const q = search.trim().toLocaleLowerCase();
    return ICON_CATALOG.filter((entry) => {
      if (!q && category !== 'all' && entry.category !== category) return false;
      if (!q) return true;
      return (
        entry.label.toLocaleLowerCase().includes(q) ||
        entry.key.toLocaleLowerCase().includes(q) ||
        entry.keywords.some((kw) => kw.toLocaleLowerCase().includes(q))
      );
    });
  }, [category, search]);

  function handleOpenChange(next: boolean) {
    if (disabled && next) return;
    if (next) {
      setSearch('');
      setHovered(null);
      setCategory(defaultCategory);
    }
    setOpen(next);
  }

  function pick(key: string) {
    onChange(key);
    setOpen(false);
  }

  function handleClear() {
    if (onClearAll) onClearAll();
    else onChange('');
    setOpen(false);
  }

  const activeFooterEntry = hovered ?? resolvedCurrent ?? fallbackEntry;
  const activeFooterCategory = activeFooterEntry
    ? CATEGORY_LABEL_MAP.get(activeFooterEntry.category) ?? ''
    : '';

  const previewNode = customPreviewUrl ? (
    <img
      src={customPreviewUrl}
      alt=""
      width={variant === 'hero' ? 20 : 16}
      height={variant === 'hero' ? 20 : 16}
      className={cn(variant === 'hero' ? 'size-5' : 'size-4', 'object-contain')}
    />
  ) : (
    <CatalogIcon name={value} fallback={fallbackIcon} size={variant === 'hero' ? 20 : 16} />
  );

  return (
    <DropdownMenuPrimitive.Root open={open} onOpenChange={handleOpenChange} modal>
      <DropdownMenuPrimitive.Trigger asChild disabled={disabled}>
        {variant === 'tile' ? (
          <button
            type="button"
            disabled={disabled}
            aria-label={ariaLabel}
            data-icon-picker=""
            title={
              resolvedCurrent
                ? `当前图标：${resolvedCurrent.label}（点击更换）`
                : `默认图标：${fallbackEntry?.label ?? '系统默认'}（点击更换）`
            }
            className={cn(
              'group relative inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md border bg-card text-foreground transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-55',
              open
                ? 'border-ring bg-state-active'
                : 'border-border hover:border-input hover:bg-state-hover',
              className,
            )}
          >
            {previewNode}
            <span
              aria-hidden="true"
              className="pointer-events-none absolute right-0.5 bottom-0.5 size-1.5 rounded-full bg-muted-foreground/45 transition-colors group-hover:bg-primary"
            />
          </button>
        ) : variant === 'hero' ? (
          <button
            type="button"
            disabled={disabled}
            aria-label={ariaLabel}
            data-icon-picker=""
            title="点击更换图标"
            className={cn(
              'group relative inline-flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-xl border bg-surface-recessed/70 text-foreground transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-default disabled:opacity-100',
              open
                ? 'border-ring bg-state-active'
                : 'border-border-seam hover:border-border hover:bg-state-hover',
              className,
            )}
          >
            {previewNode}
            {!disabled && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute -right-1 -bottom-1 inline-flex size-4 items-center justify-center rounded-full border border-border bg-card text-muted-foreground opacity-0 shadow-xs transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
              >
                <Icon name="edit" size={9} />
              </span>
            )}
          </button>
        ) : (
          <button
            type="button"
            disabled={disabled}
            aria-label={ariaLabel}
            data-icon-picker=""
            className={cn(
              'inline-flex h-8 min-w-0 cursor-pointer items-center gap-2 rounded-md border bg-card px-2.5 text-xs text-foreground transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-55',
              open
                ? 'border-ring bg-state-active'
                : 'border-border hover:border-input hover:bg-state-hover',
              className,
            )}
          >
            <span className="inline-flex size-4 shrink-0 items-center justify-center text-foreground">
              {previewNode}
            </span>
            <span className="truncate font-medium">
              {customPreviewUrl
                ? '自定义上传图片'
                : resolvedCurrent
                  ? resolvedCurrent.label
                  : `默认（${fallbackEntry?.label ?? '系统'}）`}
            </span>
            <Icon name="down" size={12} className="ml-auto shrink-0 text-muted-foreground" />
          </button>
        )}
      </DropdownMenuPrimitive.Trigger>

      <DropdownMenuPrimitive.Portal>
        <DropdownMenuPrimitive.Content
          align={align}
          sideOffset={6}
          collisionPadding={12}
          data-icon-picker-popover=""
          onKeyDown={(event) => {
            // Allow typing freely inside the search input without Radix menu typeahead interception.
            if (event.key !== 'Escape') {
              event.stopPropagation();
            }
          }}
          className="pointer-events-auto z-[80] flex w-[min(348px,calc(100vw-24px))] flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-[var(--bb-shadow-overlay)] outline-none"
        >
          {/* Search bar */}
          <div className="border-b border-border-seam p-2">
            <div className="flex h-8 items-center gap-2 rounded-lg border border-border-seam bg-surface-recessed/60 px-2.5 transition-colors focus-within:border-ring focus-within:bg-card">
              <Icon name="search" size={14} className="shrink-0 text-muted-foreground" />
              <input
                ref={searchInputRef}
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape') e.stopPropagation();
                }}
                placeholder="搜索图标，如：机房、大楼、研发、打印…"
                aria-label="搜索内置图标"
                className="h-full w-full min-w-0 border-0 bg-transparent p-0 text-xs text-foreground placeholder:text-subtle-foreground focus:outline-none"
              />
              {search && (
                <button
                  type="button"
                  aria-label="清除搜索"
                  onClick={() => {
                    setSearch('');
                    searchInputRef.current?.focus();
                  }}
                  className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:text-foreground"
                >
                  <Icon name="close" size={11} />
                </button>
              )}
            </div>
          </div>

          {/* Single-row category segmented bar */}
          <div
            role="tablist"
            aria-label="图标分类"
            className="flex items-center gap-0.5 border-b border-border-seam bg-surface-recessed/30 px-2 py-1.5"
          >
            {ICON_CATEGORIES.map((cat) => {
              const active = !search.trim() && category === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setSearch('');
                    setCategory(cat.id);
                  }}
                  className={cn(
                    'flex-1 cursor-pointer rounded-md px-1.5 py-1 text-center text-[11px] font-medium whitespace-nowrap transition-colors',
                    active
                      ? 'bg-card text-foreground shadow-xs ring-1 ring-border-seam'
                      : 'text-muted-foreground hover:bg-state-hover hover:text-foreground',
                  )}
                >
                  {cat.label}
                </button>
              );
            })}
          </div>

          {/* Icon-first 8-column crisp visual grid */}
          <div className="max-h-52 min-h-36 overflow-y-auto overscroll-contain p-2">
            {filtered.length === 0 ? (
              <div className="flex h-32 flex-col items-center justify-center gap-1 text-xs text-muted-foreground">
                <span>未找到匹配的图标</span>
                <span className="text-[11px] text-subtle-foreground">
                  试试搜索「机房」「部门」「大楼」「安全」
                </span>
              </div>
            ) : (
              <div className="grid grid-cols-8 gap-1">
                {filtered.map((entry) => {
                  const selected = !customPreviewUrl && resolvedCurrent?.key === entry.key;
                  return (
                    <button
                      key={entry.key}
                      type="button"
                      aria-label={entry.label}
                      aria-pressed={selected}
                      title={entry.label}
                      onMouseEnter={() => setHovered(entry)}
                      onMouseLeave={() => setHovered(null)}
                      onFocus={() => setHovered(entry)}
                      onBlur={() => setHovered(null)}
                      onClick={() => pick(entry.key)}
                      className={cn(
                        'inline-flex aspect-square cursor-pointer items-center justify-center rounded-lg border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                        selected
                          ? 'border-primary bg-primary/12 text-primary'
                          : 'border-transparent text-muted-foreground hover:bg-state-hover hover:text-foreground',
                      )}
                    >
                      <CatalogIcon name={entry.key} size={17} />
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Quiet status footer: hovered/selected Chinese label + category + reset */}
          <div className="flex items-center justify-between gap-2 border-t border-border-seam bg-surface-recessed/35 px-3 py-1.5 text-[11px]">
            <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
              {activeFooterEntry && (
                <>
                  <CatalogIcon
                    name={activeFooterEntry.key}
                    size={13}
                    className="shrink-0 text-foreground"
                  />
                  <span className="truncate font-medium text-foreground">
                    {activeFooterEntry.label}
                  </span>
                  {activeFooterCategory && (
                    <span className="shrink-0 text-subtle-foreground">· {activeFooterCategory}</span>
                  )}
                </>
              )}
            </div>
            {allowClear && hasCustomSelection && (
              <button
                type="button"
                onClick={handleClear}
                className="shrink-0 cursor-pointer rounded px-1.5 py-0.5 font-medium text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
              >
                {clearLabel}
              </button>
            )}
          </div>
        </DropdownMenuPrimitive.Content>
      </DropdownMenuPrimitive.Portal>
    </DropdownMenuPrimitive.Root>
  );
}
