import { useState } from 'react';
import { Button, Icon } from '../../../components/ui';
import { CodeBlock } from './code-block';
import { cn } from './compat';
import { ToolIcon } from './tool-icon';
import type { ApprovalItem, Translator } from './types';

/* Inline approval card for dangerous tool calls, matching rdev's layout:
 * tool icon + name + summary, collapsible arguments, and allow actions. */
export function ApprovalCard({
  item,
  onDecide,
  t,
}: {
  item: ApprovalItem;
  onDecide?: (decision: 'approved' | 'always' | 'denied') => void;
  t: Translator;
}) {
  const [showArgs, setShowArgs] = useState(false);
  let prettyArgs = item.args;
  try {
    prettyArgs = JSON.stringify(JSON.parse(item.args), null, 2);
  } catch {
    /* keep raw */
  }
  const pending = item.state === 'pending';
  return (
    <div
      className={cn(
        'w-full min-w-0 rounded-xl border px-4 py-3 text-xs',
        pending
          ? 'border-border bg-surface-recessed'
          : item.state === 'denied'
            ? 'border-destructive'
            : 'border-success',
      )}
    >
      <div className="flex flex-wrap items-center gap-2 text-xs leading-5 text-muted-foreground">
        {pending && <span className="shrink-0 font-medium text-muted-foreground">待审批</span>}
        <ToolIcon name={item.name} className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="shrink-0 font-medium text-foreground">{item.name}</span>
        <span className="min-w-0 flex-1 basis-40 break-words font-medium text-foreground">
          {item.summary || (item.args || '').replace(/\s+/g, ' ').trim()}
        </span>
        {!pending && (
          <span
            className={cn(
              'shrink-0 text-xs font-medium',
              item.state === 'denied' ? 'text-destructive-text' : 'text-success-foreground',
            )}
          >
            {item.state === 'denied'
              ? t('agent.denied')
              : item.state === 'always'
                ? t('agent.alwaysApproved')
                : t('agent.approved')}
          </span>
        )}
      </div>
      <button
        type="button"
        onClick={() => setShowArgs((o) => !o)}
        aria-expanded={showArgs}
        className="mt-1 flex cursor-pointer items-center gap-1 text-2xs text-muted-foreground transition-colors hover:text-foreground"
      >
        <Icon
          name="chevronRight"
          className={cn(
            'size-3 shrink-0 text-subtle-foreground/60 transition-transform',
            showArgs && 'rotate-90',
          )}
        />
        {t('agent.toolArgs')}
      </button>
      {showArgs && (
        <CodeBlock className="mt-1 max-h-60 overflow-auto break-words whitespace-pre-wrap select-text">
          {prettyArgs}
        </CodeBlock>
      )}
      {pending && onDecide && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button kind="quiet" className="mr-auto" onClick={() => onDecide('denied')}>
            {t('agent.deny')}
          </Button>
          <Button kind="primary" onClick={() => onDecide('approved')}>
            {t('agent.approve')}
          </Button>
          <Button kind="secondary" onClick={() => onDecide('always')}>
            {t('agent.approveAlways')}
          </Button>
        </div>
      )}
    </div>
  );
}
