import type { ToolItem, Translator } from './types';

export type WorkKind =
  | 'command'
  | 'file-read'
  | 'file-change'
  | 'search'
  | 'todo'
  | 'question'
  | 'desktop'
  | 'generic';

const TOOL_WORK_KIND: Record<string, WorkKind> = {
  shell: 'command',
  exec_command: 'command',
  batch_exec_command: 'command',
  read_file: 'file-read',
  write_file: 'file-change',
  edit: 'file-change',
  edit_file: 'file-change',
  grep: 'search',
  glob: 'search',
  list_dir: 'search',
  list_files: 'search',
  list_devices: 'search',
  device_telemetry: 'search',
  web_fetch: 'search',
  web_search: 'search',
  cua_list_tools: 'desktop',
  cua_call: 'desktop',
  cua: 'desktop',
  todo_write: 'todo',
  ask: 'question',
};

export const PAST_ROW_DIM_CLASS = 'opacity-40';

export function workKindOf(toolName?: string): WorkKind {
  const safe = typeof toolName === 'string' ? toolName : '';
  return TOOL_WORK_KIND[safe] ?? (safe.startsWith('cua_') ? 'desktop' : 'generic');
}

export function rowTarget(tool: ToolItem): string {
  let args: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(tool.args);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      args = parsed as Record<string, unknown>;
    }
  } catch {
    /* ignore */
  }
  const pick = (k: string): string | null => {
    const v = args?.[k];
    return typeof v === 'string' && v ? v : null;
  };
  const target =
    pick('command') ??
    pick('path') ??
    pick('pattern') ??
    pick('dir') ??
    pick('question') ??
    tool.summary ??
    '';
  const flat = target.replace(/\s+/g, ' ').trim();
  return flat.length > 80 ? flat.slice(0, 80) + '…' : flat;
}

export function rowVerb(tool: ToolItem, t: Translator): string {
  const running = !tool.done;
  switch (workKindOf(tool.name)) {
    case 'command':
      return running ? t('agent.rowRunning') : t('agent.rowRan');
    case 'file-read':
      return running ? t('agent.rowReading') : t('agent.rowRead');
    case 'file-change':
      return tool.name === 'write_file'
        ? running
          ? t('agent.rowWriting')
          : t('agent.rowWrote')
        : running
          ? t('agent.rowEditing')
          : t('agent.rowEdited');
    case 'search':
      return tool.name === 'list_dir' || tool.name === 'list_files'
        ? running
          ? t('agent.rowListing')
          : t('agent.rowListed')
        : running
          ? t('agent.rowSearching')
          : t('agent.rowSearched');
    case 'desktop':
      return running ? '正在执行 CUA' : '已执行 CUA';
    case 'todo':
      return t('agent.rowUpdatedTodos');
    case 'question':
      return running ? t('agent.rowAsking') : t('agent.rowAsked');
    case 'generic':
      return running ? t('agent.rowRunningTool') : t('agent.rowRanTool');
  }
}

export interface DiffStats {
  added: number;
  removed: number;
}

export function diffStatsOf(patch: string): DiffStats | null {
  if (!patch) return null;
  let added = 0;
  let removed = 0;
  for (const line of patch.split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) added++;
    else if (line.startsWith('-')) removed++;
  }
  return added === 0 && removed === 0 ? null : { added, removed };
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(100, Math.round(ms / 100) * 100)}ms`;
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rs = s % 60;
  if (m < 60) return rs ? `${m}m ${rs}s` : `${m}m`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  return rm ? `${h}h ${rm}m` : `${h}h`;
}

export function toolDurationMs(tool: ToolItem): number | null {
  if (tool.startedAt === undefined || tool.doneAt === undefined) return null;
  return Math.max(0, tool.doneAt - tool.startedAt);
}

export interface ToolBundle {
  kind: WorkKind;
  tools: ToolItem[];
}

export type ToolGroup =
  | { type: 'single'; tool: ToolItem }
  | { type: 'bundle'; bundle: ToolBundle };

export const BUNDLE_MIN = 3;

export function groupTools(tools: ToolItem[], turnActive: boolean): ToolGroup[] {
  const rows = turnActive ? tools.filter((tool) => tool.name !== 'ask') : tools;
  if (turnActive) return rows.map((tool) => ({ type: 'single', tool }));
  const groups: ToolGroup[] = [];
  let i = 0;
  while (i < rows.length) {
    const kind = workKindOf(rows[i].name);
    let j = i + 1;
    while (j < rows.length && workKindOf(rows[j].name) === kind && rows[j].done && !rows[j].isError) {
      j++;
    }
    if (rows[i].done && !rows[i].isError && j - i >= BUNDLE_MIN) {
      groups.push({ type: 'bundle', bundle: { kind, tools: rows.slice(i, j) } });
    } else {
      for (let k = i; k < j; k++) {
        groups.push({ type: 'single', tool: rows[k] });
      }
    }
    i = j;
  }
  return groups;
}

export function bundleSegment(bundle: ToolBundle, t: Translator): string {
  const count = bundle.tools.length;
  switch (bundle.kind) {
    case 'command':
      return t('agent.bundleCommand', { count });
    case 'file-read':
      return t('agent.bundleRead', { count });
    case 'file-change':
      return t('agent.bundleChange', { count });
    case 'search':
      return t('agent.bundleSearch', { count });
    default:
      return t('agent.bundleGeneric', { count });
  }
}
