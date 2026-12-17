import {
  ACCESSORY_CATEGORIES,
  AssetStatus,
  MAIN_UNIT_CATEGORIES,
  EDITABLE_ASSET_FIELDS,
  RevisionStatus,
  type AssetDto,
  type AssetEditableValues,
  type AssetRevisionDto,
  type RevisionProposalInput,
} from '@nexus/shared';
import type { Db } from '../../db/database';
import type { Actor } from '../../platform/actor';
import { badRequest, conflict, notFound } from '../../platform/errors';
import * as assets from '../assets';

const COLUMNS = [
  'id',
  'asset_id',
  'proposed_by_name',
  'requested_at',
  'old_values',
  'new_values',
  'status',
  'reviewed_by_name',
  'reviewed_at',
  'rejection_reason',
] as const;

type Editable = Partial<AssetEditableValues>;

function pickEditable(asset: AssetDto): AssetEditableValues {
  return {
    brand: asset.brand,
    model: asset.model,
    category: asset.category,
    serial_number: asset.serial_number,
    service_id: asset.service_id,
    specs: asset.specs,
    purchase_date: asset.purchase_date,
  };
}

const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);

const onLoanMessage = (category: string) =>
  `This device is out on loan as a ${category}. Change its category after it comes back.`;

/**
 * Any admin can propose an edit; a Root admin reviews it. Only changed fields
 * are stored, with their values at the time (old_values), so review can tell
 * when the unit has changed since (issue M4).
 */
export async function propose(db: Db, actor: Actor, assetId: string, input: RevisionProposalInput): Promise<AssetRevisionDto> {
  const asset = await assets.getAsset(db, assetId);
  if (!asset) throw notFound('That device no longer exists.');
  if (asset.status === AssetStatus.SCRAP) throw conflict('A scrapped device cannot be edited.');

  const current = pickEditable(asset);
  const proposed: AssetEditableValues = { ...input, purchase_date: input.purchase_date ?? null } as AssetEditableValues;
  const oldValues: Editable = {};
  const newValues: Editable = {};
  for (const field of EDITABLE_ASSET_FIELDS) {
    if (!same(current[field], proposed[field])) {
      (oldValues as Record<string, unknown>)[field] = current[field];
      (newValues as Record<string, unknown>)[field] = proposed[field];
    }
  }
  if (Object.keys(newValues).length === 0) throw badRequest('Nothing was changed.');
  if ('category' in newValues && asset.status === AssetStatus.ASSIGNED) throw conflict(onLoanMessage(asset.category));

  const row = await db
    .insertInto('asset_revisions')
    .values({
      asset_id: assetId,
      proposed_by_id: actor.id,
      proposed_by_name: actor.name,
      old_values: JSON.stringify(oldValues),
      new_values: JSON.stringify(newValues),
      status: RevisionStatus.PENDING,
    })
    .returning(COLUMNS)
    .executeTakeFirstOrThrow();
  return row as AssetRevisionDto;
}

export async function approve(db: Db, actor: Actor, revisionId: string): Promise<AssetRevisionDto> {
  return db.transaction().execute(async (trx) => {
    const rev = await trx.selectFrom('asset_revisions').select(COLUMNS).where('id', '=', revisionId).forUpdate().executeTakeFirst();
    if (!rev) throw notFound('That edit no longer exists.');
    if (rev.status !== RevisionStatus.PENDING) throw conflict(`This edit is already ${rev.status.toLowerCase()}.`);
    const asset = await assets.lockAsset(trx, rev.asset_id);
    if (!asset) throw notFound('That device no longer exists.');

    const current = pickEditable(asset) as Record<string, unknown>;
    const stale = Object.entries(rev.old_values).some(([field, value]) => !same(current[field], value));
    const now = new Date().toISOString();
    if (stale || asset.status === AssetStatus.SCRAP) {
      // The unit changed after this edit was proposed: don't overwrite the newer values.
      await trx
        .updateTable('asset_revisions')
        .set({ status: RevisionStatus.STALE, reviewed_by_id: actor.id, reviewed_by_name: actor.name, reviewed_at: now, rejection_reason: 'The device changed after this edit was proposed.' })
        .where('id', '=', revisionId)
        .execute();
      // Commit the STALE mark, then tell the reviewer.
      return Object.assign((await trx.selectFrom('asset_revisions').select(COLUMNS).where('id', '=', revisionId).executeTakeFirstOrThrow()) as AssetRevisionDto, { stale: true });
    }

    const newCategory = (rev.new_values as Partial<Editable>).category;
    if (newCategory && newCategory !== asset.category) {
      // Its loan was made for this category; changing it now would leave someone holding the wrong kind of device.
      if (asset.status === AssetStatus.ASSIGNED) throw conflict(onLoanMessage(asset.category));
      if (asset.parent_asset_id && !ACCESSORY_CATEGORIES.includes(newCategory)) {
        throw conflict(`This device is linked as an accessory, and a ${newCategory} can't be one. Unlink it first.`);
      }
      if (!MAIN_UNIT_CATEGORIES.includes(newCategory) && (await assets.listAccessories(trx, asset.id)).length > 0) {
        throw conflict(`This device has accessories linked, and a ${newCategory} can't have any. Unlink them first.`);
      }
    }
    await assets.applyEdit(trx, asset.id, rev.new_values as Editable); // unique indexes stop duplicate serials/tags
    await trx
      .updateTable('asset_revisions')
      .set({ status: RevisionStatus.APPROVED, reviewed_by_id: actor.id, reviewed_by_name: actor.name, reviewed_at: now })
      .where('id', '=', revisionId)
      .execute();
    return (await trx.selectFrom('asset_revisions').select(COLUMNS).where('id', '=', revisionId).executeTakeFirstOrThrow()) as AssetRevisionDto;
  });
}

export async function reject(db: Db, actor: Actor, revisionId: string, reason: string): Promise<AssetRevisionDto> {
  return db.transaction().execute(async (trx) => {
    const rev = await trx.selectFrom('asset_revisions').select(['status']).where('id', '=', revisionId).forUpdate().executeTakeFirst();
    if (!rev) throw notFound('That edit no longer exists.');
    if (rev.status !== RevisionStatus.PENDING) throw conflict(`This edit is already ${rev.status.toLowerCase()}.`);
    await trx
      .updateTable('asset_revisions')
      .set({ status: RevisionStatus.REJECTED, reviewed_by_id: actor.id, reviewed_by_name: actor.name, reviewed_at: new Date().toISOString(), rejection_reason: reason })
      .where('id', '=', revisionId)
      .execute();
    return (await trx.selectFrom('asset_revisions').select(COLUMNS).where('id', '=', revisionId).executeTakeFirstOrThrow()) as AssetRevisionDto;
  });
}
