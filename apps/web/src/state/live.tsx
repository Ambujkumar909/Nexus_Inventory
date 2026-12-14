import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

export type LiveTable = 'assets' | 'asset_requests' | 'asset_revisions' | 'users' | 'employees' | 'offboardings';
const ALL_TABLES: LiveTable[] = ['assets', 'asset_requests', 'asset_revisions', 'users', 'employees', 'offboardings'];
const zero = (): Versions => ({ assets: 0, asset_requests: 0, asset_revisions: 0, users: 0, employees: 0, offboardings: 0 });
type Versions = Record<LiveTable, number>;

const LiveContext = createContext<Versions>(zero());

/**
 * Listens to the server's change stream and bumps a counter per table, so
 * any list showing that table reloads itself. Replaces Supabase realtime.
 */
export function LiveProvider({ children, onSignedOut }: { children: ReactNode; onSignedOut: (reason: string) => void }) {
  const [versions, setVersions] = useState<Versions>(zero);
  const signedOut = useRef(onSignedOut);
  useEffect(() => {
    signedOut.current = onSignedOut;
  }, [onSignedOut]);

  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    let source: EventSource | null = null;
    let pending: Partial<Record<LiveTable, true>> = {};
    let timer: ReturnType<typeof setTimeout> | null = null;
    let readyOnce = false;

    // Many changes in a burst (an import) cause one reload, not hundreds.
    const flush = () => {
      timer = null;
      const tables = pending;
      pending = {};
      setVersions((v) => {
        const next = { ...v };
        for (const t of Object.keys(tables) as LiveTable[]) next[t] += 1;
        return next;
      });
    };
    const bump = (tables: LiveTable[]) => {
      for (const t of tables) pending[t] = true;
      if (!timer) timer = setTimeout(flush, 250);
    };

    source = new EventSource('/api/events', { withCredentials: true });
    source.addEventListener('ready', () => {
      // After a reconnect, anything may have changed while we were away.
      if (readyOnce) bump(ALL_TABLES);
      readyOnce = true;
    });
    source.addEventListener('change', (e) => {
      try {
        const { table } = JSON.parse((e as MessageEvent).data) as { table: string };
        if (table === '*') bump(ALL_TABLES);
        else if ((ALL_TABLES as string[]).includes(table)) bump([table as LiveTable]);
      } catch {
        /* ignore a malformed event */
      }
    });
    source.addEventListener('signed-out', (e) => {
      let reason = 'Your access has ended.';
      try {
        reason = (JSON.parse((e as MessageEvent).data) as { reason?: string }).reason ?? reason;
      } catch {
        /* keep the default */
      }
      source?.close();
      signedOut.current(reason);
    });
    return () => {
      source?.close();
      if (timer) clearTimeout(timer);
    };
  }, []);

  return <LiveContext.Provider value={versions}>{children}</LiveContext.Provider>;
}

/** A number that changes whenever any of the given tables changes on the server. */
export function useLiveVersion(...tables: LiveTable[]): number {
  const v = useContext(LiveContext);
  return tables.reduce((n, t) => n + v[t], 0);
}
