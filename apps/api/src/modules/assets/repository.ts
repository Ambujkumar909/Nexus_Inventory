import { sql } from 'kysely';
import { AssetStatus, type AssetCategory, type AssetDto, type AssetEditableValues } from '@nexus/shared';
import type { Executor } from '../../db/database';
import type { Actor } from '../../platform/actor';

/** The columns the browser sees. Internal *_by_id columns stay on the server. */
export const ASSET_COLUMNS = [
  'id',
  'serial_number',
  'service_id',
  'brand',
  'model',
  'specs',
  'category',
  'status',
  'last_assigned_to',
  'purchase_date',
  'registered_by_name',
  'scrapped_by_name',
  'scrapped_at',
  'maintenance_note',
  'maintenance_at',
  'maintenance_by_name',
  'created_at',
  'updated_at',
] as const;

export async function listAssets(db: Executor): Promise<AssetDto[]> {
  return db.selectFrom('assets').select(ASSET_COLUMNS).orderBy('created_at', 'desc').orderBy('id').execute();
}

export async function getAsset(db: Executor, id: string): Promise<AssetDto | undefined> {
  return db.selectFrom('assets').select(ASSET_COLUMNS).where('id', '=', id).executeTakeFirst();
}

/** Locks one unit for the rest of the transaction, so two admins can't act on it at once (issue H1). */
export async function lockAsset(trx: Executor, id: string): Promise<AssetDto | undefined> {
  return trx.selectFrom('assets').select(ASSET_COLUMNS).where('id', '=', id).forUpdate().executeTakeFirst();
}

/** Finds a unit by service tag or serial number, ignoring case. Used for replacements. */
export async function lockAssetByTag(trx: Executor, tag: string): Promise<AssetDto | undefined> {
  const t = tag.trim().toLowerCase();
  if (!t) return undefined;
  return trx
    .selectFrom('assets')
    .select(ASSET_COLUMNS)
    .where((eb) => eb.or([eb(sql`lower(service_id)`, '=', t), eb(sql`lower(serial_number)`, '=', t)]))
    .forUpdate()
    .executeTakeFirst();
}

export interface NewAsset {
  brand: string;
  model: string;
  category: AssetCategory;
  serial_number: string;
  service_id: string;
  specs: string;
  purchase_date: string | null;
}

export async function insertAsset(db: Executor, asset: NewAsset, actor: Actor): Promise<AssetDto> {
  return db
    .insertInto('assets')
    .values({ ...asset, status: AssetStatus.AVAILABLE, registered_by_id: actor.id, registered_by_name: actor.name })
    .returning(ASSET_COLUMNS)
    .executeTakeFirstOrThrow();
}

/**
 * Inserts many units in one statement. Rows that clash with an existing serial
 * or service ID are skipped by the database, and only rows really saved come
 * back, so the import report never claims a row that wasn't stored (issue H7).
 */
export async function insertAssetsSkippingDuplicates(db: Executor, assets: NewAsset[], actor: Actor): Promise<{ serial_number: string }[]> {
  if (assets.length === 0) return [];
  return db
    .insertInto('assets')
    .values(assets.map((a) => ({ ...a, status: AssetStatus.AVAILABLE, registered_by_id: actor.id, registered_by_name: actor.name })))
    .onConflict((oc) => oc.doNothing())
    .returning(['serial_number'])
    .execute();
}

/** Existing serials and service IDs (lower-cased) among the given values. */
export async function findExistingKeys(db: Executor, serials: string[], tags: string[]) {
  const ls = serials.map((s) => s.toLowerCase());
  const lt = tags.map((s) => s.toLowerCase());
  if (ls.length === 0 && lt.length === 0) return { serials: new Set<string>(), tags: new Set<string>() };
  const rows = await db
    .selectFrom('assets')
    .select([sql<string>`lower(serial_number)`.as('s'), sql<string>`lower(service_id)`.as('t')])
    .where((eb) =>
      eb.or([
        eb(sql`lower(serial_number)`, '=', sql`any(${sql.val(ls)}::text[])`),
        eb(sql`lower(service_id)`, '=', sql`any(${sql.val(lt)}::text[])`),
      ]),
    )
    .execute();
  return { serials: new Set(rows.map((r) => r.s)), tags: new Set(rows.map((r) => r.t)) };
}

export async function markAssigned(trx: Executor, id: string, employeeId: string) {
  await trx.updateTable('assets').set({ status: AssetStatus.ASSIGNED, last_assigned_to: employeeId }).where('id', '=', id).execute();
}

export async function markAvailable(trx: Executor, id: string) {
  await trx
    .updateTable('assets')
    .set({ status: AssetStatus.AVAILABLE, last_assigned_to: null, maintenance_note: null, maintenance_at: null, maintenance_by_id: null, maintenance_by_name: null })
    .where('id', '=', id)
    .execute();
}

export async function markMaintenance(trx: Executor, id: string, note: string, actor: Actor) {
  await trx
    .updateTable('assets')
    .set({
      status: AssetStatus.MAINTENANCE,
      last_assigned_to: null,
      maintenance_note: note,
      maintenance_at: new Date().toISOString(),
      maintenance_by_id: actor.id,
      maintenance_by_name: actor.name,
    })
    .where('id', '=', id)
    .execute();
}

export async function markScrapped(trx: Executor, id: string, actor: Actor) {
  await trx
    .updateTable('assets')
    .set({
      status: AssetStatus.SCRAP,
      last_assigned_to: null,
      scrapped_at: new Date().toISOString(),
      scrapped_by_id: actor.id,
      scrapped_by_name: actor.name,
    })
    .where('id', '=', id)
    .execute();
}

export async function applyEdit(trx: Executor, id: string, values: Partial<AssetEditableValues>) {
  if (Object.keys(values).length === 0) return;
  await trx.updateTable('assets').set(values).where('id', '=', id).execute();
}
