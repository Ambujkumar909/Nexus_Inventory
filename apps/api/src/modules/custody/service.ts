import { AssetStatus, RequestStatus, RequestType, type AssetDto } from '@nexus/shared';
import type { Config } from '../../config';
import { PG, inTransaction, type Db, type Executor } from '../../db/database';
import type { Actor } from '../../platform/actor';
import { conflict, notFound } from '../../platform/errors';
import * as assets from '../assets';
import { notifyRequest } from '../notifications';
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
 *
 * Accessories linked to a main unit are locked after every main unit the move
 * touches, so the full order is: requests, main units, their accessories.
 * Linking and unlinking (assets module) lock the main unit before the accessory too.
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

const unitName = (a: Pick<AssetDto, 'category' | 'service_id'>) => `${a.category} ${a.service_id}`;

/** Sends a main unit's linked accessories out with it. Ones not on the shelf stay behind, with a note. */
async function sendAccessoriesOut(trx: Executor, parent: AssetDto, employeeId: string, notes: string[]) {
  const linked = await assets.lockAccessories(trx, parent.id);
  const went: string[] = [];
  for (const a of linked) {
    if (a.status === AssetStatus.AVAILABLE) {
      await assets.markAssigned(trx, a.id, employeeId);
      went.push(unitName(a));
    } else {
      notes.push(`${unitName(a)} is ${a.status.toLowerCase()}, so it did not go out with ${parent.service_id}.`);
    }
  }
  if (went.length) notes.push(`Went out with it: ${went.join(', ')}.`);
}

/** Brings back the accessories that went out with a main unit. */
async function bringAccessoriesBack(trx: Executor, parentId: string, notes: string[], unlink = false) {
  const linked = await assets.lockAccessories(trx, parentId);
  const back: string[] = [];
  for (const a of linked) {
    if (a.status === AssetStatus.ASSIGNED) {
      await assets.markAvailable(trx, a.id);
      back.push(unitName(a));
    }
    if (unlink) await assets.setParent(trx, a.id, null);
  }
  if (back.length) notes.push(`Back on the shelf with it: ${back.join(', ')}.`);
  if (unlink && linked.length) notes.push(`Unlinked: ${linked.map(unitName).join(', ')}.`);
}

/**
 * A main unit was lost while out: the accessories that went out with it are
 * lost with it (scrapped and unlinked), not counted as back on the shelf.
 * Ones that stayed behind (on the shelf or in repair) are only unlinked.
 */
async function loseAccessories(trx: Executor, parentId: string, actor: Actor, notes: string[]) {
  const linked = await assets.lockAccessories(trx, parentId);
  const lost: string[] = [];
  for (const a of linked) {
    if (a.status === AssetStatus.ASSIGNED) {
      await assets.markScrapped(trx, a.id, actor);
      lost.push(unitName(a));
    } else {
      await assets.setParent(trx, a.id, null);
    }
  }
  if (lost.length) notes.push(`Lost with it, so also scrapped: ${lost.join(', ')}.`);
  const kept = linked.filter((a) => a.status !== AssetStatus.ASSIGNED);
  if (kept.length) notes.push(`Unlinked and kept: ${kept.map(unitName).join(', ')}.`);
}

