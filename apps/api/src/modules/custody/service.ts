import { AssetStatus, RequestStatus, RequestType } from '@nexus/shared';
import { PG, inTransaction, type Db, type Executor } from '../../db/database';
import type { Actor } from '../../platform/actor';
import { conflict, notFound } from '../../platform/errors';
import * as assets from '../assets';
import * as requests from '../requests';

/**
 * Custody: who holds which unit. Every move here touches both a request and a
 * unit, so each runs in one transaction with both rows locked. It either all
 * happens or none of it does (issue H1).
 *
 * Lock order is the same everywhere, so two moves on the same rows wait for
 * each other instead of deadlocking: requests first (in ID order), then units
 * (in ID order). Where we need to know which rows to lock, we read them
 * without a lock first, lock them in order, then check again under the lock.
 * If a row changed in between, the transaction is retried by inTransaction().
 */

export interface CustodyResult {
  notes: string[];
}

/** Thrown when a row changed between the unlocked read and the lock; inTransaction() retries. */
function changedUnderUs(): Error {
  return Object.assign(new Error('Row changed while taking locks'), { code: PG.SERIALIZATION_FAILURE });
}

async function lockRequestsInOrder(trx: Executor, ids: (string | undefined)[]) {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))].sort();
  const locked = new Map<string, Awaited<ReturnType<typeof requests.lockRequest>>>();
  for (const id of unique) locked.set(id, await requests.lockRequest(trx, id));
  return locked;
}

async function lockAssetsInOrder(trx: Executor, ids: (string | undefined)[]) {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))].sort();
  const locked = new Map<string, Awaited<ReturnType<typeof assets.lockAsset>>>();
  for (const id of unique) locked.set(id, await assets.lockAsset(trx, id));
  return locked;
}

export async function assign(db: Db, actor: Actor, requestId: string, assetId: string): Promise<CustodyResult> {
  return inTransaction(db, async (trx) => {
    const notes: string[] = [];

    // Read (unlocked) what a replacement will touch, so every lock is taken in order.
    const peek = await requests.getRequest(trx, requestId);
    if (!peek) throw notFound('That request no longer exists.');
    const replacementTag = peek.type === RequestType.REPLACEMENT ? peek.replacement_service_id : null;
    const oldPeek = replacementTag ? await assets.findAssetByTag(trx, replacementTag) : undefined;
    const oldLoanPeek = oldPeek ? await requests.findOpenLoanIdForAsset(trx, oldPeek.id) : undefined;

    const lockedRequests = await lockRequestsInOrder(trx, [requestId, oldLoanPeek]);
    const req = lockedRequests.get(requestId);
    if (!req) throw notFound('That request no longer exists.');
    if (req.status !== RequestStatus.APPROVED) {
      throw conflict(
        req.status === RequestStatus.PENDING
          ? 'Approve this request before assigning a unit.'
          : `This request is already ${req.status.toLowerCase()}.`,
      );
    }
    if (oldPeek && oldPeek.id === assetId) throw conflict('The new unit cannot be the one being replaced.');

    const lockedAssets = await lockAssetsInOrder(trx, [assetId, oldPeek?.id]);
    const unit = lockedAssets.get(assetId);
    if (!unit) throw notFound('That unit no longer exists.');
    if (unit.status !== AssetStatus.AVAILABLE) {
      throw conflict(`This unit is ${unit.status.toLowerCase()} now. Please pick another.`, 'ASSET_UNAVAILABLE');
    }
    if (req.category && unit.category !== req.category) {
      throw conflict(`This request is for a ${req.category}, but that unit is a ${unit.category}.`);
    }

    // Replacement: take back the old unit in the same step (issue M3).
    if (replacementTag) {
      const old = oldPeek ? lockedAssets.get(oldPeek.id) : undefined;
      if (!old) {
        notes.push(`No unit matches ${replacementTag}, so nothing was taken back.`);
      } else if (old.status === AssetStatus.ASSIGNED) {
        // Under the locks, the open loan must be the one we locked above.
        const oldLoan = await requests.lockOpenLoanForAsset(trx, old.id);
        if (oldLoan?.id !== oldLoanPeek) throw changedUnderUs();
        if (oldLoan) await requests.markRequestReturned(trx, oldLoan.id, actor, `Replaced by ${req.id}`);
        await assets.markMaintenance(trx, old.id, `Returned for replacement (${req.id})`, actor);
        notes.push(`${old.service_id} was taken back and sent for repair.`);
      } else {
        notes.push(`${old.service_id} was already ${old.status.toLowerCase()}, so it was left as it was.`);
      }
    }

    await assets.markAssigned(trx, unit.id, req.employee_id);
    await requests.markRequestAssigned(trx, req.id, unit.id, actor, unit.category);
    return { notes };
  });
}

export async function acceptReturn(
  db: Db,
  actor: Actor,
  requestId: string,
  options: { toRepair?: boolean; note?: string },
): Promise<CustodyResult> {
  return inTransaction(db, async (trx) => {
    const req = await requests.lockRequest(trx, requestId);
    if (!req) throw notFound('That request no longer exists.');
    if (req.status !== RequestStatus.ASSIGNED || !req.assigned_asset_id) {
      throw conflict(`This request is ${req.status.toLowerCase()}, so there is nothing to return.`);
    }
    const unit = await assets.lockAsset(trx, req.assigned_asset_id);
    await requests.markRequestReturned(trx, req.id, actor, options.note?.trim() || null);
    if (unit && unit.status === AssetStatus.ASSIGNED) {
      if (options.toRepair) {
        await assets.markMaintenance(trx, unit.id, options.note?.trim() || `Returned from ${req.id}`, actor);
      } else {
        await assets.markAvailable(trx, unit.id);
      }
    }
    return { notes: [] };
  });
}

/** Scrapping a unit that is out on loan also closes that loan (issue M3). */
export async function scrap(db: Db, actor: Actor, assetId: string, reason?: string): Promise<CustodyResult> {
  return inTransaction(db, async (trx) => {
    const notes: string[] = [];
    const loanPeek = await requests.findOpenLoanIdForAsset(trx, assetId);
    if (loanPeek) await requests.lockRequest(trx, loanPeek);
    const unit = await assets.lockAsset(trx, assetId);
    if (!unit) throw notFound('That unit no longer exists.');
    if (unit.status === AssetStatus.SCRAP) throw conflict('This unit is already scrapped.');
    // Under the unit's lock, the open loan (if any) must be the one we locked above.
    const loan = await requests.lockOpenLoanForAsset(trx, unit.id);
    if (loan?.id !== loanPeek) throw changedUnderUs();
    if (loan) {
      await requests.markRequestReturned(trx, loan.id, actor, `Unit scrapped${reason ? `: ${reason}` : ''}`);
      notes.push(`The open loan ${loan.id} was closed.`);
    }
    await assets.markScrapped(trx, unit.id, actor);
    return { notes };
  });
}
