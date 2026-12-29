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
    <span className={cn('relative inline-flex size-2 shrink-0', className)} aria-hidden="true">
      {pulse && resolved === 'success' && (
        <span
          className={cn(
            'absolute inline-flex size-full animate-ping rounded-full opacity-55 motion-reduce:animate-none',
            color,
          )}
        />
      )}
      <span className={cn('relative inline-flex size-2 rounded-full', color)} />
    </span>
  );
}
