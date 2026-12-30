import { create } from 'zustand';

export type Theme = 'system' | 'light' | 'dark';
export type AccentPreset = 'graphite' | 'aurora' | 'emerald' | 'indigo' | 'amber' | 'rose';
export type NavLayout = 'side' | 'top' | 'mix';
export type SidebarTone = 'auto' | 'dark';
export type SidebarWidth = 'compact' | 'standard' | 'wide';
export type LockAutoMinutes = 0 | 5 | 15 | 30 | 60;

export const ACCENT_PRESETS: readonly {
  id: AccentPreset;
  label: string;
  swatch: string;
}[] = [
  { id: 'aurora', label: '极光蓝', swatch: '#1073e4' },
  { id: 'graphite', label: '石墨黑', swatch: '#18181b' },
  { id: 'emerald', label: '翡翠绿', swatch: '#059669' },
  { id: 'indigo', label: '靛青紫', swatch: '#4f46e5' },
  { id: 'amber', label: '琥珀橙', swatch: '#d97706' },
  { id: 'rose', label: '玫瑰红', swatch: '#e11d48' },
];

export const LOCK_AUTO_OPTIONS: readonly { value: LockAutoMinutes; label: string }[] = [
  { value: 0, label: '关闭自动锁屏' },
  { value: 5, label: '5 分钟无操作' },
  { value: 15, label: '15 分钟无操作' },
  { value: 30, label: '30 分钟无操作' },
  { value: 60, label: '60 分钟无操作' },
];

const themeKey = 'auroraops.theme';
const sidebarKey = 'auroraops.sidebar-compact';
const prefsKey = 'auroraops.workspace-prefs.v1';
const lockKey = 'auroraops.lockscreen.v1';

interface StoredPrefs {
  accent?: AccentPreset;
  accentV2?: boolean;
  layout?: NavLayout;
  sidebarTone?: SidebarTone;
  sidebarWidth?: SidebarWidth;
  showTabs?: boolean;
  showBreadcrumbs?: boolean;
  compactRows?: boolean;
  lockAutoMinutes?: LockAutoMinutes;
}

interface StoredLock {
  locked?: boolean;
  lockedAt?: number | null;
}

const VALID_ACCENTS = new Set<AccentPreset>(['graphite', 'aurora', 'emerald', 'indigo', 'amber', 'rose']);
const VALID_LAYOUTS = new Set<NavLayout>(['side', 'top', 'mix']);
const VALID_TONES = new Set<SidebarTone>(['auto', 'dark']);
const VALID_WIDTHS = new Set<SidebarWidth>(['compact', 'standard', 'wide']);
const VALID_LOCK_MINS = new Set<LockAutoMinutes>([0, 5, 15, 30, 60]);

export const DEFAULT_PREFS = {
  theme: 'system' as Theme,
  accent: 'aurora' as AccentPreset,
  layout: 'side' as NavLayout,
  sidebarTone: 'auto' as SidebarTone,
  sidebarWidth: 'standard' as SidebarWidth,
  showTabs: true,
  showBreadcrumbs: true,
  compactRows: false,
  lockAutoMinutes: 0 as LockAutoMinutes,
};

function readJSON<T>(key: string): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return {} as T;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as T) : ({} as T);
  } catch {
    return {} as T;
  }
}

function writeJSON(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* Preferences remain active in memory. */
  }
}

function initialSidebar() {
  try {
    return localStorage.getItem(sidebarKey) === '1';
  } catch {
    return false;
  }
}

function initialTheme(): Theme {
  try {
    const saved = localStorage.getItem(themeKey);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    /* ignore */
  }
  return 'system';
}

function initialPrefs() {
  const stored = readJSON<StoredPrefs>(prefsKey);
  // Migrate pre-Veynode auto-persisted 'graphite' default once to Veynode Cobalt Blue ('aurora');
  // explicit user selection sets accentV2=true so choosing 'graphite' later is always respected.
  const migratedAccent =
    stored.accent === 'graphite' && !stored.accentV2 ? DEFAULT_PREFS.accent : stored.accent;
  return {
    accent: migratedAccent && VALID_ACCENTS.has(migratedAccent) ? migratedAccent : DEFAULT_PREFS.accent,
    layout: stored.layout && VALID_LAYOUTS.has(stored.layout) ? stored.layout : DEFAULT_PREFS.layout,
    sidebarTone:
      stored.sidebarTone && VALID_TONES.has(stored.sidebarTone)
        ? stored.sidebarTone
        : DEFAULT_PREFS.sidebarTone,
    sidebarWidth:
      stored.sidebarWidth && VALID_WIDTHS.has(stored.sidebarWidth)
        ? stored.sidebarWidth
        : DEFAULT_PREFS.sidebarWidth,
    showTabs: typeof stored.showTabs === 'boolean' ? stored.showTabs : DEFAULT_PREFS.showTabs,
    showBreadcrumbs:
      typeof stored.showBreadcrumbs === 'boolean'
        ? stored.showBreadcrumbs
        : DEFAULT_PREFS.showBreadcrumbs,
    compactRows:
      typeof stored.compactRows === 'boolean' ? stored.compactRows : DEFAULT_PREFS.compactRows,
    lockAutoMinutes:
      stored.lockAutoMinutes !== undefined && VALID_LOCK_MINS.has(stored.lockAutoMinutes)
        ? stored.lockAutoMinutes
        : DEFAULT_PREFS.lockAutoMinutes,
  };
}

