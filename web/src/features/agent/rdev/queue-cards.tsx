/* Pending mid-turn guidance queue shown above the composer: each card can be
 * edited in place, promoted to the front, moved up/down, or removed. Adapted
 * from rdev's queue card surface. */
import { useState } from 'react';
import type { AgentQueueItem } from '../../../api/agent';
import { Button, Icon, Textarea } from '../../../components/ui';
import { cn } from './compat';
import type { Translator } from './types';

export function QueueCards({
  items,
  busy = false,
  onUpdate,
  onRemove,
  onPromote,
  onMove,
  t,
}: {
  items: AgentQueueItem[];
  busy?: boolean;
  onUpdate: (id: string, text: string) => void;
  onRemove: (id: string) => void;
  onPromote: (id: string) => void;
  onMove: (id: string, direction: -1 | 1) => void;
  t: Translator;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');

  if (items.length === 0) return null;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-1.5 px-1 text-2xs text-muted-foreground">
        <Icon name="rows" className="size-3 shrink-0" />
        <span>{t('agent.queue')}</span>
        <span className="tabular-nums text-subtle-foreground">({items.length})</span>
      </div>
      <ul className="flex flex-col gap-1.5">
        {items.map((item, index) => {
          const editing = editingId === item.id;
          return (
            <li
              key={item.id}
              className={cn(
                'rounded-lg border border-border bg-surface-raised-solid px-3 py-2 text-xs',
                editing && 'border-ring/50',
              )}
            >
              <div className="flex items-start gap-2">
                <span
                  className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-surface-recessed font-mono text-[11px] tabular-nums text-muted-foreground"
                  title={t('agent.queued')}
                >
                  {index + 1}
                </span>
                {editing ? (
                  <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <Textarea
                      value={editingText}
                      autoFocus
                      rows={2}
                      aria-label={t('agent.queueEdit')}
                      className="min-h-14 w-full resize-none px-2 py-1.5 text-xs leading-relaxed"
                      onChange={(e) => setEditingText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          setEditingId(null);
                        } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          const next = editingText.trim();
                          if (next) {
                            onUpdate(item.id, next);
                            setEditingId(null);
                          }
                        }
                      }}
                    />
                    <div className="flex items-center justify-end gap-1.5">
                      <Button
                        kind="quiet"
                        className="h-6 px-2 text-2xs"
                        onClick={() => setEditingId(null)}
                      >
                        取消
                      </Button>
                      <Button
                        kind="primary"
                        className="h-6 px-2 text-2xs"
                        disabled={busy || !editingText.trim()}
                        onClick={() => {
                          const next = editingText.trim();
                          if (!next) return;
                          onUpdate(item.id, next);
                          setEditingId(null);
                        }}
                      >
                        保存
                      </Button>
                    </div>
                  </div>
                ) : (
                  <>
                    <span className="min-w-0 flex-1 break-words whitespace-pre-wrap leading-relaxed text-foreground">
                      {item.text}
                    </span>
                    <span className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        disabled={busy || index === 0}
                        aria-label={t('agent.queueMoveUp')}
                        title={t('agent.queueMoveUp')}
                        onClick={() => onMove(item.id, -1)}
                        className="inline-flex size-6 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground disabled:cursor-default disabled:opacity-35"
                      >
                        <Icon name="arrowUp" size={13} />
                      </button>
                      <button
                        type="button"
                        disabled={busy || index === items.length - 1}
                        aria-label="向后移动"
                        title="向后移动"
                        onClick={() => onMove(item.id, 1)}
                        className="inline-flex size-6 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground disabled:cursor-default disabled:opacity-35"
                      >
                        <Icon name="arrowDown" size={13} />
                      </button>
                      <button
                        type="button"
                        disabled={busy || index === 0}
                        aria-label={t('agent.queuePromote')}
                        title={t('agent.queuePromote')}
                        onClick={() => onPromote(item.id)}
                        className="inline-flex size-6 cursor-pointer items-center justify-center rounded-sm text-timeline-accent transition-colors hover:bg-state-hover disabled:cursor-default disabled:opacity-35"
                      >
                        <Icon name="zap" size={13} />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        aria-label={t('agent.queueEdit')}
                        title={t('agent.queueEdit')}
                        onClick={() => {
                          setEditingId(item.id);
                          setEditingText(item.text);
                        }}
                        className="inline-flex size-6 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground disabled:cursor-default disabled:opacity-35"
                      >
                        <Icon name="edit" size={13} />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        aria-label={t('agent.queueRemove')}
                        title={t('agent.queueRemove')}
                        onClick={() => onRemove(item.id)}
                        className="inline-flex size-6 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-state-hover hover:text-destructive-text disabled:cursor-default disabled:opacity-35"
                      >
                        <Icon name="delete" size={13} />
                      </button>
                    </span>
                  </>
                )}
              </div>
              {item.images && item.images.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1.5 pl-7">
                  {item.images.map((img, i) => (
                    <img
                      key={`${img.name || 'img'}-${i}`}
                      src={`data:${img.mime};base64,${img.data}`}
                      alt={img.name || '图片附件'}
                      title={img.name}
                      className="h-12 w-16 rounded border border-border-seam object-cover"
                    />
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
