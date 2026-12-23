import { cn } from './compat';
import type { Translator } from './types';

function toneFor(pct: number): string {
  if (pct >= 90) return 'text-destructive-text';
  if (pct >= 75) return 'text-warning-text';
  return 'text-muted-foreground';
}

const RADIUS = 6.5;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

export function ContextWindowIndicator({
  used,
  contextWindow = 128_000,
  t,
}: {
  used: number;
  contextWindow?: number;
  t: Translator;
}) {
  if (!used || used <= 0) return null;
  const pct = Math.round(Math.min(1, Math.max(0, used / contextWindow)) * 100);
  const tone = toneFor(pct);
  const title = `${t('agent.contextWindowUsed', { pct })} (${used.toLocaleString()} / ${contextWindow.toLocaleString()} tokens)`;

  return (
    <span
      title={title}
      aria-label={title}
      className="inline-flex h-6 items-center gap-1.5 rounded-md border border-border bg-surface-recessed px-2 text-[11px] tabular-nums text-muted-foreground"
    >
      <svg aria-hidden="true" viewBox="0 0 16 16" className={cn('size-3.5 shrink-0', tone)}>
        <circle
          cx="8"
          cy="8"
          r={RADIUS}
          fill="none"
          strokeWidth="2.5"
          className="stroke-border"
        />
        <circle
          cx="8"
          cy="8"
          r={RADIUS}
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeDasharray={CIRCUMFERENCE}
          strokeDashoffset={CIRCUMFERENCE * (1 - pct / 100)}
          transform="rotate(-90 8 8)"
        />
      </svg>
      <span>{pct}%</span>
    </span>
  );
}
