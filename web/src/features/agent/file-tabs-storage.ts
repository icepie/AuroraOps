/* Per-thread right-panel file tabs, persisted in localStorage so a refresh
 * restores the open preview set and the active file. */

const FILE_TABS_KEY = 'auroraops.agent.file-tabs.v1';

export interface FileTabState {
  threadId: number | null;
  tabs: string[];
  active: string | null;
}

export const EMPTY_FILE_TABS: FileTabState = { threadId: null, tabs: [], active: null };

export function readFileTabs(threadId: number | null): { tabs: string[]; active: string | null } {
  if (threadId === null) return { tabs: [], active: null };
  try {
    const all = JSON.parse(localStorage.getItem(FILE_TABS_KEY) || '{}') as Record<string, unknown>;
    const entry = all[String(threadId)] as { tabs?: unknown; active?: unknown } | undefined;
    const tabs = Array.isArray(entry?.tabs)
      ? entry.tabs.filter((x): x is string => typeof x === 'string' && x.length > 0)
      : [];
    const active =
      typeof entry?.active === 'string' && tabs.includes(entry.active) ? entry.active : null;
    return { tabs, active };
  } catch {
    return { tabs: [], active: null };
  }
}

export function writeFileTabs(
  threadId: number | null,
  state: { tabs: string[]; active: string | null },
) {
  if (threadId === null) return;
  try {
    const all = JSON.parse(localStorage.getItem(FILE_TABS_KEY) || '{}') as Record<string, unknown>;
    if (state.tabs.length === 0) delete all[String(threadId)];
    else all[String(threadId)] = { tabs: state.tabs, active: state.active };
    localStorage.setItem(FILE_TABS_KEY, JSON.stringify(all));
  } catch {
    /* ignore quota errors */
  }
}
