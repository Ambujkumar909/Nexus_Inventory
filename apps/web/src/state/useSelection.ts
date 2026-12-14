import { useCallback, useMemo, useState } from 'react';
import type { BulkResult } from '@nexus/shared/browser';
import { ApiError } from '../api/client';
import { useToast } from '../ui/Toast';

/** The most rows one bulk action takes; matches the API. */
export const BULK_LIMIT = 100;

/**
 * Which rows are ticked. Only ticks on rows still on screen count, so after
 * another page, a filter or a live update an action never runs on rows the
 * person can no longer see.
 */
export function useSelection(visibleIds: string[]) {
  const [raw, setRaw] = useState<Set<string>>(new Set());
  const picked = useMemo(() => {
    const visible = new Set(visibleIds);
    return new Set([...raw].filter((id) => visible.has(id)));
  }, [raw, visibleIds]);
  const toggle = useCallback(
    (id: string) =>
      setRaw((p) => {
        const n = new Set(p);
        if (n.has(id)) n.delete(id);
        else if (n.size < BULK_LIMIT) n.add(id);
        return n;
      }),
    [],
  );
  const allOn = visibleIds.length > 0 && visibleIds.every((id) => picked.has(id));
  const toggleAll = useCallback(() => setRaw(allOn ? new Set() : new Set(visibleIds.slice(0, BULK_LIMIT))), [allOn, visibleIds]);
  const clear = useCallback(() => setRaw(new Set()), []);
  const ids = useMemo(() => [...picked], [picked]);
  return { picked, ids, toggle, toggleAll, allOn, clear };
}

/** Runs a bulk call and reports how each item went. Returns true if anything changed. */
export function useBulkRunner() {
  const toast = useToast();
  return useCallback(
    async (work: () => Promise<BulkResult>, what: string): Promise<boolean> => {
      try {
        const r = await work();
        if (r.done) toast.success(`${what}: ${r.done} done.`);
        if (r.failed) {
          const first = r.results.filter((x) => !x.ok).slice(0, 3).map((x) => `${x.id.slice(0, 18)}: ${x.message ?? 'not done'}`);
          toast.error(`${r.failed} not done. ${first.join(' · ')}${r.failed > 3 ? ' …' : ''}`);
        }
        for (const n of r.results.flatMap((x) => x.notes ?? []).slice(0, 3)) toast.info(n);
        return r.done > 0;
      } catch (e) {
        toast.error(e instanceof ApiError ? e.message : 'Something went wrong. Please try again.');
        return false;
      }
    },
    [toast],
  );
}
