import { useState } from 'react';
import { Button, Input } from '../../../components/ui';
import type { AskItem, Translator } from './types';

export function AskCard({
  item,
  onAnswer,
  t,
}: {
  item: AskItem;
  onAnswer?: (answer: string) => void;
  t: Translator;
}) {
  const [custom, setCustom] = useState('');
  const answered = item.answer !== null;

  return (
    <div className="rounded-lg border border-border bg-card p-3 text-xs">
      <div className="font-medium text-foreground">{item.question}</div>
      {answered ? (
        <div className="mt-2 text-muted-foreground">
          已回复：<span className="text-foreground">{item.answer || '已跳过'}</span>
        </div>
      ) : (
        <div className="mt-2.5 space-y-2">
          {item.options.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {item.options.map((opt) => (
                <Button key={opt.label} kind="secondary" onClick={() => onAnswer?.(opt.label)}>
                  {opt.label}
                </Button>
              ))}
            </div>
          )}
          <div className="flex items-center gap-2">
            <Input
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              placeholder="输入自定义回答..."
              className="h-8 text-xs"
            />
            <Button
              kind="primary"
              disabled={!custom.trim()}
              onClick={() => onAnswer?.(custom.trim())}
            >
              {t('agent.submit')}
            </Button>
            <Button kind="quiet" onClick={() => onAnswer?.('')}>
              {t('agent.dismiss')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
