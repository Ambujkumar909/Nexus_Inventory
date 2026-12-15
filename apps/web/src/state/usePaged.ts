import { useCallback, useEffect, useState } from 'react';
import type { Page } from '@nexus/shared/browser';
import { ApiError, type Query } from '../api/client';

interface PagedState<T> {
  data: Page<T> | null;
  loading: boolean;
  error: string | null;
  reload: () => void;
}

/**
 * Loads one page from the API. Each new query cancels the one before, so a
 * slow answer for an old filter can never replace a newer one.
 */
export function usePaged<T>(fetcher: (q: Query, signal: AbortSignal) => Promise<Page<T>>, query: Query, liveVersion = 0): PagedState<T> {
  const [data, setData] = useState<Page<T> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [doneKey, setDoneKey] = useState<string | null>(null);
  const [manual, setManual] = useState(0);
  const queryKey = JSON.stringify(query);
  const requestKey = `${queryKey}|${liveVersion}|${manual}`;

  useEffect(() => {
    const ctrl = new AbortController();
    fetcher(JSON.parse(queryKey) as Query, ctrl.signal)
      .then((d) => {
        setData(d);
        setError(null);
        setDoneKey(requestKey);
      })
      .catch((e: unknown) => {
        if ((e as Error).name === 'AbortError') return;
        setError(e instanceof ApiError ? e.message : 'Could not load this list. Please try again.');
        setDoneKey(requestKey);
      });
    return () => ctrl.abort();
  }, [fetcher, queryKey, requestKey]);

  const reload = useCallback(() => setManual((n) => n + 1), []);
  return { data, loading: doneKey !== requestKey, error, reload };
}

/** A value that follows another after it stops changing for `ms`, for search boxes. */
export function useDebounced<T>(value: T, ms = 250): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/**
 * Filter values for a list, plus its page number. Changing any filter goes
 * back to page 1, so a narrower filter never lands on an empty later page.
 */
export function useFilters<F extends Record<string, string | boolean>>(initial: F) {
  const [filters, setFilters] = useState(initial);
  const [page, setPage] = useState(1);
  const set = useCallback(<K extends keyof F>(key: K, value: F[K]) => {
    setFilters((f) => ({ ...f, [key]: value }));
    setPage(1);
  }, []);
  const reset = useCallback(() => {
    setFilters(initial);
    setPage(1);
    // initial is a literal from the caller; resetting to its first value is the intent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return { filters, set, page, setPage, reset };
}
