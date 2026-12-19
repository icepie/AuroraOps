import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { LoginInput, Session } from '../api/contracts';
import { signIn, signOut } from '../api/operations';

interface AuthState {
  session: Session | null;
  login(input: LoginInput): Promise<void>;
  logout(): void;
  invalidate(): void;
}

const AuthContext = createContext<AuthState | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  // Do not persist bearer tokens in web storage; a full reload starts a new session.
  const [session, setSession] = useState<Session | null>(null);
  const queryClient = useQueryClient();
  const invalidate = useCallback(() => {
    setSession(null);
    queryClient.clear();
  }, [queryClient]);

  const login = useCallback(async (input: LoginInput) => {
    const next = await signIn(input);
    queryClient.clear();
    setSession(next);
  }, [queryClient]);

  const logout = useCallback(() => {
    if (session) void signOut(session.token).catch(() => { /* Local sign-out still completes. */ });
    invalidate();
  }, [invalidate, session]);

  useEffect(() => {
    if (!session) return;
    const invalidateExpired = () => {
      if (session.expires * 1000 <= Date.now()) invalidate();
    };
    const interval = window.setInterval(invalidateExpired, 15_000);
    const timeout = window.setTimeout(invalidateExpired, Math.max(0, Math.min(2_147_483_647, session.expires * 1000 - Date.now())));
    window.addEventListener('focus', invalidateExpired);
    return () => {
      window.clearInterval(interval);
      window.clearTimeout(timeout);
      window.removeEventListener('focus', invalidateExpired);
    };
  }, [invalidate, session]);

  const value = useMemo(() => ({ session, login, logout, invalidate }), [session, login, logout, invalidate]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useSession() {
  const value = useContext(AuthContext);
  if (!value) throw new Error('SessionProvider is required');
  return value;
}
