import { cn } from '../../../components/ui';

export function InlineSwitch({
  checked,
  disabled,
  label,
  title,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  title?: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <label
      title={title}
      className={cn(
        'inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap select-none text-xs text-foreground',
        disabled && 'cursor-not-allowed opacity-50',
      )}
    >
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          'relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border border-transparent transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
          checked ? 'bg-primary' : 'bg-input',
        )}
      >
        <span
          className={cn(
            'pointer-events-none block size-3 rounded-full bg-background shadow-xs transition-transform',
            checked ? 'translate-x-3' : 'translate-x-0.5',
          )}
        />
      </button>
      <span>{label}</span>
    </label>
  );
}
