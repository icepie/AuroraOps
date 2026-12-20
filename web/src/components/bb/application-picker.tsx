/* Adapted from get-bb/bb@feac1ee3f2bd688486932c96b30e91faefe5bd5f
 * packages/shared-ui/src/components/pickers/BranchPicker.tsx,
 * packages/shared-ui/src/components/ui/branch-picker-primitives.tsx,
 * packages/shared-ui/src/components/ui/use-reset-picker-scroll.ts,
 * packages/shared-ui/src/components/ui/command.tsx, and
 * packages/shared-ui/src/lib/ime-keyboard.ts (MIT, Michael Yong); see LICENSE.MIT.
 *
 * Reusable searchable ApplicationPicker for real application catalogs only (no built-in fake data). */
import * as React from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import ArrowDown01Icon from '@hugeicons/core-free-icons/ArrowDown01Icon';
import Cancel01Icon from '@hugeicons/core-free-icons/Cancel01Icon';
import Loading03Icon from '@hugeicons/core-free-icons/Loading03Icon';
import PackageIcon from '@hugeicons/core-free-icons/PackageIcon';
import Search01Icon from '@hugeicons/core-free-icons/Search01Icon';
import Tick02Icon from '@hugeicons/core-free-icons/Tick02Icon';
import { BBButton } from './button';
import { Input } from './input';
import { cn } from './utils';

const IME_PROCESS_KEY_CODE = 229;

type CompositionState = Pick<KeyboardEvent, 'isComposing' | 'keyCode'>;
export type KeyboardEventLike =
  | (CompositionState & Pick<KeyboardEvent, 'key'>)
  | { key: string; nativeEvent: CompositionState };

export function isImeComposing(event: KeyboardEventLike): boolean {
  const state = 'nativeEvent' in event ? event.nativeEvent : event;
  return Boolean(state.isComposing || state.keyCode === IME_PROCESS_KEY_CODE);
}

export function isNonImeKey(event: KeyboardEventLike, key: string): boolean {
  return event.key === key && !isImeComposing(event);
}

export interface ApplicationOption {
  value: string;
  label: string;
  code?: string;
  category?: string;
  version?: string;
  description?: string;
  badge?: string;
  disabled?: boolean;
  disabledReason?: string;
  keywords?: readonly string[];
}

export function filterApplicationOptions(
  options: readonly ApplicationOption[],
  query: string,
): ApplicationOption[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [...options];
  const tokens = normalized.split(/\s+/).filter(Boolean);

  const scored: Array<{ option: ApplicationOption; rank: number; index: number }> = [];
  options.forEach((option, index) => {
    const label = option.label.toLowerCase();
    const code = (option.code ?? '').toLowerCase();
    const category = (option.category ?? '').toLowerCase();
    const version = (option.version ?? '').toLowerCase();
    const description = (option.description ?? '').toLowerCase();
    const keywords = (option.keywords ?? []).map((kw) => kw.toLowerCase());
    const haystack = [label, code, category, version, description, ...keywords].join(' ');

    if (!tokens.every((token) => haystack.includes(token))) return;

    let rank = 3;
    if (label === normalized || code === normalized) rank = 0;
    else if (label.startsWith(normalized) || code.startsWith(normalized)) rank = 1;
    else if (label.includes(normalized) || code.includes(normalized)) rank = 2;

    scored.push({ option, rank, index });
  });

  scored.sort((a, b) => a.rank - b.rank || a.index - b.index);
  return scored.map((entry) => entry.option);
}

export function nextApplicationOptionIndex(
  options: readonly ApplicationOption[],
  currentIndex: number,
  key: string,
): number {
  const enabledIndices: number[] = [];
  for (let i = 0; i < options.length; i += 1) {
    if (!options[i]?.disabled) enabledIndices.push(i);
  }
  if (enabledIndices.length === 0) return -1;

  if (key === 'Home') return enabledIndices[0];
  if (key === 'End') return enabledIndices[enabledIndices.length - 1];

  const currentPos = enabledIndices.indexOf(currentIndex);
  if (key === 'ArrowDown') {
    if (currentPos === -1) return enabledIndices[0];
    return enabledIndices[Math.min(currentPos + 1, enabledIndices.length - 1)];
  }
  if (key === 'ArrowUp') {
    if (currentPos === -1) return enabledIndices[enabledIndices.length - 1];
    return enabledIndices[Math.max(currentPos - 1, 0)];
  }
  return currentIndex;
}

