/* Typed single-select wrapper over the get-bb Radix Select primitive with accessible label wiring. */
import { useId, useMemo, type ReactNode } from 'react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  cn,
} from '../ui';

export interface SingleSelectOption<T extends string | number> {
  value: T;
  label: string;
  disabled?: boolean;
}

export interface SingleSelectProps<T extends string | number> {
  label: ReactNode;
  value: T | null | undefined;
  options: readonly SingleSelectOption<T>[];
  onValueChange: (value: T) => void;
  placeholder?: string;
  hint?: ReactNode;
  error?: ReactNode;
  disabled?: boolean;
  required?: boolean;
  name?: string;
  id?: string;
  layout?: 'field' | 'inline';
  size?: 'default' | 'compact';
  className?: string;
  triggerClassName?: string;
  contentClassName?: string;
  align?: 'start' | 'center' | 'end';
}

function encodeValue(raw: string | number): string {
  return `v:${String(raw)}`;
}

export function SingleSelect<T extends string | number>({
  label,
  value,
  options,
  onValueChange,
  placeholder,
  hint,
  error,
  disabled = false,
  required = false,
  name,
  id,
  layout = 'field',
  size = 'default',
  className,
  triggerClassName,
  contentClassName,
  align = 'start',
}: SingleSelectProps<T>) {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  const labelId = `${controlId}-label`;
  const helpId = !layout || layout === 'field' ? `${controlId}-help` : undefined;

  const encodedOptions = useMemo(
    () =>
      options.map((option) => ({
        ...option,
        encoded: encodeValue(option.value),
      })),
    [options],
  );

  const optionByKey = useMemo(
    () => new Map(encodedOptions.map((option) => [option.encoded, option])),
    [encodedOptions],
  );

  const selectedOption =
    value === null || value === undefined
      ? undefined
      : optionByKey.get(encodeValue(value));

  const selectedKey = selectedOption ? selectedOption.encoded : '';

  const isInline = layout === 'inline';
  const isCompact = size === 'compact';
  const hasHelp = !isInline && Boolean(error || hint);

  return (
    <div
      className={cn(
        isInline
          ? 'ao-select-inline relative inline-flex items-center gap-1.5 text-xs text-muted-foreground'
          : 'ao-select-field relative grid min-w-0 content-start gap-1.5',
        className,
      )}
    >
      <label
        id={labelId}
        htmlFor={controlId}
        className={cn(
          isInline
            ? 'whitespace-nowrap text-xs font-normal text-muted-foreground'
            : 'block text-xs leading-4 font-medium text-foreground',
        )}
      >
        {label}
      </label>
      <Select
        value={selectedKey}
        onValueChange={(nextKey) => {
          const match = optionByKey.get(nextKey);
          if (match !== undefined) onValueChange(match.value);
        }}
        disabled={disabled}
        required={required}
        name={name}
      >
        <SelectTrigger
          id={controlId}
          aria-labelledby={labelId}
          aria-describedby={hasHelp ? helpId : undefined}
          aria-invalid={error ? true : undefined}
          className={cn(
            isCompact && 'h-7 w-auto min-w-[4.5rem] gap-1.5 px-2 py-1 text-xs',
            triggerClassName,
          )}
        >
          <SelectValue placeholder={placeholder}>{selectedOption?.label}</SelectValue>
        </SelectTrigger>
        <SelectContent
          align={align}
          className={cn(isCompact && 'min-w-[5rem]', contentClassName)}
        >
          {encodedOptions.map((option) => (
            <SelectItem key={option.encoded} value={option.encoded} disabled={option.disabled}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {!isInline && error ? (
        <p id={helpId} className="text-xs leading-4 text-destructive-text" role="alert">
          {error}
        </p>
      ) : !isInline && hint ? (
        <p id={helpId} className="text-xs leading-4 text-subtle-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