function initialLock() {
  const stored = readJSON<StoredLock>(lockKey);
  return {
    locked: stored.locked === true,
    lockedAt: typeof stored.lockedAt === 'number' ? stored.lockedAt : null,
  };
}

function persistPrefs(state: Pick<Workspace, keyof Omit<StoredPrefs, 'accentV2'>>, markAccentExplicit = false) {
  const prev = readJSON<StoredPrefs>(prefsKey);
  writeJSON(prefsKey, {
    accent: state.accent,
    accentV2: markAccentExplicit || prev.accentV2 || state.accent !== 'graphite',
    layout: state.layout,
    sidebarTone: state.sidebarTone,
    sidebarWidth: state.sidebarWidth,
    showTabs: state.showTabs,
    showBreadcrumbs: state.showBreadcrumbs,
    compactRows: state.compactRows,
    lockAutoMinutes: state.lockAutoMinutes,
  });
}

type Workspace = {
  theme: Theme;
  accent: AccentPreset;
  layout: NavLayout;
  sidebarTone: SidebarTone;
  sidebarWidth: SidebarWidth;
  showTabs: boolean;
  showBreadcrumbs: boolean;
  compactRows: boolean;
  compactSidebar: boolean;
  locked: boolean;
  lockedAt: number | null;
  lockAutoMinutes: LockAutoMinutes;
  setTheme(theme: Theme): void;
  setAccent(accent: AccentPreset): void;
  setLayout(layout: NavLayout): void;
  setSidebarTone(tone: SidebarTone): void;
  setSidebarWidth(width: SidebarWidth): void;
  setShowTabs(show: boolean): void;
  setShowBreadcrumbs(show: boolean): void;
  toggleDensity(): void;
  setCompactRows(compact: boolean): void;
  toggleSidebar(): void;
  setLockAutoMinutes(minutes: LockAutoMinutes): void;
  lockScreen(): void;
  unlockScreen(): void;
  resetPreferences(): void;
};

const initPrefs = initialPrefs();
const initLock = initialLock();

export const useWorkspace = create<Workspace>((set) => ({
  theme: initialTheme(),
  compactSidebar: initialSidebar(),
  ...initPrefs,
  ...initLock,
  setTheme: (theme) => {
    try {
      localStorage.setItem(themeKey, theme);
    } catch {
      /* ignore */
    }
    set({ theme });
  },
  setAccent: (accent) =>
    set((state) => {
      const next = { ...state, accent };
      persistPrefs(next, true);
      return { accent };
    }),
  setLayout: (layout) =>
    set((state) => {
      const next = { ...state, layout };
      persistPrefs(next);
      return { layout };
    }),
  setSidebarTone: (sidebarTone) =>
    set((state) => {
      const next = { ...state, sidebarTone };
      persistPrefs(next);
      return { sidebarTone };
    }),
  setSidebarWidth: (sidebarWidth) =>
    set((state) => {
      const next = { ...state, sidebarWidth };
      persistPrefs(next);
      return { sidebarWidth };
    }),
  setShowTabs: (showTabs) =>
    set((state) => {
      const next = { ...state, showTabs };
      persistPrefs(next);
      return { showTabs };
    }),
  setShowBreadcrumbs: (showBreadcrumbs) =>
    set((state) => {
      const next = { ...state, showBreadcrumbs };
      persistPrefs(next);
      return { showBreadcrumbs };
    }),
  toggleDensity: () =>
    set((state) => {
      const compactRows = !state.compactRows;
      const next = { ...state, compactRows };
      persistPrefs(next);
      return { compactRows };
    }),
  setCompactRows: (compactRows) =>
    set((state) => {
      const next = { ...state, compactRows };
      persistPrefs(next);
      return { compactRows };
    }),
  toggleSidebar: () =>
    set((state) => {
      const compactSidebar = !state.compactSidebar;
      try {
        localStorage.setItem(sidebarKey, compactSidebar ? '1' : '0');
      } catch {
        /* ignore */
      }
      return { compactSidebar };
    }),
  setLockAutoMinutes: (lockAutoMinutes) =>
    set((state) => {
      const next = { ...state, lockAutoMinutes };
      persistPrefs(next);
      return { lockAutoMinutes };
    }),
  lockScreen: () => {
    const lockedAt = Date.now();
    writeJSON(lockKey, { locked: true, lockedAt });
    set({ locked: true, lockedAt });
  },
  unlockScreen: () => {
    writeJSON(lockKey, { locked: false, lockedAt: null });
    set({ locked: false, lockedAt: null });
  },
  resetPreferences: () => {
    try {
      localStorage.setItem(themeKey, DEFAULT_PREFS.theme);
      localStorage.setItem(sidebarKey, '0');
    } catch {
      /* ignore */
    }
    writeJSON(prefsKey, DEFAULT_PREFS);
    set({
      ...DEFAULT_PREFS,
      compactSidebar: false,
    });
  },
}));
