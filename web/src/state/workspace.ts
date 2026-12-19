import { create } from 'zustand';

export type Theme = 'system' | 'light' | 'dark';
const themeKey = 'auroraops.theme';

function initialTheme(): Theme {
  try {
    const saved = localStorage.getItem(themeKey);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch { /* Preferences are optional in restrictive browser sessions. */ }
  return 'system';
}

type Workspace = {
  compactRows: boolean;
  theme: Theme;
  toggleDensity(): void;
  setTheme(theme: Theme): void;
};

export const useWorkspace = create<Workspace>((set) => ({
  compactRows: false,
  theme: initialTheme(),
  toggleDensity: () => set((state) => ({ compactRows: !state.compactRows })),
  setTheme: (theme) => {
    try { localStorage.setItem(themeKey, theme); } catch { /* Palette still applies in memory. */ }
    set({ theme });
  },
}));
