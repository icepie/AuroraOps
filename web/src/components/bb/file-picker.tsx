/* Accessible file picker primitive aligned with get-bb/bb visual tokens and control semantics.
 * Keeps the native browser file chooser strictly as a visually hidden input while preserving
 * accept, required, reset, keyboard activation, drag-and-drop, and inline validation states. */
import * as React from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import Cancel01Icon from '@hugeicons/core-free-icons/Cancel01Icon';
import File01Icon from '@hugeicons/core-free-icons/File01Icon';
import Loading03Icon from '@hugeicons/core-free-icons/Loading03Icon';
import Upload01Icon from '@hugeicons/core-free-icons/Upload01Icon';
import { BBButton } from './button';
import { cn } from './utils';

export function formatFileBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

export function isFileAccepted(file: Pick<File, 'name' | 'type'>, accept?: string): boolean {
  if (!accept || !accept.trim()) return true;
  const rules = accept
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  if (rules.length === 0) return true;
  const fileName = file.name.toLowerCase();
  const fileType = (file.type || '').toLowerCase();
  return rules.some((rule) => {
    if (rule === '*/*') return true;
    if (rule.startsWith('.')) return fileName.endsWith(rule);
    if (rule.endsWith('/*')) {
      const prefix = rule.slice(0, -1);
      return fileType.startsWith(prefix);
    }
    return fileType === rule;
  });
}

export interface FilePickerHandle {
  open: () => void;
  reset: () => void;
  focus: () => void;
}

export interface FilePickerProps {
  id?: string;
  name?: string;
  accept?: string;
  required?: boolean;
  disabled?: boolean;
  busy?: boolean;
  busyText?: string;
  /** Controlled selected file. When transitioning to null/undefined, the hidden input is reset automatically. */
  file?: File | null;
  /** Clear hidden input value right after onChange so re-selecting the same filename always triggers change.
   * Defaults to `false` when `required` is true (preserving native required constraint validation), and `false` otherwise unless enabled. */
  clearInputAfterSelect?: boolean;
  /** Standalone inline error message. If rendered inside FormField with FormField's error prop, pass `invalid={!!error}` instead to avoid duplicate alerts. */
  error?: string;
  /** Explicit invalid state when validation error text is rendered by a parent wrapper such as FormField. */
  invalid?: boolean;
  /** Optional status text shown when no new file is selected (or to override default display text). */
  statusText?: string;
  /** Secondary metadata text shown alongside the filename (defaults to formatted file size when a file is selected). */
  fileMeta?: string;
  placeholder?: string;
  chooseLabel?: string;
  replaceLabel?: string;
  resetLabel?: string;
  /** Show reset/clear button when a file is selected or when `canReset` is explicitly true. */
  showReset?: boolean;
  canReset?: boolean;
  /** Extra action buttons rendered inline on the right side (e.g. restore default). */
  extraActions?: React.ReactNode;
  ariaLabel?: string;
  ariaDescribedBy?: string;
  className?: string;
  onChange: (file: File | null) => void;
  onReset?: () => void;
}

