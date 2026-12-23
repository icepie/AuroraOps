import { useEffect, useState } from 'react';
import { DisclosureBody } from './disclosure-body';
import { cn } from './compat';
import { formatDuration } from './transcript-rows';
import type { Translator } from './types';

export function ThinkingBlock({
  text,
  streaming,
  startedAt,
  endedAt,
  t,
}: {
  text: string;
  streaming: boolean;
  startedAt?: number;
  endedAt?: number;
  t: Translator;
}) {
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const open = userOpen ?? streaming;
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!streaming) return;
    const iv = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(iv);
  }, [streaming]);

  const durationMs =
    startedAt !== undefined ? Math.max(0, (streaming ? now : (endedAt ?? now)) - startedAt) : null;

  return (
    <div className="w-full">
      <button
        type="button"
        onClick={() => setUserOpen(!open)}
        aria-expanded={open}
        className="group/toggle flex cursor-pointer items-center gap-1.5 px-1 py-0.5 text-xs leading-5 text-muted-foreground transition-colors hover:text-foreground"
      >
        <span className="inline-block size-1.5 rounded-full bg-muted-foreground/70" />
        <span className="inline-flex min-w-0 max-w-full items-baseline gap-1 overflow-hidden whitespace-nowrap">
          <span className={cn(streaming && 'animate-shine')}>
            {streaming ? t('agent.thinking') : t('agent.thought')}
          </span>
          {durationMs !== null && durationMs > 1000 && (
            <span className="shrink-0 whitespace-pre tabular-nums text-muted-foreground">
              {formatDuration(durationMs)}
            </span>
          )}
        </span>
        <span
          className={cn(
            'text-[10px] text-muted-foreground/70 transition-transform duration-200',
            open ? 'rotate-90' : '',
          )}
        >
          ▸
        </span>
      </button>
      <DisclosureBody open={open}>
        <div className="px-1 pt-0.5 pb-1">
          <div className="ms-1.5 max-h-80 overflow-auto border-l border-border-seam pl-3 text-xs leading-relaxed break-words whitespace-pre-wrap text-muted-foreground select-text">
            {text}
          </div>
        </div>
      </DisclosureBody>
    </div>
  );
}
