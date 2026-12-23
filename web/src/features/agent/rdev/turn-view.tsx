import { useState } from 'react';
import { Icon } from '../../../components/ui';
import { Markdown } from './markdown';
import { ThinkingBlock } from './thinking-block';
import { BundleRow, ToolRow } from './tool-row';
import { MessageActionBar } from './message-action-bar';
import { cn, copyText } from './compat';
import { formatDuration, groupTools } from './transcript-rows';
import type { Translator, TurnItem } from './types';

/* Assistant turn: copied from rdev/web/ui/components/agent/turn-view.tsx and
 * adapted to AuroraOps' ToolRow/BundleRow surface. */
export function TurnView({
  turn,
  active = false,
  dimmed = false,
  t,
  copied,
  onCopy,
  onAddToChat,
}: {
  turn: TurnItem;
  active?: boolean;
  dimmed?: boolean;
  t: Translator;
  copied?: boolean;
  onCopy?: (text: string) => void;
  onAddToChat?: (text: string) => void;
}) {
  const [localCopied, setLocalCopied] = useState(false);
  const groups = groupTools(turn.tools, active);
  const workedMs =
    turn.time !== undefined && turn.endedAt !== undefined
      ? Math.max(0, turn.endedAt - turn.time)
      : null;
  const isCopied = copied ?? localCopied;

  const handleCopy = (text: string) => {
    if (onCopy) {
      onCopy(text);
      return;
    }
    void copyText(text).then(() => {
      setLocalCopied(true);
      window.setTimeout(() => setLocalCopied(false), 1500);
    });
  };

  return (
    <div className="group/message flex max-w-full min-w-0 flex-col gap-1.5 self-start">
      {turn.reasoning && (
        <ThinkingBlock
          text={turn.reasoning}
          streaming={turn.streamingReasoning}
          startedAt={turn.reasoningStartedAt}
          endedAt={turn.reasoningEndedAt}
          t={t}
        />
      )}

      {workedMs !== null && workedMs > 1000 && (
        <div className="px-2 py-2 text-xs tabular-nums text-subtle-foreground">
          {t('agent.workedFor', { duration: formatDuration(workedMs) })}
        </div>
      )}

      {turn.text ? (
        <div
          className={cn(
            'w-full px-2 text-sm font-normal leading-relaxed',
            turn.streaming &&
              "after:ml-0.5 after:animate-pulse after:text-timeline-accent after:content-['▍']",
          )}
        >
          <Markdown text={turn.text} />
        </div>
      ) : turn.streaming ? (
        <div className="mt-4 flex min-h-7 items-center gap-2 px-2 text-sm text-muted-foreground">
          <Icon name="refresh" className="size-3.5 animate-spin motion-reduce:animate-none" />
          <span className="animate-shine">正在思考与调用工具...</span>
        </div>
      ) : null}

      {groups.length > 0 && (
        <div className="[--md-table-start-offset:0px] relative my-1 pl-3 pr-2 before:pointer-events-none before:absolute before:bottom-1 before:left-1.5 before:top-0 before:w-px before:bg-border-seam before:content-['']">
          {groups.map((g, idx) =>
            g.type === 'bundle' ? (
              <BundleRow key={`b-${idx}`} bundle={g.bundle} t={t} dimmed={dimmed} />
            ) : (
              <ToolRow
                key={g.tool.id || g.tool.name}
                tool={g.tool}
                t={t}
                dimmed={dimmed}
              />
            ),
          )}
        </div>
      )}

      {turn.text && !active && (
        <MessageActionBar
          align="start"
          text={turn.text}
          timestamp={turn.time}
          copied={isCopied}
          onCopy={handleCopy}
          onAddToChat={onAddToChat}
          t={t}
        />
      )}
    </div>
  );
}
