import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { hasRootPowers, type UserDto } from '@nexus/shared/browser';
import { ApiError, onUnauthorized } from '../api/client';
import { auth } from '../api/endpoints';

interface SessionValue {
  user: UserDto | null;
  /** True until the first check of the session cookie finishes. */
  checking: boolean;
  /** Set when the first check failed for a reason other than "not signed in". */
  bootError: string | null;
  isRoot: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  retry: () => void;
  /** Shown on the sign-in screen after the session ends or access is removed (issue M8). */
  notice: string | null;
  setNotice: (n: string | null) => void;
  endSession: (notice: string) => void;
}

const SessionContext = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserDto | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [doneAttempt, setDoneAttempt] = useState(-1);
  const checking = doneAttempt !== attempt;

  useEffect(() => {
    let cancelled = false;
    auth
      .me()
      .then((r) => {
        if (cancelled) return;
        setUser(r.user);
        setBootError(null);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
          setUser(null);
          setBootError(null);
        } else setBootError(e instanceof ApiError ? e.message : 'Could not reach the server. Check your connection and try again.');
      })
      .finally(() => !cancelled && setDoneAttempt(attempt));
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const endSession = useCallback((message: string) => {
    setUser((u) => {
      if (u) setNotice(message);
      return null;
    });
  }, []);

  useEffect(() => onUnauthorized(() => endSession('Your session has ended. Please sign in again.')), [endSession]);

  const signIn = useCallback(async (email: string, password: string) => {
    const r = await auth.signIn(email, password);
    setNotice(null);
    setUser(r.user);
  }, []);

  const signOut = useCallback(async () => {
    try {
      await auth.signOut();
    } finally {
      setUser(null);
    }
  }, []);

  const value = useMemo<SessionValue>(
    () => ({
      user,
      checking,
      bootError,
      isRoot: hasRootPowers(user?.role),
      signIn,
      signOut,
      retry: () => setAttempt((n) => n + 1),
      notice,
      setNotice,
      endSession,
    }),
    [user, checking, bootError, signIn, signOut, notice, endSession],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const v = useContext(SessionContext);
  if (!v) throw new Error('useSession must be used inside SessionProvider');
  return v;
}
