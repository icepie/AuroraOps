import { create } from 'zustand';

export interface WorkspaceTab {
  key: string;
  path: string;
  title: string;
  pinned?: boolean;
}

export interface TabsState {
  tabs: WorkspaceTab[];
  activeKey: string;
  history: string[];
  openTab(tab: WorkspaceTab): void;
  setHomeTab(tab: WorkspaceTab): void;
  closeTab(key: string): string | null;
  closeLeft(key: string): string | null;
  closeOthers(key: string): string | null;
  closeRight(key: string): string | null;
  closeAll(): string;
  reorderTab(fromKey: string, toKey: string, position?: 'before' | 'after'): void;
  reset(homeTab: WorkspaceTab): void;
}

export function buildTabKey(pathname: string, search: string): string {
  const deviceHubMatch = /^\/devices\/([1-9][0-9]*)(?:\/[^/]+)?$/.exec(pathname);
  if (deviceHubMatch) {
    return `/devices/${deviceHubMatch[1]}`;
  }
  const params = new URLSearchParams(search);
  const deviceId = params.get('deviceId');
  if (deviceId && /^[1-9][0-9]*$/.test(deviceId)) {
    return `${pathname}?deviceId=${deviceId}`;
  }
  return pathname;
}

export const defaultHomeTab: WorkspaceTab = {
  key: '/dashboard',
  path: '/dashboard',
  title: '运维总览',
  pinned: true,
};

export const useWorkspaceTabs = create<TabsState>((set, get) => ({
  tabs: [defaultHomeTab],
  activeKey: defaultHomeTab.key,
  history: [defaultHomeTab.key],

  openTab(tab) {
    set((state) => {
      const exists = state.tabs.find((item) => item.key === tab.key);
      const nextTabs = exists
        ? state.tabs.map((item) =>
            item.key === tab.key ? { ...item, path: tab.path, title: tab.title } : item,
          )
        : [...state.tabs, tab];
      const nextHistory = [tab.key, ...state.history.filter((k) => k !== tab.key)].slice(0, 30);
      return { tabs: nextTabs, activeKey: tab.key, history: nextHistory };
    });
  },

  setHomeTab(homeTab) {
    set((state) => {
      const existing = state.tabs.filter((t) => t.key !== defaultHomeTab.key && t.key !== homeTab.key);
      const nextTabs = [{ ...homeTab, pinned: true }, ...existing];
      const nextActive = state.activeKey === defaultHomeTab.key ? homeTab.key : state.activeKey;
      return { tabs: nextTabs, activeKey: nextActive };
    });
  },

  closeTab(key) {
    const state = get();
    const target = state.tabs.find((t) => t.key === key);
    if (!target || target.pinned) return null;

    const remaining = state.tabs.filter((t) => t.key !== key);
    const nextHistory = state.history.filter((k) => k !== key);
    let nextActive = state.activeKey;
    let navigateTo: string | null = null;

    if (state.activeKey === key) {
      const fallbackKey =
        nextHistory.find((k) => remaining.some((t) => t.key === k)) ??
        remaining[remaining.length - 1]?.key ??
        defaultHomeTab.key;
      nextActive = fallbackKey;
      navigateTo = remaining.find((t) => t.key === fallbackKey)?.path ?? defaultHomeTab.path;
    }

    set({ tabs: remaining, activeKey: nextActive, history: nextHistory });
    return navigateTo;
  },

  closeLeft(key) {
    const state = get();
    const idx = state.tabs.findIndex((t) => t.key === key);
    if (idx < 0) return null;
    const kept = state.tabs.filter((t, i) => i >= idx || t.pinned);
    const stillActive = kept.some((t) => t.key === state.activeKey);
    const active = stillActive
      ? kept.find((t) => t.key === state.activeKey)!
      : kept.find((t) => t.key === key) ?? kept[kept.length - 1] ?? defaultHomeTab;
    set({
      tabs: kept,
      activeKey: active.key,
      history: state.history.filter((k) => kept.some((t) => t.key === k)),
    });
    return stillActive ? null : active.path;
  },

  closeOthers(key) {
    const state = get();
    const kept = state.tabs.filter((t) => t.pinned || t.key === key);
    const active = kept.find((t) => t.key === key) ?? kept[0] ?? defaultHomeTab;
    set({
      tabs: kept,
      activeKey: active.key,
      history: [active.key],
    });
    return active.path;
  },

  closeRight(key) {
    const state = get();
    const idx = state.tabs.findIndex((t) => t.key === key);
    if (idx < 0) return null;
    const kept = state.tabs.filter((t, i) => i <= idx || t.pinned);
    const stillActive = kept.some((t) => t.key === state.activeKey);
    const active = stillActive
      ? kept.find((t) => t.key === state.activeKey)!
      : kept[kept.length - 1] ?? defaultHomeTab;
    set({
      tabs: kept,
      activeKey: active.key,
      history: state.history.filter((k) => kept.some((t) => t.key === k)),
    });
    return stillActive ? null : active.path;
  },

  closeAll() {
    const state = get();
    const kept = state.tabs.filter((t) => t.pinned);
    const nextTabs = kept.length > 0 ? kept : [defaultHomeTab];
    const active = nextTabs[0] ?? defaultHomeTab;
    set({
      tabs: nextTabs,
      activeKey: active.key,
      history: [active.key],
    });
    return active.path;
  },

  reorderTab(fromKey, toKey, position = 'before') {
    if (!fromKey || !toKey || fromKey === toKey) return;
    set((state) => {
      const fromIdx = state.tabs.findIndex((t) => t.key === fromKey);
      const toIdx = state.tabs.findIndex((t) => t.key === toKey);
      if (fromIdx < 0 || toIdx < 0) return state;
      const moving = state.tabs[fromIdx];
      const target = state.tabs[toIdx];
      if (!moving || !target || moving.pinned || target.pinned) return state;

      const without = state.tabs.filter((_, i) => i !== fromIdx);
      const targetIdxAfterRemove = without.findIndex((t) => t.key === toKey);
      if (targetIdxAfterRemove < 0) return state;
      const pinnedCount = without.filter((t) => t.pinned).length;
      const rawInsertIdx =
        position === 'after' ? targetIdxAfterRemove + 1 : targetIdxAfterRemove;
      const insertIdx = Math.max(pinnedCount, Math.min(without.length, rawInsertIdx));
      const next = [...without];
      next.splice(insertIdx, 0, moving);
      return { tabs: next };
    });
  },

  reset(homeTab) {
    const pinnedHome = { ...homeTab, pinned: true };
    set({ tabs: [pinnedHome], activeKey: pinnedHome.key, history: [pinnedHome.key] });
  },
}));
