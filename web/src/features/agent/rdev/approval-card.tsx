import { Button } from '../../../components/ui';
import { CodeBlock } from './code-block';
import type { ApprovalItem, Translator } from './types';

export function ApprovalCard({
  item,
  onDecide,
  t,
}: {
  item: ApprovalItem;
  onDecide?: (decision: 'approved' | 'always' | 'denied') => void;
  t: Translator;
}) {
  return (
    <div className="rounded-lg border border-warning-text/40 bg-card p-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="font-semibold text-foreground">
          需要确认操作 · <span className="font-mono">{item.name}</span>
        </div>
        {item.state !== 'pending' && (
          <span className="text-muted-foreground">
            {item.state === 'denied' ? t('agent.denied') : t('agent.approved')}
          </span>
        )}
      </div>
      {item.summary && <div className="mt-1 text-muted-foreground">{item.summary}</div>}
      {item.args && (
        <div className="mt-2">
          <CodeBlock language="json">{item.args}</CodeBlock>
        </div>
      )}
      {item.state === 'pending' && onDecide && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <Button kind="primary" onClick={() => onDecide('approved')}>
            {t('agent.approve')}
          </Button>
          <Button kind="secondary" onClick={() => onDecide('always')}>
            {t('agent.approveAlways')}
          </Button>
          <Button kind="destructive" onClick={() => onDecide('denied')}>
            {t('agent.deny')}
          </Button>
        </div>
      )}
    </div>
  );
}
