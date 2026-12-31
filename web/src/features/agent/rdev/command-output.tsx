import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../../../components/ui';
import { SyntaxCode } from './syntax-code';
import { cn, copyText, renderAnsiOutput } from './compat';
import type { ToolItem } from './types';

export function unwrapDeviceTool(originalTool: ToolItem): {
  tool: ToolItem;
  device: string | null;
} {
  if (originalTool.name !== 'device_tool') {
    return { tool: originalTool, device: null };
  }
  try {
    const parsed: unknown = JSON.parse(originalTool.args);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const remote = parsed as Record<string, unknown>;
      const remoteArgs = remote.arguments;
      if (
        typeof remote.device === 'string' &&
        typeof remote.tool === 'string' &&
        remoteArgs !== null &&
        typeof remoteArgs === 'object' &&
        !Array.isArray(remoteArgs)
      ) {
        return {
          tool: {
            ...originalTool,
            name: remote.tool,
            args: JSON.stringify(remoteArgs),
          },
          device: remote.device,
        };
      }
    }
  } catch {
    /* ignore */
  }
  return { tool: originalTool, device: null };
}

export function commandOf(tool: ToolItem): string {
  try {
    const parsed: unknown = JSON.parse(tool.args);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const cmd = (parsed as Record<string, unknown>).command;
      if (typeof cmd === 'string') return cmd;
    }
  } catch {
    /* ignore */
  }
  return '';
}

export interface ParsedExec {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

export function parseExecResult(result: string): ParsedExec | null {
  const norm = result.replace(/\r\n/g, '\n');
  const m = /^exit_code:\s*(-?\d+)\n([\s\S]*)$/.exec(norm);
  if (!m) return null;
  const exitCode = Number(m[1]);
  const rest = m[2];
  const stdoutIdx = rest.indexOf('stdout:\n');
  const stderrIdx = rest.indexOf('stderr:\n');
  let stdout = '';
  let stderr = '';
  if (stdoutIdx >= 0 && stderrIdx > stdoutIdx) {
    stdout = rest.slice(stdoutIdx + 8, stderrIdx).trimEnd();
    stderr = rest.slice(stderrIdx + 8).trimEnd();
  } else if (stdoutIdx >= 0) {
    stdout = rest.slice(stdoutIdx + 8).trimEnd();
  } else if (stderrIdx >= 0) {
    stderr = rest.slice(stderrIdx + 8).trimEnd();
  } else {
    stdout = rest.trimEnd();
  }
  return { exitCode, stdout, stderr };
}

export function isLongOrMultilineCommand(command: string): boolean {
  return command.includes('\n') || command.trim().length > 72;
}

export function CommandOutputBody({
  tool,
  embedded = false,
  hideCommandHeader = false,
}: {
  tool: ToolItem;
  embedded?: boolean;
  hideCommandHeader?: boolean;
}) {
  const outputRef = useRef<HTMLDivElement>(null);
  const following = useRef(!tool.done);
  const [copiedOutput, setCopiedOutput] = useState(false);

  useEffect(() => {
    const node = outputRef.current;
    if (node && following.current) node.scrollTop = node.scrollHeight;
  }, [tool.result]);

  const trackScroll = () => {
    const node = outputRef.current;
    if (node) following.current = node.scrollHeight - node.clientHeight - node.scrollTop < 24;
  };

  const command = commandOf(tool);
  const parsed = useMemo(() => parseExecResult(tool.result), [tool.result]);
  const stdoutHtml = useMemo(
    () => (parsed?.stdout ? renderAnsiOutput(parsed.stdout) : null),
    [parsed],
  );
  const stderrHtml = useMemo(
    () => (parsed?.stderr ? renderAnsiOutput(parsed.stderr) : null),
    [parsed],
  );
  const rawHtml = useMemo(
    () => (!parsed && tool.result ? renderAnsiOutput(tool.result) : null),
    [parsed, tool.result],
  );

  const plainOutput = useMemo(() => {
    if (parsed) return [parsed.stdout, parsed.stderr].filter(Boolean).join('\n');
    return tool.result || '';
  }, [parsed, tool.result]);

  const showHeader = Boolean(command) && !hideCommandHeader;

  const handleCopyOutput = () => {
    if (!plainOutput) return;
    void copyText(plainOutput).then(() => {
      setCopiedOutput(true);
      window.setTimeout(() => setCopiedOutput(false), 1400);
    });
  };

  return (
    <div
      className={cn(
        !embedded && 'overflow-hidden rounded-lg border bg-card',
        !embedded &&
          (tool.isError ? 'border-surface-destructive-border' : 'border-border-seam'),
      )}
    >
      {showHeader && (
        <div className="flex items-start gap-2 border-b border-border-seam/70 bg-surface-recessed/70 px-3 py-1.5 font-mono text-xs text-foreground">
          <span className="mt-px select-none text-muted-foreground">$</span>
          <div className="min-w-0 flex-1 overflow-x-auto whitespace-pre-wrap break-all leading-5">
            <SyntaxCode code={command} language="shell" />
          </div>
        </div>
      )}
      <div className="group/output relative">
        {plainOutput && (
          <button
            type="button"
            onClick={handleCopyOutput}
            title={copiedOutput ? '已复制输出' : '复制输出'}
            aria-label={copiedOutput ? '已复制输出' : '复制输出'}
            className={cn(
              'absolute right-2 top-2 z-10 inline-flex size-6 cursor-pointer items-center justify-center rounded-md border border-border-seam bg-card/90 text-muted-foreground shadow-2xs backdrop-blur-xs transition-opacity hover:text-foreground',
              copiedOutput ? 'opacity-100 text-success-foreground' : 'opacity-0 group-hover/output:opacity-100 focus-visible:opacity-100',
            )}
          >
            <Icon name={copiedOutput ? 'check' : 'copy'} className="size-3" />
          </button>
        )}
        <div
          ref={outputRef}
          onScroll={trackScroll}
          className={cn(
            'max-h-64 overflow-auto font-mono text-xs leading-5 text-foreground select-text',
            embedded ? 'px-3 py-2' : 'px-3 py-2.5',
          )}
        >
          {parsed ? (
            <div className="space-y-1.5">
              {stdoutHtml && (
                <div
                  className="whitespace-pre-wrap break-words"
                  dangerouslySetInnerHTML={{ __html: stdoutHtml }}
                />
              )}
              {stderrHtml && (
                <div
                  className="rounded-md border border-surface-destructive-border/70 bg-destructive/[0.06] px-2.5 py-1.5 whitespace-pre-wrap break-words text-destructive-text"
                  dangerouslySetInnerHTML={{ __html: stderrHtml }}
                />
              )}
              {!stdoutHtml && !stderrHtml && (
                <div className="text-muted-foreground">（无输出）</div>
              )}
              {parsed.exitCode !== null && parsed.exitCode !== 0 && !embedded && (
                <div className="flex items-center justify-end pt-0.5 text-[11px] tabular-nums text-destructive-text">
                  exit code {parsed.exitCode}
                </div>
              )}
            </div>
          ) : rawHtml ? (
            <div
              className="whitespace-pre-wrap break-words"
              dangerouslySetInnerHTML={{ __html: rawHtml }}
            />
          ) : (
            <div className="text-muted-foreground">{tool.done ? '（无输出）' : '正在执行…'}</div>
          )}
        </div>
      </div>
    </div>
  );
}
