import { useMemo, useState } from 'react';
import {
  CatalogIcon,
  ICON_CATALOG,
  ICON_CATEGORIES,
  resolveCatalogIcon,
  type IconCategoryId,
} from '../icon-library';
import { Button, Icon, Input, cn } from '../ui';

export interface IconPickerProps {
  value: string;
  onChange: (next: string) => void;
  title?: string;
  defaultCategory?: 'all' | IconCategoryId;
  fallbackIcon?: string;
  disabled?: boolean;
  allowClear?: boolean;
  clearLabel?: string;
  /** Optional custom preview (e.g. uploaded PNG/JPEG iconData in MenuAdminPage) */
  customPreviewUrl?: string;
  onClearAll?: () => void;
  /** Compact collapsible mode for forms with many fields (Location / Dept dialogs) */
  collapsible?: boolean;
}

export function IconPicker({
  value,
  onChange,
  title = '图标',
  defaultCategory = 'all',
  fallbackIcon = 'map-pin',
  disabled = false,
  allowClear = true,
  clearLabel = '恢复默认',
  customPreviewUrl,
  onClearAll,
  collapsible = false,
}: IconPickerProps) {
  const [category, setCategory] = useState<'all' | IconCategoryId>(defaultCategory);
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState(!collapsible);

  const resolvedCurrent = resolveCatalogIcon(value);
  const fallbackEntry = resolveCatalogIcon(fallbackIcon);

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

  const hasCustomSelection = Boolean(value || customPreviewUrl);

  return (
    <div
      className={cn(
        'rounded-lg border border-border-seam bg-surface-recessed/35 p-3',
        disabled && 'pointer-events-none opacity-60',
      )}
      data-icon-picker=""
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-border-seam bg-card text-foreground">
            {customPreviewUrl ? (
              <img src={customPreviewUrl} alt="" width={16} height={16} className="size-4 object-contain" />
            ) : (
              <CatalogIcon name={value} fallback={fallbackIcon} size={15} />
            )}
          </span>
          <div className="min-w-0">
            <div className="text-xs font-medium text-foreground">{title}</div>
            <div className="text-[11px] text-muted-foreground">
              {customPreviewUrl
                ? '已使用上传图片'
                : resolvedCurrent
                  ? `${resolvedCurrent.label} (${resolvedCurrent.key})`
                  : `默认：${fallbackEntry?.label ?? '系统默认'} · 共 ${ICON_CATALOG.length} 个内置图标`}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {allowClear && hasCustomSelection && (
            <Button
              type="button"
              kind="quiet"
              disabled={disabled}
              onClick={() => {
                if (onClearAll) onClearAll();
                else onChange('');
              }}
              className="h-7 px-2 text-xs"
            >
              {clearLabel}
            </Button>
          )}
          {collapsible && (
            <Button
              type="button"
              kind="secondary"
              disabled={disabled}
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
              className="h-7 px-2.5 text-xs"
            >
              <Icon name={expanded ? 'down' : 'edit'} size={12} />
              <span>{expanded ? '收起图库' : `选择图标 (${ICON_CATALOG.length})`}</span>
            </Button>
          )}
        </div>
      </div>

      {expanded && (
        <div className="mt-2.5 space-y-2 border-t border-border-seam pt-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-44 flex-1">
              <Icon
                name="search"
                size={13}
                className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                type="search"
                value={search}
                disabled={disabled}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索图标（如：机房、大楼、研发、财务、打印机…）"
                aria-label="搜索内置图标"
                className="h-7 pl-8 text-xs"
              />
            </div>
            <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
              {filtered.length} / {ICON_CATALOG.length}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="图标分类">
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
                    'rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors',
                    active
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-card text-muted-foreground hover:bg-state-hover hover:text-foreground',
                  )}
                >
                  {cat.label}
                </button>
              );
            })}
          </div>

          {filtered.length === 0 ? (
            <div className="py-5 text-center text-xs text-muted-foreground">
              未找到匹配的图标，试试其他关键词（如「机房」「部门」「终端」）。
            </div>
          ) : (
            <div className="grid max-h-52 grid-cols-4 gap-1 overflow-y-auto pr-0.5 sm:grid-cols-6">
              {filtered.map((entry) => {
                const selected = !customPreviewUrl && resolvedCurrent?.key === entry.key;
                return (
                  <button
                    key={entry.key}
                    type="button"
                    aria-pressed={selected}
                    title={`${entry.label} (${entry.key})`}
                    onClick={() => onChange(entry.key)}
                    className={cn(
                      'flex flex-col items-center justify-center gap-1 rounded-md border px-1.5 py-2 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      selected
                        ? 'border-primary bg-primary/10 text-primary'
                        : 'border-transparent bg-card/80 text-muted-foreground hover:border-border-seam hover:bg-state-hover hover:text-foreground',
                    )}
                  >
                    <CatalogIcon name={entry.key} size={16} />
                    <span className="w-full truncate text-[11px] leading-tight">
                      {entry.label}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
