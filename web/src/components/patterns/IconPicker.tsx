import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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
   * - `tile`: compact 32x32 square trigger meant to pair inline with a Name input (Notion/Linear style)
   * - `hero`: 40x40 rounded badge for entity detail headers with hover edit affordance
   * - `field`: full-height compact selector pill with icon preview + label + caret (Menu editor)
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
  /** Optional alignment relative to trigger */
  align?: 'start' | 'end';
  className?: string;
}

const POPOVER_WIDTH = 348;
const POPOVER_MAX_HEIGHT = 336;
const VIEWPORT_MARGIN = 12;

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
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<'all' | IconCategoryId>(defaultCategory);
  const [search, setSearch] = useState('');
  const [hovered, setHovered] = useState<CatalogIconEntry | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number; placement: 'bottom' | 'top' }>({
    top: 0,
    left: 0,
    placement: 'bottom',
  });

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

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el || typeof window === 'undefined') return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(POPOVER_WIDTH, vw - VIEWPORT_MARGIN * 2);

    const spaceBelow = vh - rect.bottom - VIEWPORT_MARGIN;
    const spaceAbove = rect.top - VIEWPORT_MARGIN;
    const placement: 'bottom' | 'top' =
      spaceBelow >= 280 || spaceBelow >= spaceAbove ? 'bottom' : 'top';

    const top =
      placement === 'bottom'
        ? Math.min(rect.bottom + 6, vh - VIEWPORT_MARGIN - 160)
        : Math.max(VIEWPORT_MARGIN, rect.top - Math.min(POPOVER_MAX_HEIGHT, spaceAbove) - 6);

    const rawLeft = align === 'end' ? rect.right - width : rect.left;
    const left = Math.max(VIEWPORT_MARGIN, Math.min(rawLeft, vw - width - VIEWPORT_MARGIN));

    setCoords({ top, left, placement });
  }, [align]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus({ preventScroll: true });
    });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        setOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
      }
    };

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target)) return;
      if (popoverRef.current?.contains(target)) return;
      setOpen(false);
    };

    const onViewportChange = () => updatePosition();

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    };
  }, [open, updatePosition]);

  function openPicker() {
    if (disabled) return;
    setSearch('');
    setHovered(null);
    setCategory(defaultCategory);
    setOpen((prev) => !prev);
  }

  function pick(key: string) {
    onChange(key);
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  }

  function handleClear() {
    if (onClearAll) onClearAll();
    else onChange('');
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  }

  // Portal into the enclosing Radix Dialog if present so FocusScope allows typing in search input;
  // otherwise portal to document.body.
  const portalHost =
    typeof document !== 'undefined'
      ? (triggerRef.current?.closest('[role="dialog"]') ?? document.body)
      : null;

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
    <CatalogIcon
      name={value}
      fallback={fallbackIcon}
      size={variant === 'hero' ? 20 : 16}
    />
  );

  return (
    <>
      {variant === 'tile' && (
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled}
          aria-label={ariaLabel}
          aria-haspopup="dialog"
          aria-expanded={open}
          data-icon-picker=""
          title={
            resolvedCurrent
              ? `当前图标：${resolvedCurrent.label}（点击更换）`
              : `默认图标：${fallbackEntry?.label ?? '系统默认'}（点击更换）`
          }
          onClick={openPicker}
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
      )}

      {variant === 'hero' && (
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled}
          aria-label={ariaLabel}
          aria-haspopup="dialog"
          aria-expanded={open}
          data-icon-picker=""
          title="点击更换图标"
          onClick={openPicker}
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
      )}

      {variant === 'field' && (
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled}
          aria-label={ariaLabel}
          aria-haspopup="dialog"
          aria-expanded={open}
          data-icon-picker=""
          onClick={openPicker}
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

      {open &&
        portalHost &&
        createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label="图标选择器"
            data-icon-picker-popover=""
            style={{
              position: 'fixed',
              top: coords.top,
              left: coords.left,
              width: `min(${POPOVER_WIDTH}px, calc(100vw - ${VIEWPORT_MARGIN * 2}px))`,
              zIndex: 70,
            }}
            className="flex flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-[var(--bb-shadow-overlay)]"
          >
            {/* Search row — flex container avoids any absolute-icon overlap */}
            <div className="border-b border-border-seam p-2">
              <div className="flex h-8 items-center gap-2 rounded-lg border border-border-seam bg-surface-recessed/60 px-2.5 transition-colors focus-within:border-ring focus-within:bg-card">
                <Icon name="search" size={14} className="shrink-0 text-muted-foreground" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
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
          </div>,
          portalHost,
        )}
    </>
  );
}
