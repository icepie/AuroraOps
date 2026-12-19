import { create } from 'zustand';

// Client-only preferences, never credentials or downloaded server data.
type Workspace = {
  compactRows: boolean;
  toggleDensity(): void;
};

export const useWorkspace = create<Workspace>((set) => ({
  compactRows: false,
  toggleDensity: () => set((state) => ({ compactRows: !state.compactRows })),
}));
