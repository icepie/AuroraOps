/* Adapted from get-bb/bb@feac1ee3f2bd688486932c96b30e91faefe5bd5f
 * packages/shared-ui/src/components/ui/option-picker.tsx and option-display.tsx
 * (MIT, Michael Yong); see LICENSE.MIT. */
import type { ComponentType, ReactElement, ReactNode } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import ArrowDown01Icon from '@hugeicons/core-free-icons/ArrowDown01Icon';
import Tick02Icon from '@hugeicons/core-free-icons/Tick02Icon';
import { BBButton } from './button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from './dropdown';
import { cn } from './utils';

const OPTION_BASE_CLASS_NAME =
  'h-8 w-fit max-w-full min-w-0 items-center justify-start gap-1 px-2 text-xs leading-tight';
const OPTION_INTERACTIVE_CLASS_NAME = 'border-none bg-transparent shadow-none';
const OPTION_TRIGGER_CONTENT_CLASS_NAME = 'flex min-w-0 items-center gap-1.5';
const OPTION_MENU_CONTENT_CLASS_NAME =
  'max-h-[min(var(--radix-dropdown-menu-content-available-height,24rem),calc(100dvh-0.5rem))] w-max min-w-44 max-w-96 overflow-auto overflow-x-hidden overscroll-contain';
const OPTION_MUTED_CLASS_NAME = 'text-muted-foreground hover:text-muted-foreground';
const OPTION_WARNING_TEXT_CLASS_NAME = 'text-warning-text';
const OPTION_WARNING_INTERACTIVE_CLASS_NAME =
  'hover:text-warning-text data-[state=open]:text-warning-text';

export interface PickerOption<T extends string> {
  value: T;
  label: string;
  compactLabel?: string;
  description?: string;
  tone?: 'default' | 'warning';
  icon?: ComponentType<{ className?: string }>;
  disabled?: boolean;
  disabledReason?: string;
}

export interface OptionPickerProps<T extends string> {
  label: string;
  notice?: ReactNode;
  value: T;
  options: readonly PickerOption<T>[];
  onChange: (value: T) => void;
  className?: string;
  caretClassName?: string;
  contentClassName?: string;
  muted?: boolean;
  defaultOpen?: boolean;
  modal?: boolean;
  align?: 'start' | 'end' | 'center';
  displayOverride?: {
    label: string;
    compactLabel?: string;
    description?: string;
    title?: string;
  };
  disabled?: boolean;
  showChevronWhenDisabled?: boolean;
  trigger?: ReactElement;
}

export function OptionPicker<T extends string>({
  label,
  notice,
  value,
  options,
  onChange,
  className,
  caretClassName,
  contentClassName,
  muted,
  defaultOpen,
  modal = false,
  align = 'start',
  displayOverride,
  disabled,
  showChevronWhenDisabled,
  trigger: customTrigger,
}: OptionPickerProps<T>) {
  const selectedOption = options.find((option) => option.value === value);
  const selectedTone = displayOverride ? 'default' : selectedOption?.tone;
  const selectedIsWarning = selectedTone === 'warning';
  const SelectedIcon = selectedOption?.icon;
  const selectedLabel = displayOverride?.label ?? selectedOption?.label ?? value;
  const selectedCompactLabel = displayOverride?.compactLabel ?? selectedOption?.compactLabel;
  const selectedDescription = displayOverride?.description ?? selectedOption?.description;
  const selectedTitle = displayOverride?.title
    ? displayOverride.title
    : selectedDescription
      ? `${label}: ${selectedLabel} - ${selectedDescription}`
      : `${label}: ${selectedLabel}`;

  const trigger = customTrigger ?? (
    <BBButton
      type="button"
      variant="ghost"
      size="sm"
      aria-label={label}
      disabled={disabled}
      className={cn(
        OPTION_BASE_CLASS_NAME,
        OPTION_INTERACTIVE_CLASS_NAME,
        muted && OPTION_MUTED_CLASS_NAME,
        selectedIsWarning && OPTION_WARNING_TEXT_CLASS_NAME,
        selectedIsWarning && OPTION_WARNING_INTERACTIVE_CLASS_NAME,
        disabled && 'cursor-default disabled:opacity-100',
        className,
      )}
    >
      <span className={OPTION_TRIGGER_CONTENT_CLASS_NAME} title={selectedTitle}>
        {SelectedIcon ? <SelectedIcon className="size-3.5 shrink-0" /> : null}
        {selectedCompactLabel ? (
          <>
            <span className="min-w-0 truncate" data-option-full-label="">
              {selectedLabel}
            </span>
            <span className="sr-only" data-option-compact-label="">
              {selectedCompactLabel}
            </span>
          </>
        ) : (
          <span className="min-w-0 truncate">{selectedLabel}</span>
        )}
      </span>
      {disabled && !showChevronWhenDisabled ? null : (
        <HugeiconsIcon
          icon={ArrowDown01Icon}
          size={14}
          strokeWidth={1.7}
          className={cn('shrink-0 text-muted-foreground', caretClassName)}
          aria-hidden="true"
          focusable="false"
        />
      )}
    </BBButton>
  );

  if (disabled) {
    return trigger;
  }

  return (
    <DropdownMenu defaultOpen={defaultOpen} modal={modal}>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent
        align={align}
        className={cn(OPTION_MENU_CONTENT_CLASS_NAME, contentClassName)}
      >
        <DropdownMenuLabel className="px-2 py-1 text-[11px] font-medium text-subtle-foreground">
          {label}
        </DropdownMenuLabel>
        {notice}
        {options.map((option) => {
          const OptionIcon = option.icon;
          return (
            <DropdownMenuItem
              key={option.value}
              disabled={option.disabled}
              onSelect={() => onChange(option.value)}
              className="flex items-start justify-between gap-3 whitespace-normal"
            >
              <span
                className={cn(
                  'flex min-w-0 flex-1 items-start gap-2',
                  option.tone === 'warning' && 'text-warning-text',
                )}
              >
                {OptionIcon ? (
                  <OptionIcon className="size-4 shrink-0 max-md:pointer-coarse:mt-0.5" />
                ) : null}
                <span className="min-w-0 flex-1">
                  <span className="block whitespace-normal break-words font-medium" title={option.label}>
                    {option.label}
                  </span>
                  {option.disabled && option.disabledReason ? (
                    <span className="mt-0.5 block whitespace-normal break-words text-xs leading-snug text-muted-foreground">
                      {option.disabledReason}
                    </span>
                  ) : option.description ? (
                    <span className="mt-0.5 block whitespace-normal break-words text-xs leading-snug text-muted-foreground">
                      {option.description}
                    </span>
                  ) : null}
                </span>
              </span>
              <HugeiconsIcon
                icon={Tick02Icon}
                size={14}
                strokeWidth={1.8}
                className={cn(
                  'shrink-0 text-muted-foreground',
                  option.value === value ? 'opacity-100' : 'opacity-0',
                )}
                aria-hidden="true"
                focusable="false"
              />
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
