import { createContext, useContext, type ReactNode } from 'react';
import type { AccessModel } from './access-model';

const Context = createContext<AccessModel | null>(null);

export function AccessProvider({ access, children }: { access: AccessModel; children: ReactNode }) {
  return <Context.Provider value={access}>{children}</Context.Provider>;
}

export function useAccess() {
  const access = useContext(Context);
  if (!access) throw new Error('AccessProvider is required');
  return access;
}
