import { useEffect, useMemo, useRef } from 'react';
import { SyntaxCode } from './syntax-code';
import { cn, renderAnsiOutput } from './compat';
import type { ToolItem } from './types';

function commandOf(tool: ToolItem): string {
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

interface ParsedExec {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

function parseExecResult(result: string): ParsedExec | null {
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

export function CommandOutputBody({
  tool,
  embedded = false,
}: {
  tool: ToolItem;
  embedded?: boolean;
}) {
  const outputRef = useRef<HTMLDivElement>(null);
  const following = useRef(!tool.done);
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

  return (
    <div
      className={cn(
        !embedded && 'overflow-hidden rounded-lg border bg-card',
        !embedded && (tool.isError ? 'border-destructive' : 'border-border'),
      )}
    >
      {command && (
        <div className="border-b border-border-seam bg-surface-recessed px-3 py-2 font-mono text-xs text-foreground">
          <span className="mr-1.5 text-muted-foreground select-none">$</span>
          <SyntaxCode code={command} language="shell" />
        </div>
      )}
      <div
        ref={outputRef}
        onScroll={trackScroll}
        className="max-h-72 overflow-auto px-3 py-2.5 font-mono text-xs leading-5 text-foreground select-text"
      >
        {parsed ? (
          <div className="space-y-2">
            {stdoutHtml && (
              <div
                className="whitespace-pre-wrap break-words"
                dangerouslySetInnerHTML={{ __html: stdoutHtml }}
              />
            )}
            {stderrHtml && (
              <div
                className="rounded border border-surface-destructive-border bg-surface-destructive/60 p-2 whitespace-pre-wrap break-words text-destructive-text"
                dangerouslySetInnerHTML={{ __html: stderrHtml }}
              />
            )}
            {!stdoutHtml && !stderrHtml && (
              <div className="text-muted-foreground">（无输出）</div>
            )}
            {parsed.exitCode !== null && (
              <div
                className={cn(
                  'border-t border-border-seam pt-1.5 text-[11px] tabular-nums',
                  parsed.exitCode === 0 ? 'text-muted-foreground' : 'text-destructive-text',
                )}
              >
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
  );
}
