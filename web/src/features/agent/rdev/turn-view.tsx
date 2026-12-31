/* Assistant turn: collapsible thinking block, streamed markdown, bb-style
 * work rows (per-kind ToolRow / collapsed BundleRow via the pure groupTools
 * projection), clickable file chips, and the bb hover-revealed action bar.
 * Ported from rdev/web/ui/components/agent/turn-view.tsx. */
import { memo, useMemo, useState } from 'react';
import { Icon } from '../../../components/ui';
import { Markdown } from './markdown';
import { ThinkingBlock } from './thinking-block';
import { CommandBatchCard } from './command-batch-card';
import { parseExecResult, unwrapDeviceTool } from './command-output';
import { BundleRow, ToolRow } from './tool-row';
import { MessageActionBar } from './message-action-bar';
import { projectInlineThinking } from './inline-thinking';
import { cn, copyText } from './compat';
import { formatDuration, groupTools, workKindOf, type ToolGroup } from './transcript-rows';
import type { ToolItem, Translator, TurnItem } from './types';

type RenderToolGroup =
  | ToolGroup
  | { type: 'command-batch'; tools: ToolItem[]; defaultCollapsed: boolean };

function isCommandTool(originalTool: ToolItem): boolean {
  const { tool } = unwrapDeviceTool(originalTool);
  return workKindOf(tool.name) === 'command';
}

function isCommandFailed(originalTool: ToolItem): boolean {
  const { tool } = unwrapDeviceTool(originalTool);
  if (tool.isError) return true;
  const parsed = parseExecResult(tool.result);
  return parsed?.exitCode !== null && parsed?.exitCode !== undefined && parsed.exitCode !== 0;
}

function projectRenderGroups(groups: ToolGroup[], turnActive: boolean): RenderToolGroup[] {
  const out: RenderToolGroup[] = [];
  let cmdBuf: ToolItem[] = [];

  const flushCommands = () => {
    if (cmdBuf.length === 0) return;
    if (cmdBuf.length === 1) {
      out.push({ type: 'single', tool: cmdBuf[0] });
    } else {
      const allDone = cmdBuf.every((item) => item.done);
      const anyFailed = cmdBuf.some((item) => isCommandFailed(item));
      out.push({
        type: 'command-batch',
        tools: cmdBuf,
        defaultCollapsed: !turnActive && allDone && !anyFailed && cmdBuf.length >= 3,
      });
    }
    cmdBuf = [];
  };

  for (const g of groups) {
    if (g.type === 'bundle' && g.bundle.kind === 'command') {
      cmdBuf.push(...g.bundle.tools);
    } else if (g.type === 'single' && isCommandTool(g.tool)) {
      cmdBuf.push(g.tool);
    } else {
      flushCommands();
      out.push(g);
    }
  }
  flushCommands();
  return out;
}

export const TurnView = memo(function TurnView({
  turn,
  active = false,
  dimmed = false,
  t,
  copied,
  onCopy,
  onAddToChat,
  onCopyLink,
  onFork,
  onOpenFile,
}: {
  turn: TurnItem;
  active?: boolean;
  dimmed?: boolean;
  t: Translator;
  copied?: boolean;
  onCopy?: (text: string) => void;
  onAddToChat?: (text: string) => void;
  onCopyLink?: () => void;
  onFork?: () => void;
  /* Thread→panel linkage: preview tab for file-row clicks. */
  onOpenFile?: (path: string) => void;
}) {
  const [localCopied, setLocalCopied] = useState(false);
  const projected = useMemo(
    () => projectInlineThinking(turn.text, turn.streaming && active),
    [turn.text, turn.streaming, active],
  );
  /* Some OpenAI-compatible providers put reasoning tags in content instead of
   * the reasoning channel. Project them for display only. */
  const reasoning = [turn.reasoning, projected.reasoning === turn.reasoning.trim() ? '' : projected.reasoning]
    .filter(Boolean)
    .join('\n\n');
  const groups = useMemo(
    () => projectRenderGroups(groupTools(turn.tools, active), active),
    [turn.tools, active],
  );
  const onlyCommandBatches =
    groups.length > 0 && groups.every((g) => g.type === 'command-batch');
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
      {(reasoning || projected.thinking) && (
        <ThinkingBlock
          text={reasoning}
          streaming={turn.streamingReasoning || projected.thinking}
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

      {projected.text.trim() ? (
        <div
          className={cn(
            'w-full px-2 text-sm font-normal leading-relaxed',
            turn.streaming &&
              "after:ml-0.5 after:animate-pulse after:text-timeline-accent after:content-['▍']",
          )}
        >
          <Markdown text={projected.text} className="leading-relaxed" />
        </div>
      ) : turn.streaming && !reasoning ? (
        <div className="mt-4 flex min-h-7 items-center gap-2 px-2 text-sm text-muted-foreground">
          <Icon name="refresh" className="size-3.5 animate-spin motion-reduce:animate-none" />
          <span className="animate-shine">正在思考与调用工具...</span>
        </div>
      ) : null}

      {groups.length > 0 && (
        <div
          className={cn(
            '[--md-table-start-offset:0px] relative my-1 w-full',
            onlyCommandBatches
              ? 'px-2'
              : "pl-3 pr-2 before:pointer-events-none before:absolute before:bottom-1 before:left-1.5 before:top-0 before:w-px before:bg-border-seam before:content-['']",
          )}
        >
          {groups.map((g, idx) =>
            g.type === 'command-batch' ? (
              <CommandBatchCard
                key={`cb-${g.tools[0]?.id || idx}`}
                tools={g.tools}
                defaultCollapsed={g.defaultCollapsed}
                dimmed={dimmed}
              />
            ) : g.type === 'bundle' ? (
              <BundleRow
                key={`b-${idx}`}
                bundle={g.bundle}
                t={t}
                dimmed={dimmed}
                onOpenFile={onOpenFile}
              />
            ) : (
              <ToolRow
                key={g.tool.id || g.tool.name}
                tool={g.tool}
                t={t}
                dimmed={dimmed}
                onOpenFile={onOpenFile}
              />
            ),
          )}
        </div>
      )}

      {turn.files && turn.files.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {turn.files.map((file) => (
            <button
              key={file}
              type="button"
              title={file}
              onClick={() => onOpenFile?.(file)}
              className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-border bg-surface-recessed px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              <Icon name="fileEdit" className="size-3 shrink-0" />
              {file.split(/[\\/]/).pop()}
            </button>
          ))}
        </div>
      )}

      {(projected.text.trim() || turn.messageId) && !active && (
        <MessageActionBar
          align="start"
          text={projected.text}
          timestamp={turn.time}
          copied={isCopied}
          onCopy={handleCopy}
          onAddToChat={onAddToChat}
          onCopyLink={onCopyLink}
          onFork={onFork}
          t={t}
        />
      )}
    </div>
  );
});
