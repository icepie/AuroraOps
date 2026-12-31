import { useMemo, useState } from 'react';
import { Icon } from '../../../components/ui';
import {
  CommandOutputBody,
  commandOf,
  isLongOrMultilineCommand,
  parseExecResult,
  unwrapDeviceTool,
} from './command-output';
import { DisclosureBody } from './disclosure-body';
import { cn, copyText } from './compat';
import { formatDuration, rowTarget, toolDurationMs } from './transcript-rows';
import type { ToolItem } from './types';

function CommandBatchRow({ tool: originalTool }: { tool: ToolItem }) {
  const { tool, device } = useMemo(() => unwrapDeviceTool(originalTool), [originalTool]);
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const [copied, setCopied] = useState(false);

  const running = !tool.done;
  const open = userOpen ?? running;
  const command = commandOf(tool);
  const displayCmd = (command || rowTarget(tool)).replace(/\s+/g, ' ').trim();
  const parsed = useMemo(() => parseExecResult(tool.result), [tool.result]);
  const durationMs = toolDurationMs(tool);
  const exitCode = parsed?.exitCode ?? null;
  const failed = tool.isError || (exitCode !== null && exitCode !== 0);
  const showCommandHeader = Boolean(command) && isLongOrMultilineCommand(command);

  const handleCopyCommand = (e: React.MouseEvent) => {
    e.stopPropagation();
    const text = command || displayCmd;
    if (!text) return;
    void copyText(text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    });
  };

  return (
    <div className="min-w-0">
      <div
        className={cn(
          'group/cmd flex w-full min-w-0 items-center gap-2 px-3 py-1.5 text-left transition-colors',
          failed
            ? 'bg-destructive/[0.03] hover:bg-destructive/[0.06]'
            : 'hover:bg-surface-recessed/60',
        )}
      >
        <button
          type="button"
          onClick={() => setUserOpen(!open)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left focus-visible:outline-none"
        >
          {running ? (
            <Icon
              name="spinner"
              className="size-3.5 shrink-0 animate-spin text-primary motion-reduce:animate-none"
            />
          ) : failed ? (
            <Icon name="circleX" className="size-3.5 shrink-0 text-destructive-text" />
          ) : (
            <Icon name="circleCheck" className="size-3.5 shrink-0 text-success-foreground/85" />
          )}
          <span className="shrink-0 select-none font-mono text-[11px] text-muted-foreground/65">
            $
          </span>
          <span
            title={command || displayCmd}
            className={cn(
              'min-w-0 flex-1 truncate font-mono text-xs leading-5',
              failed ? 'text-foreground font-medium' : 'text-foreground/85',
            )}
          >
            {displayCmd}
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-1.5">
          {device && (
            <span
              className="max-w-24 truncate rounded bg-surface-recessed px-1.5 py-0.5 text-[10px] text-muted-foreground"
              title={device}
            >
              {device}
            </span>
          )}
          {exitCode !== null && exitCode !== 0 && (
            <span className="rounded bg-destructive/10 px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums text-destructive-text">
              exit {exitCode}
            </span>
          )}
          {durationMs !== null && durationMs > 1000 && (
            <span className="text-[11px] tabular-nums text-muted-foreground">
              {formatDuration(durationMs)}
            </span>
          )}
          <button
            type="button"
            onClick={handleCopyCommand}
            title={copied ? '已复制命令' : '复制命令'}
            aria-label={copied ? '已复制命令' : '复制命令'}
            className={cn(
              'inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground transition-opacity hover:bg-surface-recessed hover:text-foreground',
              copied ? 'opacity-100 text-success-foreground' : 'opacity-0 group-hover/cmd:opacity-100 focus-visible:opacity-100',
            )}
          >
            <Icon name={copied ? 'check' : 'copy'} className="size-3" />
          </button>
          <button
            type="button"
            onClick={() => setUserOpen(!open)}
            aria-expanded={open}
            aria-label={open ? '收起命令输出' : '展开命令输出'}
            className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground/70 hover:text-foreground"
          >
            <Icon
              name="chevronRight"
              className={cn(
                'size-3 transition-transform duration-150 ease-out',
                open && 'rotate-90',
              )}
            />
          </button>
        </div>
      </div>

      <DisclosureBody open={open}>
        <div className="border-t border-border-seam/50 bg-surface-recessed/40">
          <CommandOutputBody
            tool={tool}
            embedded
            hideCommandHeader={!showCommandHeader}
          />
        </div>
      </DisclosureBody>
    </div>
  );
}