export async function assign(db: Db, config: Config, actor: Actor, requestId: string, assetId: string): Promise<CustodyResult> {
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
          ? 'Approve this request before assigning a device.'
          : `This request is already ${req.status.toLowerCase()}.`,
      );
    }
    if (oldPeek && oldPeek.id === assetId) throw conflict('The new device cannot be the one being replaced.');

    const lockedAssets = await lockAssetsInOrder(trx, [assetId, oldPeek?.id]);
    const unit = lockedAssets.get(assetId);
    if (!unit) throw notFound('That device no longer exists.');
    if (unit.status !== AssetStatus.AVAILABLE) {
      throw conflict(`This device is ${unit.status.toLowerCase()} now. Please pick another.`, 'ASSET_UNAVAILABLE');
    }
    if (req.category && unit.category !== req.category) {
      throw conflict(`This request is for a ${req.category}, but that device is a ${unit.category}.`);
    }
    if (unit.parent_asset_id) {
      throw conflict('This accessory is linked to another device and goes out with it. Unlink it first to hand it out on its own.', 'LINKED_ACCESSORY');
    }

    // Replacement: take back the old unit in the same step (issue M3).
    if (replacementTag) {
      const old = oldPeek ? lockedAssets.get(oldPeek.id) : undefined;
      if (!old) {
        notes.push(`No device matches ${replacementTag}, so nothing was taken back.`);
      } else if (old.status === AssetStatus.ASSIGNED) {
        // Under the locks, the open loan must be the one we locked above.
        const oldLoan = await requests.lockOpenLoanForAsset(trx, old.id);
        if (oldLoan?.id !== oldLoanPeek) throw changedUnderUs();
        if (oldLoan) await requests.markRequestReturned(trx, oldLoan.id, actor, `Replaced by ${req.id}`);
        await assets.markMaintenance(trx, old.id, `Returned for replacement (${req.id})`, actor);
        notes.push(`${old.service_id} was taken back and sent for repair.`);
        await bringAccessoriesBack(trx, old.id, notes);
      } else {
        notes.push(`${old.service_id} was already ${old.status.toLowerCase()}, so it was left as it was.`);
      }
    }

    await assets.markAssigned(trx, unit.id, req.employee_id);
    await sendAccessoriesOut(trx, unit, req.employee_id, notes);
    await requests.markRequestAssigned(trx, req.id, unit.id, actor, unit.category);
    await notifyRequest(trx, config, 'assigned', req, unit);
    return { notes };
  });
}

export async function acceptReturn(
  db: Db,
  config: Config,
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
    const notes: string[] = [];
    const unit = await assets.lockAsset(trx, req.assigned_asset_id);
    await requests.markRequestReturned(trx, req.id, actor, options.note?.trim() || null);
    if (unit && unit.status === AssetStatus.ASSIGNED) {
      if (options.toRepair) {
        await assets.markMaintenance(trx, unit.id, options.note?.trim() || `Returned from ${req.id}`, actor);
      } else {
        await assets.markAvailable(trx, unit.id);
      }
    }
    if (unit) await bringAccessoriesBack(trx, unit.id, notes);
    await notifyRequest(trx, config, 'returned', { ...req, return_note: options.note?.trim() || null }, unit);
    return { notes };
  });
}

/**
 * Scrapping a unit that is out on loan also closes that loan (issue M3).
 * refuseIfOut: leave anything that is out with someone alone (bulk scrap),
 * including an accessory that went out with its main unit.
 * accessoriesLost: the unit was lost while out, so the accessories that went
 * out with it are lost too.
 */
export async function scrap(
  db: Db,
  actor: Actor,
  assetId: string,
  reason?: string,
  opts: { refuseIfOut?: boolean; accessoriesLost?: boolean } = {},
): Promise<CustodyResult> {
  return inTransaction(db, async (trx) => {
    const notes: string[] = [];
    const loanPeek = await requests.findOpenLoanIdForAsset(trx, assetId);
    if (loanPeek) await requests.lockRequest(trx, loanPeek);
    const unit = await assets.lockAsset(trx, assetId);
    if (!unit) throw notFound('That device no longer exists.');
    if (unit.status === AssetStatus.SCRAP) throw conflict('This device is already scrapped.');
    // Under the unit's lock, the open loan (if any) must be the one we locked above.
    const loan = await requests.lockOpenLoanForAsset(trx, unit.id);
    if (loan?.id !== loanPeek) throw changedUnderUs();
    if (opts.refuseIfOut && (loan || unit.status === AssetStatus.ASSIGNED)) {
      throw conflict(
        loan
          ? 'This device is out with someone. Take it back first, or scrap it on its own.'
          : 'This accessory is out with the device it is linked to. Take that device back first, or scrap it on its own.',
      );
    }
    if (loan) {
      await requests.markRequestReturned(trx, loan.id, actor, `Device scrapped${reason ? `: ${reason}` : ''}`);
      notes.push(`The open loan ${loan.id} was closed.`);
    }
    // A scrapped main unit keeps no accessories: they come back and are unlinked,
    // unless the unit was lost, when the ones that went out with it are lost too.
    if (opts.accessoriesLost) await loseAccessories(trx, unit.id, actor, notes);
    else await bringAccessoriesBack(trx, unit.id, notes, true);
    await assets.markScrapped(trx, unit.id, actor);
    return { notes };
  });
}
