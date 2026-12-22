/* Reusable search and filter toolbar controls for list views. */
import * as React from 'react';
import { Button, Icon, Input, MenuContent, MenuGroup, MenuRadioItem, MenuRoot, MenuTrigger, cn } from '../ui';

export function FilterBar({
  className,
  onSubmit,
  ...props
}: React.FormHTMLAttributes<HTMLFormElement>) {
  return (
    <form
      role="search"
      onSubmit={onSubmit}
      className={cn(
        'flex flex-wrap items-center gap-2',
        className,
      )}
      {...props}
    />
  );
}

export interface SearchFieldProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  maxLength?: number;
  disabled?: boolean;
  className?: string;
  onClear?: () => void;
}

export function SearchField({
  value,
  onChange,
  placeholder = '搜索…',
  ariaLabel = '搜索',
  maxLength = 128,
  disabled = false,
  className,
  onClear,
}: SearchFieldProps) {
  return (
    <div
      className={cn(
        'relative flex h-8 min-w-[180px] flex-1 items-center sm:max-w-[260px] sm:flex-initial',
        className,
      )}
    >
      <Icon
        name="search"
        size={14}
        className="pointer-events-none absolute left-2.5 text-subtle-foreground"
      />
      <Input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={ariaLabel}
        maxLength={maxLength}
        disabled={disabled}
        className={cn('h-8 pl-8 text-xs', value && onClear ? 'pr-7' : 'pr-2.5')}
      />
      {value && onClear && (
        <button
          type="button"
          aria-label="清空搜索"
          onClick={onClear}
          className="absolute right-1.5 flex size-5 items-center justify-center rounded text-subtle-foreground hover:bg-state-hover hover:text-foreground"
        >
          <Icon name="close" size={12} />
        </button>
      )}
    </div>
  );
}

export interface FilterOption {
  label: string;
  value: string;
}

export function FilterDropdown({
  label,
  value,
  options,
  onSelect,
  className,
}: {
  label: string;
  value: string;
  options: FilterOption[];
  onSelect: (value: string) => void;
  className?: string;
}) {
  const current = options.find((opt) => opt.value === value)?.label ?? label;
  return (
    <MenuRoot>
      <MenuTrigger asChild>
        <Button aria-label={label} className={cn('max-w-[180px]', className)}>
          <Icon name="filter" size={13} className="shrink-0 text-subtle-foreground" />
          <span className="min-w-0 flex-1 truncate text-left">{current}</span>
          <Icon name="down" size={12} className="shrink-0 text-subtle-foreground" />
        </Button>
      </MenuTrigger>
      <MenuContent align="start">
        <MenuGroup value={value} onValueChange={onSelect}>
          {options.map((opt) => (
            <MenuRadioItem key={opt.value} value={opt.value}>
              {opt.label}
            </MenuRadioItem>
          ))}
        </MenuGroup>
      </MenuContent>
    </MenuRoot>
  );
}
