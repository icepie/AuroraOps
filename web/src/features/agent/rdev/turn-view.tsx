import { useState } from 'react';
import { Markdown } from './markdown';
import { ThinkingBlock } from './thinking-block';
import { BundleRow, ToolRow } from './tool-row';
import { MessageActionBar } from './message-action-bar';
import { copyText } from './compat';
import { formatDuration, groupTools } from './transcript-rows';
import type { Translator, TurnItem } from './types';

export function TurnView({
  turn,
  t,
  onAddToChat,
}: {
  turn: TurnItem;
  t: Translator;
  onAddToChat?: (text: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const groups = groupTools(turn.tools, turn.streaming);
  const workedMs =
    turn.time !== undefined && turn.endedAt !== undefined
      ? Math.max(0, turn.endedAt - turn.time)
      : null;

  const handleCopy = (text: string) => {
    void copyText(text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className="group/message space-y-2">
      {turn.reasoning && (
        <ThinkingBlock
          text={turn.reasoning}
          streaming={turn.streamingReasoning}
          startedAt={turn.reasoningStartedAt}
          endedAt={turn.reasoningEndedAt}
          t={t}
        />
      )}

      {groups.length > 0 && (
        <div className="space-y-1">
          {groups.map((g, idx) =>
            g.type === 'bundle' ? (
              <BundleRow key={`b-${idx}`} bundle={g.bundle} t={t} />
            ) : (
              <ToolRow key={g.tool.id} tool={g.tool} t={t} />
            ),
          )}
        </div>
      )}

      {turn.text ? (
        <div className="px-1">
          <Markdown text={turn.text} />
          {!turn.streaming && (
            <div className="mt-1 flex items-center justify-between gap-2">
              {workedMs !== null && workedMs > 1000 ? (
                <span className="text-[11px] tabular-nums text-muted-foreground">
                  {t('agent.workedFor', { duration: formatDuration(workedMs) })}
                </span>
              ) : (
                <span />
              )}
              <MessageActionBar
                align="start"
                text={turn.text}
                timestamp={turn.time}
                copied={copied}
                onCopy={handleCopy}
                onAddToChat={onAddToChat}
                t={t}
              />
            </div>
          )}
        </div>
      ) : turn.streaming ? (
        <div className="flex items-center gap-2 px-1 py-1 text-xs text-muted-foreground">
          <span className="inline-block size-2 animate-pulse rounded-full bg-emerald-500" />
          <span className="animate-shine">正在思考与调用工具...</span>
        </div>
      ) : null}
    </div>
  );
}
