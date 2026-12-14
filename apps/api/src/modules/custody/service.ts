import { AssetStatus, RequestStatus, RequestType } from '@nexus/shared';
import type { Db } from '../../db/database';
import type { Actor } from '../../platform/actor';
import { conflict, notFound } from '../../platform/errors';
import * as assets from '../assets';
import * as requests from '../requests';

/**
 * Custody: who holds which unit. Every move here touches both a request and a
 * unit, so each runs in one transaction with both rows locked. It either all
 * happens or none of it does (issue H1).
 */

export interface CustodyResult {
  notes: string[];
}

export async function assign(db: Db, actor: Actor, requestId: string, assetId: string): Promise<CustodyResult> {
  return db.transaction().execute(async (trx) => {
    const notes: string[] = [];
    const req = await requests.lockRequest(trx, requestId);
    if (!req) throw notFound('That request no longer exists.');
    if (req.status !== RequestStatus.APPROVED) {
      throw conflict(
        req.status === RequestStatus.PENDING
          ? 'Approve this request before assigning a unit.'
          : `This request is already ${req.status.toLowerCase()}.`,
      );
    }
    const unit = await assets.lockAsset(trx, assetId);
    if (!unit) throw notFound('That unit no longer exists.');
    if (unit.status !== AssetStatus.AVAILABLE) {
      throw conflict(`This unit is ${unit.status.toLowerCase()} now. Please pick another.`, 'ASSET_UNAVAILABLE');
    }
    if (req.category && unit.category !== req.category) {
      throw conflict(`This request is for a ${req.category}, but that unit is a ${unit.category}.`);
    }

    // Replacement: take back the old unit in the same step (issue M3).
    if (req.type === RequestType.REPLACEMENT && req.replacement_service_id) {
      const old = await assets.lockAssetByTag(trx, req.replacement_service_id);
      if (!old) {
        notes.push(`No unit matches ${req.replacement_service_id}, so nothing was taken back.`);
      } else if (old.id === unit.id) {
        throw conflict('The new unit cannot be the one being replaced.');
      } else if (old.status === AssetStatus.ASSIGNED) {
        const oldLoan = await requests.lockOpenLoanForAsset(trx, old.id);
        if (oldLoan) {
          await requests.markRequestReturned(trx, oldLoan.id, actor, `Replaced by ${req.id}`);
        }
        await assets.markMaintenance(trx, old.id, `Returned for replacement (${req.id})`, actor);
        notes.push(`${old.service_id} was taken back and sent for repair.`);
      } else {
        notes.push(`${old.service_id} was already ${old.status.toLowerCase()}, so it was left as it was.`);
      }
    }

    await assets.markAssigned(trx, unit.id, req.employee_id);
    await requests.markRequestAssigned(trx, req.id, unit.id, actor);
    return { notes };
  });
}

export async function acceptReturn(
  db: Db,
  actor: Actor,
  requestId: string,
  options: { toRepair?: boolean; note?: string },
): Promise<CustodyResult> {
  return db.transaction().execute(async (trx) => {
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
  return db.transaction().execute(async (trx) => {
    const notes: string[] = [];
    const unit = await assets.lockAsset(trx, assetId);
    if (!unit) throw notFound('That unit no longer exists.');
    if (unit.status === AssetStatus.SCRAP) throw conflict('This unit is already scrapped.');
    if (unit.status === AssetStatus.ASSIGNED) {
      const loan = await requests.lockOpenLoanForAsset(trx, unit.id);
      if (loan) {
        await requests.markRequestReturned(trx, loan.id, actor, `Unit scrapped${reason ? `: ${reason}` : ''}`);
        notes.push(`The open loan ${loan.id} was closed.`);
      }
    }
    await assets.markScrapped(trx, unit.id, actor);
    return { notes };
  });
}