export function CommandBatchCard({
  tools,
  defaultCollapsed = false,
  dimmed = false,
}: {
  tools: ToolItem[];
  defaultCollapsed?: boolean;
  dimmed?: boolean;
}) {
  const [open, setOpen] = useState(!defaultCollapsed);

  const summary = useMemo(() => {
    let failedCount = 0;
    let runningCount = 0;
    let totalDuration = 0;
    for (const original of tools) {
      const { tool } = unwrapDeviceTool(original);
      if (!tool.done) runningCount++;
      else {
        const parsed = parseExecResult(tool.result);
        if (tool.isError || (parsed?.exitCode !== null && parsed?.exitCode !== undefined && parsed.exitCode !== 0)) {
          failedCount++;
        }
      }
      const d = toolDurationMs(tool);
      if (d !== null) totalDuration += d;
    }
    const firstCmd = (() => {
      const { tool } = unwrapDeviceTool(tools[0]);
      return (commandOf(tool) || rowTarget(tool)).replace(/\s+/g, ' ').trim();
    })();
    return {
      total: tools.length,
      failedCount,
      runningCount,
      passedCount: tools.length - failedCount - runningCount,
      totalDuration,
      firstCmd,
    };
  }, [tools]);

  const titleText =
    summary.runningCount > 0
      ? `正在执行命令 (${summary.total - summary.runningCount}/${summary.total})`
      : `已执行 ${summary.total} 条命令`;

  return (
    <div
      data-command-batch=""
      className={cn(
        'my-1 w-full overflow-hidden rounded-xl border bg-card/80 shadow-2xs transition-opacity',
        summary.failedCount > 0 ? 'border-surface-destructive-border/75' : 'border-border-seam',
        dimmed && !open && 'opacity-75 hover:opacity-100',
      )}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full min-w-0 cursor-pointer items-center gap-2 bg-surface-recessed/45 px-3 py-2 text-left transition-colors hover:bg-surface-recessed/80 focus-visible:outline-none"
      >
        {summary.runningCount > 0 ? (
          <Icon
            name="spinner"
            className="size-3.5 shrink-0 animate-spin text-primary motion-reduce:animate-none"
          />
        ) : (
          <Icon
            name="terminal"
            className={cn(
              'size-3.5 shrink-0',
              summary.failedCount > 0 ? 'text-destructive-text' : 'text-muted-foreground',
            )}
          />
        )}
        <span className="shrink-0 text-xs font-medium text-foreground">{titleText}</span>

        {!open && summary.firstCmd && (
          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground/80">
            $ {summary.firstCmd}
            {summary.total > 1 ? ` · 等 ${summary.total} 项` : ''}
          </span>
        )}
        {open && <span className="min-w-0 flex-1" />}

        <div className="flex shrink-0 items-center gap-1.5">
          {summary.failedCount > 0 ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-destructive/10 px-2 py-0.5 text-[11px] font-medium tabular-nums text-destructive-text">
              {summary.failedCount} 失败
            </span>
          ) : summary.runningCount === 0 ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-surface-recessed px-2 py-0.5 text-[11px] tabular-nums text-success-foreground">
              全部通过
            </span>
          ) : null}

          {summary.totalDuration > 1000 && (
            <span className="text-[11px] tabular-nums text-muted-foreground">
              {formatDuration(summary.totalDuration)}
            </span>
          )}

          <Icon
            name="chevronRight"
            className={cn(
              'size-3.5 text-muted-foreground transition-transform duration-150 ease-out',
              open && 'rotate-90',
            )}
          />
        </div>
      </button>

      <DisclosureBody open={open}>
        <div className="divide-y divide-border-seam/60 border-t border-border-seam/60">
          {tools.map((tool) => (
            <CommandBatchRow key={tool.id || `${tool.name}-${tool.args}`} tool={tool} />
          ))}
        </div>
      </DisclosureBody>
    </div>
  );
}