export interface ApplicationPickerProps {
  id?: string;
  name?: string;
  value: string | null;
  /** Caller-supplied real application records. Never falls back to fabricated/mock data. */
  options: readonly ApplicationOption[];
  onChange: (value: string | null, option?: ApplicationOption) => void;
  onSearchChange?: (query: string) => void;
  onOpenChange?: (open: boolean) => void;
  onRetry?: () => void;
  open?: boolean;
  defaultOpen?: boolean;
  loading?: boolean;
  disabled?: boolean;
  required?: boolean;
  allowClear?: boolean;
  invalid?: boolean;
  error?: string;
  placeholder?: string;
  searchPlaceholder?: string;
  loadingText?: string;
  emptyText?: string;
  noResultsText?: string;
  clearLabel?: string;
  listLabel?: string;
  ariaLabel?: string;
  ariaDescribedBy?: string;
  className?: string;
}

const TRIGGER_OPEN_KEYS = new Set(['Enter', ' ', 'ArrowDown', 'ArrowUp']);

export const ApplicationPicker = React.forwardRef<HTMLButtonElement, ApplicationPickerProps>(
  function ApplicationPicker(
    {
      id,
      name,
      value,
      options,
      onChange,
      onSearchChange,
      onOpenChange,
      onRetry,
      open: controlledOpen,
      defaultOpen = false,
      loading = false,
      disabled = false,
      required = false,
      allowClear = false,
      invalid,
      error,
      placeholder = '选择应用',
      searchPlaceholder = '搜索应用名称、标识或分类…',
      loadingText = '正在加载应用列表…',
      emptyText = '暂无可用应用',
      noResultsText = '未找到匹配的应用',
      clearLabel = '清除选择',
      listLabel = '可选应用',
      ariaLabel,
      ariaDescribedBy,
      className,
    },
    ref,
  ) {
    const generatedId = React.useId();
    const triggerId = id ?? `ao-app-picker-${generatedId}`;
    const listboxId = `${triggerId}-listbox`;
    const searchInputId = `${triggerId}-search`;

    const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
    const isControlledOpen = controlledOpen !== undefined;
    const open = isControlledOpen ? controlledOpen : uncontrolledOpen;

    const [query, setQuery] = React.useState('');
    const deferredQuery = React.useDeferredValue(query);
    const rootRef = React.useRef<HTMLDivElement | null>(null);
    const triggerRef = React.useRef<HTMLButtonElement | null>(null);
    const searchInputRef = React.useRef<HTMLInputElement | null>(null);
    const listRef = React.useRef<HTMLDivElement | null>(null);

    // Mirrors upstream useResetPickerScroll: reset option list scroll top on query change.
    React.useEffect(() => {
      if (listRef.current !== null) {
        listRef.current.scrollTop = 0;
      }
    }, [query]);

    const setCombinedTriggerRef = React.useCallback(
      (node: HTMLButtonElement | null) => {
        triggerRef.current = node;
        if (typeof ref === 'function') ref(node);
        else if (ref) ref.current = node;
      },
      [ref],
    );

    const filteredOptions = React.useMemo(
      () => filterApplicationOptions(options, deferredQuery),
      [options, deferredQuery],
    );

    const selectedOption = React.useMemo(
      () => (value !== null ? options.find((opt) => opt.value === value) : undefined),
      [options, value],
    );

    const defaultHighlightedIndex = React.useMemo(() => {
      if (value !== null) {
        const selectedIndex = filteredOptions.findIndex((opt) => opt.value === value && !opt.disabled);
        if (selectedIndex >= 0) return selectedIndex;
      }
      return filteredOptions.findIndex((opt) => !opt.disabled);
    }, [filteredOptions, value]);

    const [highlightedIndex, setHighlightedIndex] = React.useState(defaultHighlightedIndex);

    React.useEffect(() => {
      setHighlightedIndex(defaultHighlightedIndex);
    }, [defaultHighlightedIndex, open]);

    const updateOpen = React.useCallback(
      (nextOpen: boolean, restoreFocus = false) => {
        if (disabled && nextOpen) return;
        if (!isControlledOpen) setUncontrolledOpen(nextOpen);
        onOpenChange?.(nextOpen);
        if (!nextOpen) {
          setQuery('');
          onSearchChange?.('');
          if (restoreFocus) {
            window.requestAnimationFrame(() => triggerRef.current?.focus());
          }
        }
      },
      [disabled, isControlledOpen, onOpenChange, onSearchChange],
    );

    React.useEffect(() => {
      if (!open) return;
      const frame = window.requestAnimationFrame(() => {
        searchInputRef.current?.focus();
      });
      return () => window.cancelAnimationFrame(frame);
    }, [open]);

    React.useEffect(() => {
      if (!open) return;
      const handlePointerDown = (event: MouseEvent) => {
        if (!rootRef.current?.contains(event.target as Node)) {
          updateOpen(false, false);
        }
      };
      document.addEventListener('mousedown', handlePointerDown);
      return () => document.removeEventListener('mousedown', handlePointerDown);
    }, [open, updateOpen]);

    const selectOption = (option: ApplicationOption) => {
      if (option.disabled) return;
      onChange(option.value, option);
      updateOpen(false, true);
    };

    const handleTriggerKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
      if (disabled || isImeComposing(event)) return;
      if (TRIGGER_OPEN_KEYS.has(event.key)) {
        event.preventDefault();
        updateOpen(true);
      }
    };

    const handlePanelKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (isImeComposing(event)) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        updateOpen(false, true);
        return;
      }
      if (event.key === 'Tab') {
        updateOpen(false, false);
        return;
      }
      if (isNonImeKey(event, 'Enter')) {
        const activeOption = filteredOptions[highlightedIndex];
        if (activeOption && !activeOption.disabled) {
          event.preventDefault();
          event.stopPropagation();
          selectOption(activeOption);
        }
        return;
      }
      if (
        event.key === 'ArrowDown' ||
        event.key === 'ArrowUp' ||
        event.key === 'Home' ||
        event.key === 'End'
      ) {
        const nextIndex = nextApplicationOptionIndex(filteredOptions, highlightedIndex, event.key);
        if (nextIndex >= 0) {
          event.preventDefault();
          setHighlightedIndex(nextIndex);
          const optionNode = listRef.current?.querySelector<HTMLElement>(
            `[data-app-option-index="${nextIndex}"]`,
          );
          optionNode?.scrollIntoView?.({ block: 'nearest' });
        }
      }
    };

    const isInvalid = Boolean(invalid || error);
    const activeOptionId =
      open && highlightedIndex >= 0 && filteredOptions[highlightedIndex]
        ? `${listboxId}-opt-${highlightedIndex}`
        : undefined;
    const triggerDisplay = selectedOption?.label ?? (loading ? loadingText : placeholder);

    return (
      <div ref={rootRef} className={cn('relative w-full min-w-0', className)}>
        {name && <input type="hidden" name={name} value={value ?? ''} />}

        <div className="flex items-center gap-1">
          <button
            ref={setCombinedTriggerRef}
            id={triggerId}
            type="button"
            role="combobox"
            disabled={disabled}
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-controls={listboxId}
            aria-label={ariaLabel}
            aria-describedby={ariaDescribedBy}
            aria-invalid={isInvalid || undefined}
            aria-required={required || undefined}
            data-state={open ? 'open' : 'closed'}
            onClick={() => updateOpen(!open, false)}
            onKeyDown={handleTriggerKeyDown}
            className={cn(
              'flex h-8 w-full min-w-0 cursor-pointer items-center justify-between gap-2 whitespace-nowrap rounded-md border bg-card px-2.5 py-1.5 text-left text-sm text-foreground transition-colors duration-150 hover:bg-state-hover hover:duration-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:bg-surface-recessed disabled:opacity-55 max-md:pointer-coarse:h-10 max-md:pointer-coarse:text-base',
              isInvalid ? 'border-destructive' : 'border-border',
              !selectedOption && 'text-subtle-foreground',
            )}
          >
            <span className="flex min-w-0 items-center gap-2 overflow-hidden">
              <HugeiconsIcon
                icon={loading ? Loading03Icon : PackageIcon}
                size={14}
                strokeWidth={1.7}
                className={cn('shrink-0 text-muted-foreground', loading && 'is-spinning')}
                aria-hidden="true"
                focusable="false"
              />
              <span className="truncate">{triggerDisplay}</span>
              {selectedOption?.version && (
                <span className="shrink-0 rounded bg-surface-recessed px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                  {selectedOption.version}
                </span>
              )}
            </span>
            <HugeiconsIcon
              icon={ArrowDown01Icon}
              size={14}
              strokeWidth={1.7}
              className="shrink-0 text-subtle-foreground"
              aria-hidden="true"
              focusable="false"
            />
          </button>

          {allowClear && value !== null && !disabled && (
            <BBButton
              type="button"
              variant="ghost"
              size="icon"
              className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
              aria-label={clearLabel}
              onClick={() => {
                onChange(null);
                triggerRef.current?.focus();
              }}
            >
              <HugeiconsIcon icon={Cancel01Icon} size={14} strokeWidth={1.7} aria-hidden="true" focusable="false" />
            </BBButton>
          )}
        </div>

        {open && (
          <div
            data-application-picker-panel=""
            onKeyDown={handlePanelKeyDown}
            className="absolute left-0 right-0 z-[70] mt-1 flex max-h-[min(22rem,65vh)] min-w-60 flex-col overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-[var(--bb-shadow-overlay)]"
          >
            <div className="shrink-0 border-b border-border-seam p-1.5">
              <div className="relative flex items-center">
                <HugeiconsIcon
                  icon={Search01Icon}
                  size={14}
                  strokeWidth={1.7}
                  className="pointer-events-none absolute left-2.5 text-subtle-foreground"
                  aria-hidden="true"
                  focusable="false"
                />
                <Input
                  ref={searchInputRef}
                  id={searchInputId}
                  type="search"
                  role="searchbox"
                  value={query}
                  placeholder={searchPlaceholder}
                  aria-label={searchPlaceholder}
                  aria-controls={listboxId}
                  aria-activedescendant={activeOptionId}
                  onChange={(event) => {
                    const nextQuery = event.target.value;
                    setQuery(nextQuery);
                    onSearchChange?.(nextQuery);
                  }}
                  className="h-8 border-0 bg-transparent pl-8 pr-2 text-xs shadow-none focus-visible:outline-none"
                />
              </div>
            </div>

            <div
              ref={listRef}
              id={listboxId}
              role="listbox"
              aria-label={listLabel}
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1"
            >
              {error ? (
                <div role="alert" className="space-y-2 px-2.5 py-3 text-center text-xs text-destructive-text">
                  <p>{error}</p>
                  {onRetry && (
                    <BBButton type="button" variant="outline" size="sm" onClick={onRetry}>
                      重试
                    </BBButton>
                  )}
                </div>
              ) : loading && filteredOptions.length === 0 ? (
                <div role="status" className="flex items-center justify-center gap-2 px-2.5 py-4 text-xs text-muted-foreground">
                  <HugeiconsIcon
                    icon={Loading03Icon}
                    size={14}
                    strokeWidth={1.7}
                    className="is-spinning"
                    aria-hidden="true"
                    focusable="false"
                  />
                  <span>{loadingText}</span>
                </div>
              ) : filteredOptions.length === 0 ? (
                <p className="px-2.5 py-4 text-center text-xs text-muted-foreground">
                  {query.trim() ? noResultsText : emptyText}
                </p>
              ) : (
                filteredOptions.map((option, index) => {
                  const selected = option.value === value;
                  const highlighted = !option.disabled && highlightedIndex === index;
                  return (
                    <div
                      key={option.value}
                      id={`${listboxId}-opt-${index}`}
                      role="option"
                      aria-selected={selected}
                      aria-disabled={option.disabled || undefined}
                      data-app-option-index={index}
                      data-highlighted={highlighted ? '' : undefined}
                      data-state={selected ? 'checked' : 'unchecked'}
                      onMouseEnter={() => {
                        if (!option.disabled && highlightedIndex !== index) {
                          setHighlightedIndex(index);
                        }
                      }}
                      onMouseDown={(event) => {
                        // Prevent search input blur before click registers.
                        event.preventDefault();
                      }}
                      onClick={() => selectOption(option)}
                      className={cn(
                        'relative flex w-full cursor-default select-none items-start justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground outline-none transition-colors duration-100 max-md:pointer-coarse:min-h-10',
                        highlighted && 'bg-state-hover',
                        selected && !highlighted && 'bg-surface-selected/50',
                        option.disabled && 'cursor-not-allowed opacity-50',
                      )}
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate font-medium text-foreground">{option.label}</span>
                          {option.code && (
                            <code className="rounded bg-surface-recessed px-1 py-0.5 font-mono text-[10px] text-muted-foreground">
                              {option.code}
                            </code>
                          )}
                          {option.version && (
                            <span className="font-mono text-[11px] text-subtle-foreground tabular-nums">
                              {option.version}
                            </span>
                          )}
                          {option.badge && (
                            <span className="rounded-full border border-border-seam bg-surface-raised-solid px-1.5 py-0 text-[10px] text-muted-foreground">
                              {option.badge}
                            </span>
                          )}
                        </div>
                        {(option.disabled && option.disabledReason) || option.description || option.category ? (
                          <div className="truncate text-[11px] text-muted-foreground">
                            {option.disabled && option.disabledReason
                              ? option.disabledReason
                              : [option.category, option.description].filter(Boolean).join(' · ')}
                          </div>
                        ) : null}
                      </div>
                      <span className="flex h-[1lh] w-4 shrink-0 items-center justify-center text-muted-foreground">
                        {selected && (
                          <HugeiconsIcon icon={Tick02Icon} size={14} strokeWidth={1.8} aria-hidden="true" focusable="false" />
                        )}
                      </span>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>
    );
  },
);
ApplicationPicker.displayName = 'ApplicationPicker';