export const FilePicker = React.forwardRef<FilePickerHandle, FilePickerProps>(function FilePicker(
  {
    id,
    name,
    accept,
    required = false,
    disabled = false,
    busy = false,
    busyText = '正在处理文件…',
    file = null,
    clearInputAfterSelect = false,
    error,
    invalid,
    statusText,
    fileMeta,
    placeholder = '未选择文件',
    chooseLabel = '选择文件',
    replaceLabel = '更换文件',
    resetLabel = '清除',
    showReset = true,
    canReset,
    extraActions,
    ariaLabel,
    ariaDescribedBy,
    className,
    onChange,
    onReset,
  },
  ref,
) {
  const generatedId = React.useId();
  const inputId = id ?? `ao-file-picker-${generatedId}`;
  const errorId = `${inputId}-error`;
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const [dragging, setDragging] = React.useState(false);

  const isInvalid = Boolean(invalid || error);
  const isDisabled = disabled || busy;
  const effectiveCanReset = canReset ?? Boolean(file);
  const describedBy = [ariaDescribedBy, error ? errorId : undefined].filter(Boolean).join(' ') || undefined;

  const clearNativeInput = React.useCallback(() => {
    if (inputRef.current) {
      inputRef.current.value = '';
    }
  }, []);

  const handleReset = React.useCallback(() => {
    if (isDisabled) return;
    clearNativeInput();
    if (onReset) onReset();
    else onChange(null);
  }, [clearNativeInput, isDisabled, onChange, onReset]);

  // Keep native hidden input cleared whenever controlled file is cleared externally.
  React.useEffect(() => {
    if (!file) {
      clearNativeInput();
    }
  }, [file, clearNativeInput]);

  // Listen for native parent <form> reset events so controlled state stays synchronized.
  React.useEffect(() => {
    const form = inputRef.current?.form;
    if (!form) return;
    const onFormReset = () => {
      clearNativeInput();
      if (onReset) onReset();
      else onChange(null);
    };
    form.addEventListener('reset', onFormReset);
    return () => form.removeEventListener('reset', onFormReset);
  }, [clearNativeInput, onChange, onReset]);

  React.useImperativeHandle(
    ref,
    () => ({
      open: () => {
        if (!isDisabled) inputRef.current?.click();
      },
      reset: handleReset,
      focus: () => triggerRef.current?.focus(),
    }),
    [handleReset, isDisabled],
  );

  const handleInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const selected = event.currentTarget.files?.[0] ?? null;
    if (clearInputAfterSelect && !required) {
      event.currentTarget.value = '';
    }
    onChange(selected);
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    if (isDisabled) return;
    const dropped = event.dataTransfer.files?.[0] ?? null;
    if (!dropped) return;
    // Sync dropped file into hidden input when DataTransfer is available so native `required` works.
    if (inputRef.current && typeof DataTransfer !== 'undefined' && !clearInputAfterSelect) {
      try {
        const dt = new DataTransfer();
        dt.items.add(dropped);
        inputRef.current.files = dt.files;
      } catch {
        // Ignore browsers that restrict programmatic FileList assignment.
      }
    }
    onChange(dropped);
  };

  const displayTitle = busy ? busyText : statusText ?? file?.name ?? placeholder;
  const displayMeta = busy ? undefined : fileMeta ?? (file ? formatFileBytes(file.size) : undefined);
  const triggerText = file ? replaceLabel : chooseLabel;

  return (
    <div className={cn('space-y-1.5', className)}>
      <div
        data-file-picker=""
        data-invalid={isInvalid ? '' : undefined}
        data-disabled={isDisabled ? '' : undefined}
        data-dragging={dragging ? '' : undefined}
        onDragOver={(event) => {
          if (isDisabled) return;
          event.preventDefault();
          if (!dragging) setDragging(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setDragging(false);
          }
        }}
        onDrop={handleDrop}
        className={cn(
          'relative flex min-h-10 flex-wrap items-center justify-between gap-2 rounded-md border bg-card px-2.5 py-2 text-sm text-foreground transition-colors duration-150',
          dragging
            ? 'border-ring bg-state-hover'
            : isInvalid
              ? 'border-destructive bg-surface-destructive/40'
              : 'border-border hover:bg-surface-raised',
          isDisabled && 'cursor-not-allowed bg-surface-recessed opacity-65',
        )}
      >
        <input
          ref={inputRef}
          id={inputId}
          name={name}
          type="file"
          accept={accept}
          required={required}
          disabled={isDisabled}
          tabIndex={-1}
          aria-label={ariaLabel}
          aria-invalid={isInvalid || undefined}
          aria-describedby={describedBy}
          onInvalid={() => {
            triggerRef.current?.focus();
          }}
          onChange={handleInputChange}
          className="sr-only"
        />

        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span
            className={cn(
              'flex size-7 shrink-0 items-center justify-center rounded-md border border-border-seam bg-surface-recessed text-muted-foreground',
              isInvalid && 'border-surface-destructive-border text-destructive-text',
            )}
            aria-hidden="true"
          >
            <HugeiconsIcon
              icon={busy ? Loading03Icon : file ? File01Icon : Upload01Icon}
              size={15}
              strokeWidth={1.7}
              className={cn(busy && 'is-spinning')}
              aria-hidden="true"
              focusable="false"
            />
          </span>
          <div className="min-w-0 flex-1">
            <div
              data-file-picker-status=""
              className={cn(
                'truncate text-xs font-medium leading-4',
                file || statusText ? 'text-foreground' : 'text-subtle-foreground',
              )}
              title={displayTitle}
            >
              {displayTitle}
            </div>
            {displayMeta && (
              <div className="truncate text-[11px] leading-4 text-muted-foreground tabular-nums">
                {displayMeta}
              </div>
            )}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <BBButton
            ref={triggerRef}
            type="button"
            variant="outline"
            size="sm"
            disabled={isDisabled}
            aria-describedby={describedBy}
            aria-invalid={isInvalid || undefined}
            onClick={() => inputRef.current?.click()}
          >
            <HugeiconsIcon icon={Upload01Icon} size={13} strokeWidth={1.7} aria-hidden="true" focusable="false" />
            <span>{triggerText}</span>
          </BBButton>

          {showReset && effectiveCanReset && (
            <BBButton
              type="button"
              variant="ghost"
              size="sm"
              disabled={isDisabled}
              aria-label={resetLabel}
              onClick={handleReset}
            >
              <HugeiconsIcon icon={Cancel01Icon} size={13} strokeWidth={1.7} aria-hidden="true" focusable="false" />
              <span>{resetLabel}</span>
            </BBButton>
          )}

          {extraActions}
        </div>
      </div>

      {error && (
        <p id={errorId} role="alert" className="text-xs leading-4 text-destructive-text">
          {error}
        </p>
      )}
    </div>
  );
});
FilePicker.displayName = 'FilePicker';
