/* Live child transcript for delegated subagent runs: collapsible card with
 * task, granted tools, reasoning, tool activity, streamed text and result.
 * Adapted from rdev's child-transcript.tsx (live preview instead of paged
 * durable records, since AuroraOps subagents run within the parent turn). */
import { useState } from 'react';
import { Button, Icon, Input } from '../../../components/ui';
import { cn } from './compat';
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
      className="rounded-lg border border-border bg-card px-3 py-2 text-xs"
    >
      <summary className="flex cursor-pointer list-none items-center gap-1.5 text-muted-foreground">
        <Icon name="brain" className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate" title={run.task}>
          子任务：{run.task}
        </span>
        <span
          className={cn(
            'shrink-0 text-2xs',
            run.done
              ? run.ok
                ? 'text-success-foreground'
                : 'text-destructive-text'
              : 'text-warning-text',
          )}
        >
          {status}
        </span>
      </summary>
      <div className="mt-2 flex flex-col gap-1.5">
        {run.tools.length > 0 && (
          <div className="text-2xs text-subtle-foreground">工具：{run.tools.join(', ')}</div>
        )}
        {run.reasoning && (
          <pre className="max-h-40 overflow-auto font-sans text-2xs leading-relaxed whitespace-pre-wrap break-words text-muted-foreground">
            {run.reasoning}
          </pre>
        )}
        {run.activities.length > 0 && (
          <ul className="flex flex-col gap-0.5">
            {run.activities.map((activity, i) => (
              <li
                key={`${activity.toolId ?? activity.name ?? 'tool'}-${i}`}
                className="flex items-center gap-1.5 text-2xs text-muted-foreground"
              >
                <span
                  className={cn(
                    'w-3 shrink-0 text-center',
                    activity.done && activity.isError && 'text-destructive-text',
                  )}
                >
                  {activity.done ? (activity.isError ? '✗' : '✓') : '…'}
                </span>
                <span className="min-w-0 flex-1 truncate">
                  {activity.name}
                  {activity.summary ? ` · ${activity.summary}` : ''}
                </span>
              </li>
            ))}
          </ul>
        )}
        {run.text && (
          <pre className="max-h-60 overflow-auto font-sans text-xs leading-relaxed whitespace-pre-wrap break-words text-foreground">
            {run.text}
          </pre>
        )}
        {run.done && run.error && (
          <pre className="whitespace-pre-wrap break-words text-2xs text-destructive-text">
            {run.error}
          </pre>
        )}
        {run.done && run.ok && run.result && run.result !== run.text && (
          <div className="border-t border-border-seam pt-1.5 text-2xs text-muted-foreground">
            结果：{run.result}
          </div>
        )}
        {!run.done && (onCancel || onSteer) && (
          <div className="mt-1 flex flex-wrap items-center gap-1.5 border-t border-border-seam pt-2">
            {onSteer && (
              <>
                <Input
                  value={steer}
                  aria-label="给子任务补充引导"
                  placeholder="给子任务补充引导..."
                  className="h-6 min-w-0 flex-1 text-2xs"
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
                  className="h-6 px-2 text-2xs"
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
                className="h-6 px-2 text-2xs"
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
  return (
    <div className="flex flex-col gap-1.5">
      {runs.map((run) => (
        <SubagentCard key={run.id} run={run} onCancel={onCancel} onSteer={onSteer} />
      ))}
    </div>
  );
}
