/* Pure stream-event transitions for the live assistant turn. Extracted from
 * AgentWorkspacePage so the state machine can be unit-tested like rdev's
 * thread-sink reducers. */
import type { AgentStreamEvent } from '../../../api/agent';
import type { ApprovalItem, AskItem, TodoItem, ToolItem, TurnItem } from './types';
import type { AgentQueueItem, AgentSubagentRecord } from '../../../api/agent';

export function createLiveTurn(key: number, time: number): TurnItem {
  return {
    kind: 'turn',
    key,
    text: '',
    reasoning: '',
    streaming: true,
    streamingReasoning: false,
    tools: [],
    time,
  };
}

export function applyTurnEvent(
  prev: TurnItem | null,
  ev: AgentStreamEvent,
  now: number,
): TurnItem | null {
  if (!prev) return prev;
  switch (ev.type) {
    case 'reasoning':
      return {
        ...prev,
        reasoning: prev.reasoning + (ev.delta || ''),
        streamingReasoning: true,
        reasoningStartedAt: prev.reasoningStartedAt ?? now,
      };
    case 'text_delta':
      return {
        ...prev,
        text: prev.text + (ev.delta || ''),
        streamingReasoning: false,
        reasoningEndedAt:
          prev.reasoningStartedAt && !prev.reasoningEndedAt ? now : prev.reasoningEndedAt,
      };
    case 'tool_start': {
      const nextTool: ToolItem = {
        id: ev.id,
        name: ev.name,
        args: ev.args || '{}',
        summary: ev.summary || '',
        result: '',
        diff: '',
        done: false,
        isError: false,
        startedAt: now,
      };
      return {
        ...prev,
        streamingReasoning: false,
        reasoningEndedAt:
          prev.reasoningStartedAt && !prev.reasoningEndedAt ? now : prev.reasoningEndedAt,
        tools: [...prev.tools, nextTool],
      };
    }
    case 'tool_end':
      return {
        ...prev,
        tools: prev.tools.map((item) =>
          item.id === ev.id
            ? {
                ...item,
                result: ev.result,
                diff: ev.diff || item.diff,
                isError: Boolean(ev.isError),
                done: true,
                doneAt: now,
              }
            : item,
        ),
      };
    case 'done':
      return {
        ...prev,
        usage: ev.usage ?? prev.usage,
        streaming: false,
        streamingReasoning: false,
        endedAt: now,
      };
    default:
      return prev;
  }
}

export function applyTodosEvent(prev: TodoItem[], ev: AgentStreamEvent): TodoItem[] {
  return ev.type === 'todo' && Array.isArray(ev.todos) ? ev.todos : prev;
}

export function applyUserMessageEvent(prev: string | null, ev: AgentStreamEvent): string | null {
  return ev.type === 'user_message' ? ev.text || '' : prev;
}

export function applyQueueEvent(prev: AgentQueueItem[], ev: AgentStreamEvent): AgentQueueItem[] {
  return ev.type === 'queue' && Array.isArray(ev.items) ? ev.items : prev;
}

export function applyApprovalEvent(
  prev: ApprovalItem[],
  ev: AgentStreamEvent,
  now: number,
): ApprovalItem[] {
  if (ev.type === 'approval_request') {
    if (prev.some((a) => a.id === ev.id)) return prev;
    return [
      ...prev,
      {
        kind: 'approval',
        key: now,
        id: ev.id,
        name: ev.name,
        args: ev.args || '{}',
        summary: ev.summary || '',
        state: 'pending',
      },
    ];
  }
  if (ev.type === 'approval_resolved') {
    const next = prev.filter((a) => a.id !== ev.id);
    return next.length === prev.length ? prev : next;
  }
  return prev;
}

export function applyAskEvent(prev: AskItem[], ev: AgentStreamEvent, now: number): AskItem[] {
  if (ev.type === 'ask_request') {
    if (prev.some((a) => a.id === ev.id)) return prev;
    return [
      ...prev,
      {
        kind: 'ask',
        key: now,
        id: ev.id,
        question: ev.question,
        options: ev.options ?? [],
        answer: null,
      },
    ];
  }
  if (ev.type === 'ask_resolved') {
    const next = prev.filter((a) => a.id !== ev.id);
    return next.length === prev.length ? prev : next;
  }
  return prev;
}

export interface SubagentActivity {
  toolId?: string;
  name?: string;
  summary?: string;
  result?: string;
  done: boolean;
  isError?: boolean;
}

export interface SubagentRun {
  id: string;
  task: string;
  tools: string[];
  text: string;
  reasoning: string;
  activities: SubagentActivity[];
  done: boolean;
  ok?: boolean;
  result?: string;
  error?: string;
}

export function applySubagentEvent(prev: SubagentRun[], ev: AgentStreamEvent): SubagentRun[] {
  if (ev.type === 'subagent_start') {
    if (prev.some((run) => run.id === ev.id)) return prev;
    return [
      ...prev,
      {
        id: ev.id,
        task: ev.task || '',
        tools: ev.tools ?? [],
        text: '',
        reasoning: '',
        activities: [],
        done: false,
      },
    ];
  }
  if (ev.type === 'subagent_update') {
    const index = prev.findIndex((run) => run.id === ev.id);
    if (index < 0) return prev;
    const run = prev[index];
    let next: SubagentRun;
    if (ev.kind === 'text') {
      next = { ...run, text: run.text + (ev.delta || '') };
    } else if (ev.kind === 'reasoning') {
      next = { ...run, reasoning: run.reasoning + (ev.delta || '') };
    } else if (ev.kind === 'tool_start') {
      next = {
        ...run,
        activities: [
          ...run.activities,
          {
            toolId: ev.toolId,
            name: ev.name,
            summary: ev.summary || '',
            done: false,
          },
        ],
      };
    } else if (ev.kind === 'tool_end') {
      const activities = run.activities.map((activity) =>
        activity.toolId && activity.toolId === ev.toolId && !activity.done
          ? {
              ...activity,
              result: ev.result ?? '',
              isError: Boolean(ev.isError),
              done: true,
            }
          : activity,
      );
      next = { ...run, activities };
    } else {
      return prev;
    }
    const copy = prev.slice();
    copy[index] = next;
    return copy;
  }
  if (ev.type === 'subagent_end') {
    const index = prev.findIndex((run) => run.id === ev.id);
    if (index < 0) return prev;
    const next: SubagentRun = {
      ...prev[index],
      done: true,
      ok: ev.ok,
      result: ev.result,
      error: ev.error,
    };
    const copy = prev.slice();
    copy[index] = next;
    return copy;
  }
  return prev;
}

/** Merge persisted subagent records (newest-first from the API) with live runs.
 * Persisted runs render as completed cards; a live run with the same id wins. */
export function mergeSubagentHistory(
  history: AgentSubagentRecord[],
  live: SubagentRun[],
): SubagentRun[] {
  const liveIds = new Set(live.map((run) => run.id));
  const past = history
    .filter((run) => !liveIds.has(run.id))
    .map<SubagentRun>((run) => ({
      id: run.id,
      task: run.task,
      tools: run.tools ?? [],
      text: '',
      reasoning: '',
      activities: [],
      done: true,
      ok: run.ok,
      result: run.result,
      error: run.error,
    }));
  return [...past.reverse(), ...live];
}
