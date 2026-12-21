import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { LoginInput, Session } from '../api/contracts';
import { signIn, signOut } from '../api/operations';

const SESSION_STORAGE_KEY = 'auroraops.session.v1';

function isValidSession(raw: unknown): raw is Session {
  if (!raw || typeof raw !== 'object') return false;
  const candidate = raw as Partial<Session>;
  return (
    typeof candidate.id === 'number' &&
    Number.isSafeInteger(candidate.id) &&
    candidate.id > 0 &&
    typeof candidate.username === 'string' &&
    candidate.username.length > 0 &&
    typeof candidate.token === 'string' &&
    candidate.token.length > 0 &&
    typeof candidate.expires === 'number' &&
    Number.isFinite(candidate.expires) &&
    candidate.expires * 1000 > Date.now()
  );
}

function readStorageSession(storage: Storage | undefined): Session | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isValidSession(parsed)) {
      storage.removeItem(SESSION_STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    try {
      storage.removeItem(SESSION_STORAGE_KEY);
    } catch {
      /* ignore storage errors */
    }
    return null;
  }
}

export function loadStoredSession(): Session | null {
  if (typeof window === 'undefined') return null;
  return readStorageSession(window.localStorage) ?? readStorageSession(window.sessionStorage);
}

export function clearStoredSession() {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    /* ignore */
  }
  try {
    window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

export function saveStoredSession(session: Session, remember: boolean) {
  if (typeof window === 'undefined') return;
  clearStoredSession();
  const payload = JSON.stringify(session);
  try {
    (remember ? window.localStorage : window.sessionStorage).setItem(SESSION_STORAGE_KEY, payload);
  } catch {
    /* ignore quota/private-mode errors */
  }
}

export interface LoginOptions {
  remember?: boolean;
}

interface AuthState {
  session: Session | null;
  login(input: LoginInput, options?: LoginOptions): Promise<void>;
  logout(): void;
  invalidate(): void;
}

const AuthContext = createContext<AuthState | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(() => loadStoredSession());
  const queryClient = useQueryClient();
  const invalidate = useCallback(() => {
    clearStoredSession();
    setSession(null);
    queryClient.clear();
  }, [queryClient]);

  const login = useCallback(async (input: LoginInput, options?: LoginOptions) => {
    const next = await signIn(input);
    const remember = options?.remember ?? true;
    saveStoredSession(next, remember);
    queryClient.clear();
    setSession(next);
  }, [queryClient]);

  const logout = useCallback(() => {
    if (session) void signOut(session.token).catch(() => { /* Local sign-out still completes. */ });
    invalidate();
  }, [invalidate, session]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== SESSION_STORAGE_KEY) return;
      const next = loadStoredSession();
      if (!next) {
        setSession(null);
        queryClient.clear();
      } else {
        setSession(next);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [queryClient]);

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
