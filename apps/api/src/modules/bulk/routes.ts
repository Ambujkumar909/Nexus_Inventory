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
 * Runs one action per item, each in its own transaction, one after another.
 * One item failing (someone else got there first) doesn't undo the others,
 * and the answer says exactly what happened to each. Unexpected errors still
 * fail the whole call, so a real fault is never shown as a per-item note.
 */
async function eachItem<T>(items: T[], idOf: (t: T) => string, run: (t: T) => Promise<{ notes?: string[] } | unknown>) {
  const results: BulkItemResult[] = [];
  for (const item of items) {
    try {
      const out = (await run(item)) as { notes?: string[] } | undefined;
      results.push({ id: idOf(item), ok: true, ...(out?.notes?.length ? { notes: out.notes } : {}) });
    } catch (err) {
      if (err instanceof AppError && err.statusCode < 500) results.push({ id: idOf(item), ok: false, message: err.message });
      else if ((err as { code?: string }).code === 'NX001') results.push({ id: idOf(item), ok: false, message: 'This person is being offboarded.' });
      else if ((err as { code?: string }).code === '23505') results.push({ id: idOf(item), ok: false, message: 'This unit is already out on another request.' });
      // Held by someone else for too long (or still clashing after retries):
      // this item only failed, and nothing of it was saved. Go on with the rest.
      else if (BUSY.has((err as { code?: string }).code ?? '')) results.push({ id: idOf(item), ok: false, message: 'Someone else is changing this right now. Please try it again.' });
      else throw err;
    }
  }
  return { results, done: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length };
}

const unique = <T>(items: T[], key: (t: T) => string) => {
  const seen = new Set<string>();
  return items.filter((t) => (seen.has(key(t)) ? false : (seen.add(key(t)), true)));
};

export function registerBulkRoutes(app: FastifyInstance, { db, config }: ModuleDeps, guards: Guards) {
  app.post('/api/bulk/approve', { preHandler: guards.requireRoot }, async (request) => {
    const { requestIds } = parse(bulkApproveSchema, request.body);
    return eachItem(unique(requestIds, (x) => x), (id) => id, (id) => requests.approveRequest(db, config, actorOf(request), id));
  });

  app.post('/api/bulk/assign', { preHandler: guards.requireUser }, async (request) => {
    const { items } = parse(bulkAssignSchema, request.body);
    const assetIds = items.map((i) => i.assetId);
    if (new Set(assetIds).size !== assetIds.length) {
      throw new AppError(400, 'BAD_REQUEST', 'The same unit is picked for two requests. Pick a different unit for each.');
    }
    return eachItem(unique(items, (i) => i.requestId), (i) => i.requestId, (i) => custody.assign(db, config, actorOf(request), i.requestId, i.assetId));
  });

  app.post('/api/bulk/return', { preHandler: guards.requireUser }, async (request) => {
    const { requestIds, toRepair, note } = parse(bulkReturnSchema, request.body);
    return eachItem(unique(requestIds, (x) => x), (id) => id, (id) => custody.acceptReturn(db, config, actorOf(request), id, { toRepair, note }));
  });

  // A bulk scrap never closes someone's loan as a side effect; units that are out are reported instead.
  app.post('/api/bulk/scrap', { preHandler: guards.requireRoot }, async (request) => {
    const { assetIds, reason } = parse(bulkScrapSchema, request.body);
    return eachItem(unique(assetIds, (x) => x), (id) => id, (id) => custody.scrap(db, actorOf(request), id, reason, { refuseIfOut: true }));
  });
}
