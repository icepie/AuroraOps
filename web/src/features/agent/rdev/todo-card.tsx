import { useId, useState } from 'react';
import { DisclosureBody } from './disclosure-body';
import { cn } from './compat';
import type { TodoItem, Translator } from './types';

const STATUS_SORT_RANK: Record<string, number> = {
  in_progress: 0,
  blocked: 1,
  pending: 2,
  abandoned: 3,
  completed: 4,
};

function statusGlyph(status: string) {
  if (status === 'completed') return <span className="text-emerald-500">✓</span>;
  if (status === 'in_progress') return <span className="text-foreground">◐</span>;
  if (status === 'blocked') return <span className="text-warning-text">!</span>;
  if (status === 'abandoned') return <span className="text-muted-foreground">×</span>;
  return <span className="text-muted-foreground/60">○</span>;
}

export function TodoCard({ todos, t }: { todos: TodoItem[]; t: Translator }) {
  const bodyId = useId();
  const [open, setOpen] = useState(false);
  if (todos.length === 0) return null;
  const done = todos.filter((x) => x.status === 'completed').length;
  const ordered = [...todos].sort(
    (a, b) => (STATUS_SORT_RANK[a.status] ?? 1) - (STATUS_SORT_RANK[b.status] ?? 1),
  );

  return (
    <div className="w-full overflow-hidden rounded-lg border border-border bg-surface-raised-solid">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls={bodyId}
        className="flex min-h-8 w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left transition-colors hover:bg-surface-recessed"
      >
        <span className="text-xs text-foreground">☑</span>
        <span className="min-w-0 flex-1 truncate text-xs text-foreground">
          {t('agent.todosDone', { done, total: todos.length })}
        </span>
        <span className={cn('text-[10px] text-muted-foreground transition-transform', open && 'rotate-180')}>
          ▾
        </span>
      </button>
      <DisclosureBody open={open}>
        <ul id={bodyId} className="max-h-40 space-y-1 overflow-y-auto px-2.5 pt-1.5 pb-2">
          {ordered.map((todo, i) => (
            <li
              key={i}
              className={cn(
                'flex min-w-0 items-center gap-2 rounded-md px-2 py-0.5 text-xs',
                todo.status === 'in_progress' && 'bg-background/70',
              )}
            >
              <span className="w-3 shrink-0 text-center font-mono text-[11px]">
                {statusGlyph(todo.status)}
              </span>
              <span
                className={cn(
                  'min-w-0 flex-1 truncate',
                  todo.status === 'completed' || todo.status === 'abandoned'
                    ? 'text-muted-foreground line-through'
                    : todo.status === 'in_progress'
                      ? 'font-medium text-foreground'
                      : 'text-muted-foreground',
                )}
                title={todo.content}
              >
                {todo.content}
              </span>
            </li>
          ))}
        </ul>
      </DisclosureBody>
    </div>
  );
}
