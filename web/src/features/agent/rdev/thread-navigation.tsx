/* bb ThreadTableOfContents: a quiet position rail that opens two message
 * indexes (user / assistant). Adapted from rdev's thread-navigation.tsx to
 * AuroraOps' AgentDisplayEntry shape (user id / turn key). */
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { cn } from './compat';
import type { Translator } from './types';
import type { AgentDisplayEntry } from './chat-pane';

interface NavItem {
  key: string;
  kind: 'user' | 'turn';
  text: string;
}

export function threadMessageDomId(key: string): string {
  return `thread-msg-${key}`;
}

export function ThreadNavigation({
  items,
  scrollRef,
  t,
}: {
  items: AgentDisplayEntry[];
  scrollRef: RefObject<HTMLDivElement | null>;
  t: Translator;
}) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'user' | 'turn'>('user');
  const [active, setActive] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();

  const messages = useMemo<NavItem[]>(
    () =>
      items.flatMap<NavItem>((item): NavItem[] => {
        if (item.kind === 'user') {
          const text = item.text.replace(/\s+/g, ' ').trim().slice(0, 180);
          return text ? [{ key: `u-${item.id}`, kind: 'user' as const, text }] : [];
        }
        if (item.kind === 'turn') {
          const text = (item.turn.text || item.turn.reasoning)
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 180);
          return text ? [{ key: `t-${item.turn.key}`, kind: 'turn' as const, text }] : [];
        }
        return [];
      }),
    [items],
  );
  const users = messages.filter((item) => item.kind === 'user');
  const signature = messages.map((item) => item.key).join(',');

  const [wide, setWide] = useState(typeof ResizeObserver === 'undefined');
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    let frame: number | null = null;
    const nodes = [...root.querySelectorAll<HTMLElement>('[data-thread-message]')];
    const update = () => {
      frame = null;
      setWide(root.clientWidth >= 896);
      const top = root.getBoundingClientRect().top;
      const atBottom = root.scrollHeight - root.clientHeight - root.scrollTop <= 4;
      let low = 0;
      let high = nodes.length;
      while (!atBottom && low < high) {
        const middle = Math.floor((low + high) / 2);
        if (nodes[middle].getBoundingClientRect().top <= top + 4) low = middle + 1;
        else high = middle;
      }
      const current = atBottom ? nodes.at(-1) : nodes[Math.max(0, low - 1)];
      if (current) setActive(current.dataset.threadMessage ?? null);
    };
    const schedule = () => {
      if (frame === null) frame = requestAnimationFrame(update);
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    observer?.observe(root);
    root.addEventListener('scroll', schedule, { passive: true });
    schedule();
    return () => {
      observer?.disconnect();
      root.removeEventListener('scroll', schedule);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [signature, scrollRef]);

  useEffect(() => {
    if (!wide) setOpen(false);
  }, [wide]);

  if (users.length < 3 || !wide) return null;
  const rail =
    users.length <= 20
      ? users
      : Array.from({ length: 20 }, (_, index) => users[Math.round((index * (users.length - 1)) / 19)]);
  const activeIndex = active ? messages.findIndex((item) => item.key === active) : -1;
  const activeUser = users.filter((item) => {
    const index = messages.findIndex((m) => m.key === item.key);
    return activeIndex < 0 || index <= activeIndex;
  }).at(-1)?.key;

  return (
    <div className="group/toc pointer-events-none absolute inset-y-0 right-0 z-10 flex w-8 items-center [container-type:size]">
      <div
        className="pointer-events-auto relative max-h-full w-full"
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={(event) => {
          if (!event.currentTarget.contains(document.activeElement)) setOpen(false);
        }}
        onFocusCapture={() => setOpen(true)}
        onBlurCapture={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            trigger.current?.focus();
            setOpen(false);
          }
        }}
      >
        <button
          ref={trigger}
          type="button"
          aria-label={t('agent.navigation.title')}
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(true)}
          className="flex max-h-[min(16rem,100cqh)] w-8 cursor-pointer flex-col items-center gap-2 overflow-y-auto py-2 [scrollbar-width:none]"
        >
          {rail.map((item) => (
            <span
              key={item.key}
              aria-hidden
              className={cn(
                'h-[3px] shrink-0 rounded-full transition-all duration-150',
                item.key === activeUser
                  ? 'w-5 bg-foreground/30 group-hover/toc:bg-foreground/70'
                  : 'w-3 bg-foreground/5 group-hover/toc:bg-foreground/20',
              )}
            />
          ))}
        </button>
        {open && (
          <div
            id={id}
            className="absolute top-1/2 right-full w-[18.25rem] max-w-[calc(100vw-3rem)] -translate-y-1/2 pr-1"
          >
            <div className="flex max-h-[calc(100cqh-1rem)] flex-col overflow-hidden rounded-lg border border-border bg-popover p-1 shadow-lg">
              <div
                role="group"
                aria-label={t('agent.navigation.title')}
                className="flex shrink-0 gap-1 pb-1"
              >
                {(['turn', 'user'] as const).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={tab === kind}
                    onClick={() => setTab(kind)}
                    className={cn(
                      'flex-1 cursor-pointer rounded-md px-2 py-1.5 text-xs',
                      tab === kind
                        ? 'bg-state-hover text-foreground'
                        : 'text-muted-foreground hover:bg-state-hover',
                    )}
                  >
                    {t(kind === 'turn' ? 'agent.navigation.agent' : 'agent.navigation.user')}
                  </button>
                ))}
              </div>
              <ul className="max-h-64 min-h-0 overflow-x-hidden overflow-y-auto">
                {messages
                  .filter((item) => item.kind === tab)
                  .map((item) => (
                    <li key={item.key}>
                      <button
                        type="button"
                        aria-current={active === item.key ? 'true' : undefined}
                        onClick={() => {
                          const root = scrollRef.current;
                          const target = root?.querySelector<HTMLElement>(
                            `[data-thread-message="${item.key}"]`,
                          );
                          if (root && target) {
                            root.scrollTo({
                              top:
                                root.scrollTop +
                                target.getBoundingClientRect().top -
                                root.getBoundingClientRect().top,
                              behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)')
                                .matches
                                ? 'auto'
                                : 'smooth',
                            });
                          }
                          setActive(item.key);
                        }}
                        className={cn(
                          'w-full cursor-pointer rounded-md px-2 py-1.5 text-left text-xs leading-snug break-words hover:bg-state-hover',
                          active === item.key
                            ? 'bg-state-hover text-foreground'
                            : 'text-muted-foreground',
                        )}
                      >
                        {item.text}
                      </button>
                    </li>
                  ))}
              </ul>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
