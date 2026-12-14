import { sql, type SelectQueryBuilder } from 'kysely';
import {
  AssetStatus,
  MAX_EXPORT_ROWS,
  type AssetCategory,
  type AssetDto,
  type AssetEditableValues,
  type AssetFacet,
  type AssetListQuery,
  type Page,
} from '@nexus/shared';
import type { Executor } from '../../db/database';
import type { Database } from '../../db/schema';
import type { Actor } from '../../platform/actor';
import { dayAfter, likeContains, specToken } from '../../platform/search';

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

type AssetQuery = SelectQueryBuilder<Database, 'assets', object>;

/** Applies the registry filters. Every filter runs in SQL against indexed columns. */
function filtered(db: Executor, f: Omit<AssetListQuery, 'page' | 'pageSize' | 'sort'>): AssetQuery {
  let q = db.selectFrom('assets') as AssetQuery;
  if (f.q) q = q.where('search_text', 'like', likeContains(f.q));
  if (f.category) q = q.where('category', '=', f.category);
  if (f.brand) q = q.where(sql`lower(brand)`, '=', f.brand.toLowerCase());
  if (f.status === 'IN_SERVICE') q = q.where('status', '<>', AssetStatus.SCRAP);
  else if (f.status) q = q.where('status', '=', f.status);
  // RAM and storage match one spec item exactly; CPU and screen match part of one.
  if (f.ram) q = q.where('spec_tokens', '@>', sql<string[]>`array[${specToken(f.ram)}]::text[]`);
  if (f.storage) q = q.where('spec_tokens', '@>', sql<string[]>`array[${specToken(f.storage)}]::text[]`);
  for (const part of [f.cpu, f.screen]) {
    if (part) q = q.where(sql<boolean>`exists (select 1 from unnest(spec_tokens) t where t like ${likeContains(specToken(part))})`);
  }
  if (f.purchasedFrom) q = q.where('purchase_date', '>=', f.purchasedFrom);
  if (f.purchasedTo) q = q.where('purchase_date', '<=', f.purchasedTo);
  if (f.scrappedFrom) q = q.where('scrapped_at', '>=', sql<string>`(${f.scrappedFrom}::timestamp at time zone ${f.tz})`);
  if (f.scrappedTo) q = q.where('scrapped_at', '<', sql<string>`(${dayAfter(f.scrappedTo)}::timestamp at time zone ${f.tz})`);
  return q;
}

function sorted(q: AssetQuery, sort: AssetListQuery['sort']) {
  const s = q.select(ASSET_COLUMNS);
  switch (sort) {
    case 'oldest':
      return s.orderBy('created_at', 'asc').orderBy('id', 'asc');
    case 'purchase_desc':
      return s.orderBy(sql`purchase_date desc nulls last`).orderBy('id', 'desc');
    case 'purchase_asc':
      return s.orderBy(sql`purchase_date asc nulls last`).orderBy('id', 'asc');
    case 'scrapped_desc':
      return s.orderBy(sql`scrapped_at desc nulls last`).orderBy('id', 'desc');
    default:
      return s.orderBy('created_at', 'desc').orderBy('id', 'desc');
  }
}

/** One page of the registry and the number of units that match. */
export async function listAssets(db: Executor, query: AssetListQuery): Promise<Page<AssetDto>> {
  const { page, pageSize, sort, ...filters } = query;
  const [items, count] = await Promise.all([
    sorted(filtered(db, filters), sort)
      .limit(pageSize)
      .offset((page - 1) * pageSize)
      .execute(),
    filtered(db, filters)
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .executeTakeFirstOrThrow(),
  ]);
  return { items, total: Number(count.n), page, pageSize };
}

/** Every unit that matches, for a CSV export. Capped so one export can't take the server down. */
export async function exportAssets(db: Executor, query: AssetListQuery): Promise<{ items: AssetDto[]; truncated: boolean }> {
  const { page: _p, pageSize: _s, sort, ...filters } = query;
  const rows = await sorted(filtered(db, filters), sort).limit(MAX_EXPORT_ROWS + 1).execute();
  return { items: rows.slice(0, MAX_EXPORT_ROWS), truncated: rows.length > MAX_EXPORT_ROWS };
}

/** Unit counts per category and brand, for filter menus. */
export async function assetFacets(db: Executor, inServiceOnly = false): Promise<AssetFacet[]> {
  let q = db.selectFrom('assets').select(['category', 'brand', (eb) => eb.fn.countAll<string>().as('n')]);
  if (inServiceOnly) q = q.where('status', '<>', AssetStatus.SCRAP);
  const rows = await q.groupBy(['category', 'brand']).orderBy('category').orderBy('brand').execute();
  return rows.map((r) => ({ category: r.category, brand: r.brand, count: Number(r.n) }));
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
