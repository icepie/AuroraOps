/* History search popover: searches the caller's own thread messages through
 * GET /opsAgent/history/search and jumps to the matched message. Adapted from
 * rdev/web/ui/components/agent/history-search.tsx. */
import { useEffect, useRef, useState } from 'react';
import {
  searchAgentHistory,
  type AgentHistoryHit,
} from '../../../api/agent';
import { Checkbox, Input, Popover, PopoverContent, PopoverTrigger } from '../../../components/bb';
import { Button, Icon } from '../../../components/ui';
import { useSession } from '../../../state/session';
import { cn } from './compat';
import type { Translator } from './types';

export function HistorySearch({
  threadId,
  onSelectHit,
  t,
  triggerVariant = 'compact',
}: {
  threadId: number | null;
  onSelectHit: (threadId: number, messageId: string) => void;
  t: Translator;
  triggerVariant?: 'icon' | 'compact';
}) {
  const { session } = useSession();
  const token = session?.token ?? '';
  const [open, setOpen] = useState(false);
  const [q, setQuery] = useState('');
  const [all, setAll] = useState(false);
  const [hits, setHits] = useState<AgentHistoryHit[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const threadKey = threadId ?? '';

  useEffect(() => {
    setQuery('');
    setHits([]);
    setError('');
  }, [threadKey]);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    setHits([]);
    setError('');
    setBusy(false);
    const query = q.trim();
    if (!open || !token || !query) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setBusy(true);
      searchAgentHistory(
        token,
        { q: query, thread: all || !threadId ? undefined : threadId },
        controller.signal,
      )
        .then((res) => {
          if (controller.signal.aborted) return;
          setBusy(false);
          setHits(Array.isArray(res.hits) ? res.hits : []);
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          setBusy(false);
          setError(err instanceof Error ? err.message : t('agent.searchThreads'));
        });
    }, 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [q, all, open, token, threadId, t]);

  const trigger =
    triggerVariant === 'icon' ? (
      <PopoverTrigger asChild>
        <Button
          kind="quiet"
          size="icon"
          disabled={!token}
          aria-label={t('agent.searchHistory')}
          title={t('agent.searchHistory')}
          className={cn(
            'shrink-0 text-muted-foreground hover:text-foreground',
            open && 'bg-state-hover text-foreground',
          )}
        >
          <Icon name="search" size={15} />
        </Button>
      </PopoverTrigger>
    ) : (
      <PopoverTrigger asChild>
        <Button
          kind="quiet"
          disabled={!token}
          aria-label={t('agent.searchHistory')}
          className={cn(
            'h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground',
            open && 'bg-state-hover text-foreground',
          )}
        >
          <Icon name="search" className="size-3.5 shrink-0" />
          <span className="hidden sm:inline">{t('agent.searchThreads')}</span>
        </Button>
      </PopoverTrigger>
    );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      {trigger}
      <PopoverContent side="bottom" align="end" sideOffset={8} className="w-80 p-3">
        <div className="flex w-full flex-col gap-2.5">
          <div className="relative">
            <Icon
              name="search"
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              ref={inputRef}
              value={q}
              maxLength={500}
              className="h-8 pr-7 pl-8 text-xs"
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('agent.searchHistory')}
              aria-label={t('agent.searchHistory')}
            />
            {q && (
              <button
                type="button"
                aria-label={t('agent.clearSearch')}
                onClick={() => {
                  setQuery('');
                  inputRef.current?.focus();
                }}
                className="absolute top-1/2 right-1.5 flex size-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
              >
                <Icon name="close" size={14} />
              </button>
            )}
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground max-md:pointer-coarse:min-h-10">
            <Checkbox checked={all} onCheckedChange={(checked) => setAll(Boolean(checked))} />
            <span>搜索全部会话</span>
          </label>
          {busy && (
            <p role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Icon name="spinner" className="size-3.5 animate-spin motion-reduce:animate-none" />
              <span>{t('agent.searching')}</span>
            </p>
          )}
          {error && (
            <p role="alert" className="text-xs text-destructive-text">
              {error}
            </p>
          )}
          {!busy && !error && q.trim() && hits.length === 0 && (
            <p className="py-2 text-center text-xs text-muted-foreground">
              {t('agent.searchNoMessages')}
            </p>
          )}
          {hits.length > 0 && (
            <div className="max-h-72 space-y-1 overflow-y-auto">
              {hits.map((hit) => (
                <button
                  type="button"
                  key={`${hit.thread}:${hit.messageId}`}
                  className="block w-full cursor-pointer rounded-md border border-transparent px-2.5 py-2 text-left text-xs transition-colors hover:border-border-seam hover:bg-state-hover"
                  onClick={() => {
                    onSelectHit(Number(hit.thread), hit.messageId);
                    setOpen(false);
                  }}
                >
                  <strong className="block truncate font-medium text-foreground">
                    {hit.title || hit.thread}
                  </strong>
                  <span className="mt-0.5 line-clamp-2 block whitespace-pre-wrap break-words text-muted-foreground">
                    {hit.snippet}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
