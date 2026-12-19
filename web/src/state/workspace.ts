import { create } from 'zustand';

export type Theme = 'system' | 'light' | 'dark';
const themeKey = 'auroraops.theme';
const sidebarKey = 'auroraops.sidebar-compact';

function initialSidebar() {
  try { return localStorage.getItem(sidebarKey) === '1'; } catch { return false; }
}

function initialTheme(): Theme {
  try {
    const saved = localStorage.getItem(themeKey);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch { /* Preferences are optional in restrictive browser sessions. */ }
  return 'system';
}

type Workspace = {
  compactRows: boolean;
  compactSidebar: boolean;
  toggleSidebar(): void;
  theme: Theme;
  toggleDensity(): void;
  setTheme(theme: Theme): void;
};

export const useWorkspace = create<Workspace>((set) => ({
  compactRows: false,
  compactSidebar: initialSidebar(),
  toggleSidebar: () => set((state) => {
    const compactSidebar = !state.compactSidebar;
    try { localStorage.setItem(sidebarKey, compactSidebar ? '1' : '0'); } catch { /* Preference is also kept in memory. */ }
    return { compactSidebar };
  }),
  theme: initialTheme(),
  toggleDensity: () => set((state) => ({ compactRows: !state.compactRows })),
  setTheme: (theme) => {
    try { localStorage.setItem(themeKey, theme); } catch { /* Palette still applies in memory. */ }
    set({ theme });
  },
}));
