import type { FastifyInstance } from 'fastify';
import { bulkApproveSchema, bulkAssignSchema, bulkReturnSchema, bulkScrapSchema } from '@nexus/shared';
import type { ModuleDeps } from '../../platform/deps';
import { AppError } from '../../platform/errors';
import { parse } from '../../platform/validate';
import * as custody from '../custody';
import { actorOf, type Guards } from '../identity';
import * as requests from '../requests';

export interface BulkItemResult {
  id: string;
  ok: boolean;
  message?: string;
  notes?: string[];
}

/** Statement timeout, lock timeout, serialization failure, deadlock: the item's transaction rolled back. */
const BUSY = new Set(['57014', '55P03', '40001', '40P01']);

/**
 * Runs one action per item, each in its own transaction, a few at a time
 * (BULK_CONCURRENCY). One item failing (someone else got there first) doesn't
 * undo the others, and the answer says exactly what happened to each, in the
 * order the items were sent. Unexpected errors still fail the whole call (once
 * the items already started have finished), so a real fault is never shown as
 * a per-item note.
 */
export async function eachItem<T>(items: T[], idOf: (t: T) => string, run: (t: T) => Promise<{ notes?: string[] } | unknown>, concurrency = 1) {
  const results: BulkItemResult[] = new Array(items.length);
  let next = 0;
  let fault: { err: unknown } | undefined;
  const one = async (item: T): Promise<BulkItemResult> => {
    try {
      const out = (await run(item)) as { notes?: string[] } | undefined;
      return { id: idOf(item), ok: true, ...(out?.notes?.length ? { notes: out.notes } : {}) };
    } catch (err) {
      if (err instanceof AppError && err.statusCode < 500) return { id: idOf(item), ok: false, message: err.message };
      const code = (err as { code?: string }).code ?? '';
      if (code === 'NX001') return { id: idOf(item), ok: false, message: 'This person is being offboarded.' };
      if (code === '23505') return { id: idOf(item), ok: false, message: 'This device is already out on another request.' };
      // Held by someone else for too long (or still clashing after retries):
      // this item only failed, and nothing of it was saved. Go on with the rest.
      if (BUSY.has(code)) return { id: idOf(item), ok: false, message: 'Someone else is changing this right now. Please try it again.' };
      throw err;
    }
  };
  const worker = async () => {
    while (!fault && next < items.length) {
      const i = next++;
      try {
        results[i] = await one(items[i]!);
      } catch (err) {
        fault ??= { err };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, worker));
  if (fault) throw fault.err;
  return { results, done: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length };
}

const unique = <T>(items: T[], key: (t: T) => string) => {
  const seen = new Set<string>();
  return items.filter((t) => (seen.has(key(t)) ? false : (seen.add(key(t)), true)));
};

export function registerBulkRoutes(app: FastifyInstance, { db, config }: ModuleDeps, guards: Guards) {
  // Never more than half the database connections, so one bulk action can't starve everyone else.
  const width = Math.max(1, Math.min(config.BULK_CONCURRENCY, Math.floor(config.DB_POOL_MAX / 2)));
  app.post('/api/bulk/approve', { preHandler: guards.requireUser }, async (request) => {
    const { requestIds } = parse(bulkApproveSchema, request.body);
    return eachItem(unique(requestIds, (x) => x), (id) => id, (id) => requests.approveRequest(db, config, actorOf(request), id), width);
  });

  app.post('/api/bulk/assign', { preHandler: guards.requireUser }, async (request) => {
    const { items } = parse(bulkAssignSchema, request.body);
    const assetIds = items.map((i) => i.assetId);
    if (new Set(assetIds).size !== assetIds.length) {
      throw new AppError(400, 'BAD_REQUEST', 'The same device is picked for two requests. Pick a different device for each.');
    }
    return eachItem(unique(items, (i) => i.requestId), (i) => i.requestId, (i) => custody.assign(db, config, actorOf(request), i.requestId, i.assetId), width);
  });

  app.post('/api/bulk/return', { preHandler: guards.requireUser }, async (request) => {
    const { requestIds, toRepair, note } = parse(bulkReturnSchema, request.body);
    return eachItem(unique(requestIds, (x) => x), (id) => id, (id) => custody.acceptReturn(db, config, actorOf(request), id, { toRepair, note }), width);
  });

  // A bulk scrap never closes someone's loan as a side effect; units that are out are reported instead.
  app.post('/api/bulk/scrap', { preHandler: guards.requireRoot }, async (request) => {
    const { assetIds, reason } = parse(bulkScrapSchema, request.body);
    return eachItem(unique(assetIds, (x) => x), (id) => id, (id) => custody.scrap(db, actorOf(request), id, reason, { refuseIfOut: true }), width);
  });
}
