import { cn } from './utils';

export interface StatusDotProps {
  online?: boolean;
  pulse?: boolean;
  tone?: 'success' | 'warning' | 'destructive' | 'muted';
  className?: string;
}

export function StatusDot({
  online = true,
  pulse = false,
  tone,
  className,
}: StatusDotProps) {
  const resolved = tone ?? (online ? 'success' : 'muted');
  const color =
    resolved === 'success'
      ? 'bg-success'
      : resolved === 'warning'
        ? 'bg-warning'
        : resolved === 'destructive'
          ? 'bg-destructive'
          : 'bg-muted-foreground/45';
  return (
    <span
      className={cn('relative inline-flex size-2 shrink-0 items-center justify-center', className)}
      aria-hidden="true"
    >
      {pulse && resolved === 'success' && (
        <span
          className={cn(
            'absolute inset-0 inline-flex animate-ping rounded-full opacity-45 motion-reduce:hidden',
            color,
          )}
        />
      )}
      <span className={cn('relative inline-flex size-full rounded-full', color)} />
    </span>
  );
}
