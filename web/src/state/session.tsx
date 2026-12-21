import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { LoginInput, Session } from '../api/contracts';
import { signIn, signOut } from '../api/operations';
import { defaultHomeTab, useWorkspaceTabs } from './tabs';

const SESSION_STORAGE_KEY = 'auroraops.session.v1';

function sessionRemainingMs(s: Pick<Session, 'expires' | 'clockOffsetMs'>): number {
  const offset = typeof s.clockOffsetMs === 'number' && Number.isFinite(s.clockOffsetMs) ? s.clockOffsetMs : 0;
  return s.expires * 1000 - (Date.now() + offset);
}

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
    sessionRemainingMs({ expires: candidate.expires, clockOffsetMs: candidate.clockOffsetMs }) > 0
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
  const sessionRef = useRef<Session | null>(session);
  sessionRef.current = session;
  const queryClient = useQueryClient();

  const invalidate = useCallback(() => {
    clearStoredSession();
    setSession(null);
    queryClient.clear();
    useWorkspaceTabs.getState().reset(defaultHomeTab);
  }, [queryClient]);

  const login = useCallback(async (input: LoginInput, options?: LoginOptions) => {
    const remember = options?.remember ?? input.remember ?? true;
    const next = await signIn({ ...input, remember });
    saveStoredSession(next, remember);
    queryClient.clear();
    useWorkspaceTabs.getState().reset(defaultHomeTab);
    setSession(next);
  }, [queryClient]);

  const logout = useCallback(() => {
    if (session) void signOut(session.token).catch(() => { /* Local sign-out still completes. */ });
    invalidate();
  }, [invalidate, session]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== SESSION_STORAGE_KEY) return;
      const prev = sessionRef.current;
      const next = loadStoredSession();
      if (!next) {
        if (prev) {
          setSession(null);
          queryClient.clear();
          useWorkspaceTabs.getState().reset(defaultHomeTab);
        }
        return;
      }
      if (!prev || prev.id !== next.id || prev.token !== next.token) {
        queryClient.clear();
        useWorkspaceTabs.getState().reset(defaultHomeTab);
        setSession(next);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [queryClient]);

  useEffect(() => {
    if (!session) return;
    const invalidateExpired = () => {
      if (sessionRemainingMs(session) <= 0) invalidate();
    };
    const interval = window.setInterval(invalidateExpired, 15_000);
    const timeout = window.setTimeout(
      invalidateExpired,
      Math.max(0, Math.min(2_147_483_647, sessionRemainingMs(session))),
    );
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
