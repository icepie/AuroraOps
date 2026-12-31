/* Live child transcript for delegated subagent runs: collapsible card with
 * task, granted tools, reasoning, tool activity, streamed Markdown text and
 * result. Supports concurrent read-only subagent fanout summary. */
import { useState } from 'react';
import { Button, Icon, Input } from '../../../components/ui';
import { cn } from './compat';
import { Markdown } from './markdown';
import type { SubagentRun } from './stream-transitions';

function SubagentCard({
  run,
  onCancel,
  onSteer,
}: {
  run: SubagentRun;
  onCancel?: (id: string) => void;
  onSteer?: (id: string, message: string) => void;
}) {
  const [open, setOpen] = useState(!run.done);
  const [steer, setSteer] = useState('');
  const status = run.done ? (run.ok ? '已完成' : '失败') : '进行中';

  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      data-subagent-card={run.done ? (run.ok ? 'done' : 'error') : 'running'}
      className={cn(
        'overflow-hidden rounded-lg border bg-card text-xs transition-colors',
        !run.done
          ? 'border-timeline-accent/35 shadow-2xs'
          : run.ok
            ? 'border-border-seam'
            : 'border-destructive/40',
      )}
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 select-none hover:bg-state-hover/50">
        <Icon
          name="chevronRight"
          className={cn(
            'size-3.5 shrink-0 text-subtle-foreground transition-transform',
            open && 'rotate-90',
          )}
        />
        {!run.done ? (
          <span
            aria-hidden="true"
            className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-timeline-accent border-r-transparent"
          />
        ) : run.ok ? (
          <Icon name="circleCheck" className="size-3.5 shrink-0 text-success" />
        ) : (
          <Icon name="circleX" className="size-3.5 shrink-0 text-destructive-text" />
        )}
        <span className="min-w-0 flex-1 truncate font-medium text-foreground" title={run.task}>
          子任务：{run.task}
        </span>
        {run.activities.length > 0 && (
          <span className="shrink-0 rounded bg-surface-recessed px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-muted-foreground">
            {run.activities.length} 步
          </span>
        )}
        <span
          className={cn(
            'shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium',
            run.done
              ? run.ok
                ? 'bg-success/12 text-success-foreground'
                : 'bg-destructive/12 text-destructive-text'
              : 'bg-timeline-accent/12 text-timeline-accent',
          )}
        >
          {status}
        </span>
      </summary>

      <div className="flex flex-col gap-2 border-t border-border-seam/70 bg-surface-recessed/35 px-3 py-2.5">
        {run.tools.length > 0 && (
          <div className="flex flex-wrap items-center gap-1">
            <span className="mr-0.5 text-[11px] text-subtle-foreground">工具：</span>
            {run.tools.map((toolName) => (
              <span
                key={toolName}
                className="rounded border border-border-seam/70 bg-card px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
              >
                {toolName}
              </span>
            ))}
          </div>
        )}

        {run.reasoning && (
          <div className="max-h-36 overflow-auto rounded border-l-2 border-border-seam bg-card/60 px-2.5 py-1.5 text-[11px] leading-relaxed whitespace-pre-wrap break-words text-muted-foreground">
            {run.reasoning}
          </div>
        )}

        {run.activities.length > 0 && (
          <ul className="flex flex-col gap-1 rounded-md border border-border-seam/60 bg-card px-2.5 py-1.5">
            {run.activities.map((activity, i) => (
              <li
                key={`${activity.toolId ?? activity.name ?? 'tool'}-${i}`}
                className="flex items-center gap-2 text-[11px] text-muted-foreground"
              >
                {!activity.done ? (
                  <span
                    aria-hidden="true"
                    className="size-2.5 shrink-0 animate-spin rounded-full border-[1.5px] border-timeline-accent border-r-transparent"
                  />
                ) : activity.isError ? (
                  <Icon name="circleX" className="size-3 shrink-0 text-destructive-text" />
                ) : (
                  <Icon name="check" className="size-3 shrink-0 text-success" />
                )}
                <span className="shrink-0 font-mono text-[11px] text-foreground/90">
                  {activity.name}
                </span>
                {activity.summary && (
                  <span className="min-w-0 flex-1 truncate text-subtle-foreground">
                    {activity.summary}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}

        {run.text && (
          <div className="max-h-72 overflow-auto rounded-md border border-border-seam/60 bg-card px-3 py-2">
            <Markdown text={run.text} className="text-xs leading-relaxed" />
          </div>
        )}

        {run.done && run.error && (
          <pre className="rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 font-mono text-[11px] whitespace-pre-wrap break-words text-destructive-text">
            {run.error}
          </pre>
        )}

        {run.done && run.ok && run.result && run.result !== run.text && (
          <div className="rounded-md border border-border-seam/60 bg-card px-3 py-2">
            <div className="mb-1 text-[10px] font-medium text-subtle-foreground">最终结果</div>
            <Markdown text={run.result} className="text-xs leading-relaxed" />
          </div>
        )}

        {!run.done && (onCancel || onSteer) && (
          <div className="flex flex-wrap items-center gap-1.5 border-t border-border-seam/70 pt-2">
            {onSteer && (
              <>
                <Input
                  value={steer}
                  aria-label="给子任务补充引导"
                  placeholder="给子任务补充引导..."
                  className="h-7 min-w-0 flex-1 bg-card text-xs"
                  onChange={(e) => setSteer(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                    e.preventDefault();
                    const text = steer.trim();
                    if (!text) return;
                    onSteer(run.id, text);
                    setSteer('');
                  }}
                />
                <Button
                  kind="secondary"
                  className="h-7 px-2.5 text-2xs"
                  disabled={!steer.trim()}
                  onClick={() => {
                    const text = steer.trim();
                    if (!text) return;
                    onSteer(run.id, text);
                    setSteer('');
                  }}
                >
                  引导
                </Button>
              </>
            )}
            {onCancel && (
              <Button
                kind="quiet"
                className="h-7 px-2 text-2xs text-destructive-text hover:bg-destructive/10"
                onClick={() => onCancel(run.id)}
              >
                取消子任务
              </Button>
            )}
          </div>
        )}
      </div>
    </details>
  );
}

export function ChildTranscript({
  runs,
  onCancel,
  onSteer,
}: {
  runs: SubagentRun[];
  onCancel?: (id: string) => void;
  onSteer?: (id: string, message: string) => void;
}) {
  if (runs.length === 0) return null;
  const runningCount = runs.filter((r) => !r.done).length;
  const doneCount = runs.length - runningCount;

  return (
    <div className="flex flex-col gap-2" data-subagent-group="">
      {runs.length > 1 && (
        <div className="flex items-center justify-between px-1 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <Icon name="layers" className="size-3.5 text-timeline-accent" />
            <span>子代理委派（共 {runs.length} 项）</span>
          </span>
          <span className="font-mono text-[11px] tabular-nums text-subtle-foreground">
            {runningCount > 0 ? `${runningCount} 运行中 · ` : ''}
            {doneCount} 已结束
          </span>
        </div>
      )}
      {runs.map((run) => (
        <SubagentCard key={run.id} run={run} onCancel={onCancel} onSteer={onSteer} />
      ))}
    </div>
  );
}
