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
import { cappedCount } from '../../platform/paging';
import { dayAfter, likeContains, lowered, specContains, specToken } from '../../platform/search';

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
  'parent_asset_id',
  'created_at',
  'updated_at',
] as const;

type AssetQuery = SelectQueryBuilder<Database, 'assets', object>;

/** Applies the registry filters. Every filter runs in SQL against indexed columns. */
function filtered(db: Executor, f: Omit<AssetListQuery, 'page' | 'pageSize' | 'sort'>): AssetQuery {
  let q = db.selectFrom('assets') as AssetQuery;
  if (f.q) q = q.where('search_text', 'like', likeContains(f.q));
  if (f.category) q = q.where('category', '=', f.category);
  if (f.brand) q = q.where(sql`lower(brand)`, '=', lowered(f.brand));
  if (f.status === 'IN_SERVICE') q = q.where('status', '<>', AssetStatus.SCRAP);
  else if (f.status) q = q.where('status', '=', f.status);
  // RAM and storage match one spec item exactly; CPU and screen match part of one.
  if (f.ram) q = q.where('spec_tokens', '@>', sql<string[]>`array[${specToken(f.ram)}]::text[]`);
  if (f.storage) q = q.where('spec_tokens', '@>', sql<string[]>`array[${specToken(f.storage)}]::text[]`);
  for (const part of [f.cpu, f.screen]) {
    if (part) q = q.where(sql<boolean>`exists (select 1 from unnest(spec_tokens) t where t like ${specContains(part)})`);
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
    cappedCount(db, filtered(db, filters)),
  ]);
  return { items, ...count, page, pageSize };
}

/** Every unit that matches, for a CSV export. Capped so one export can't take the server down. */
export async function exportAssets(db: Executor, query: AssetListQuery): Promise<{ items: AssetDto[]; truncated: boolean }> {
  const { page: _p, pageSize: _s, sort, ...filters } = query;
  const rows = await sorted(filtered(db, filters), sort).limit(MAX_EXPORT_ROWS + 1).execute();
  return { items: rows.slice(0, MAX_EXPORT_ROWS), truncated: rows.length > MAX_EXPORT_ROWS };
}

/** Unit counts per category and brand, for filter menus. */
export interface AssetCount {
  category: AssetFacet['category'];
  status: AssetDto['status'];
  brand: string;
  /** Purchase month as YYYY-MM, or null when the purchase date is not known. */
  month: string | null;
  count: number;
}

/**
 * Unit counts by category, status, brand and purchase month. The facets and
 * the dashboard are all sums of these rows. Triggers keep them current, so a
 * read touches a few thousand count rows instead of every unit.
 */
export async function countAssets(db: Executor): Promise<AssetCount[]> {
  // Kept up to date by triggers (migration 0007): folded counts plus changes not yet folded.
  const { rows } = await sql<{ category: AssetCategory; status: AssetStatus; brand: string; month: string | null; n: string }>`
    select category, status, brand, to_char(month, 'YYYY-MM') as month, sum(n) as n
    from (select category, status, brand, month, n from asset_counts
          union all
          select category, status, brand, month, n from asset_count_deltas) c
    group by category, status, brand, month
    having sum(n) <> 0`.execute(db);
  return rows.map((r) => ({ category: r.category, status: r.status, brand: r.brand, month: r.month, count: Number(r.n) }));
}

/** Folds pending unit-count changes into the totals. False when another process is already doing it. */
export async function foldAssetCounts(db: Executor): Promise<boolean> {
  const { rows } = await sql<{ folded: boolean }>`select nexus_fold_asset_counts() as folded`.execute(db);
  return rows[0]?.folded ?? false;
}

const byName = new Intl.Collator('en');

/** Units per category and brand, scrapped ones included, in name order. */
export function assetFacets(counts: AssetCount[]): AssetFacet[] {
  const byKey = new Map<string, AssetFacet>();
  for (const c of counts) {
    const key = `${c.category}\u0000${c.brand}`;
    const f = byKey.get(key);
    if (f) f.count += c.count;
    else byKey.set(key, { category: c.category, brand: c.brand, count: c.count });
  }
  return [...byKey.values()].sort((a, b) => byName.compare(a.category, b.category) || byName.compare(a.brand, b.brand));
}

export async function getAsset(db: Executor, id: string): Promise<AssetDto | undefined> {
  return db.selectFrom('assets').select(ASSET_COLUMNS).where('id', '=', id).executeTakeFirst();
}

/** Locks one unit for the rest of the transaction, so two admins can't act on it at once (issue H1). */
export async function lockAsset(trx: Executor, id: string): Promise<AssetDto | undefined> {
  return trx.selectFrom('assets').select(ASSET_COLUMNS).where('id', '=', id).forUpdate().executeTakeFirst();
}

/** Finds a unit by service tag or serial number, ignoring case. Used for replacements. */
export async function findAssetByTag(trx: Executor, tag: string): Promise<AssetDto | undefined> {
  const t = tag.trim();
  if (!t) return undefined;
  return trx
    .selectFrom('assets')
    .select(ASSET_COLUMNS)
    .where((eb) => eb.or([eb(sql`lower(service_id)`, '=', lowered(t)), eb(sql`lower(serial_number)`, '=', lowered(t))]))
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

/**
 * The given serials and service IDs that are already in the inventory, ignoring case.
 * Returns the values exactly as given. Postgres does the case folding, the same way
 * as the unique indexes on lower(serial_number) and lower(service_id).
 */
export async function findExistingKeys(db: Executor, serials: string[], tags: string[]) {
  if (serials.length === 0 && tags.length === 0) return { serials: new Set<string>(), tags: new Set<string>() };
  const { rows } = await sql<{ kind: 's' | 't'; v: string }>`
    select 's' as kind, v from unnest(${sql.val(serials)}::text[]) v
      where exists (select 1 from assets where lower(serial_number) = lower(v))
    union all
    select 't' as kind, v from unnest(${sql.val(tags)}::text[]) v
      where exists (select 1 from assets where lower(service_id) = lower(v))
  `.execute(db);
  return {
    serials: new Set(rows.filter((r) => r.kind === 's').map((r) => r.v)),
    tags: new Set(rows.filter((r) => r.kind === 't').map((r) => r.v)),
  };
}

/** Accessories linked to a main unit, in ID order. */
export async function listAccessories(db: Executor, parentId: string): Promise<AssetDto[]> {
  return db.selectFrom('assets').select(ASSET_COLUMNS).where('parent_asset_id', '=', parentId).orderBy('id').execute() as Promise<AssetDto[]>;
}

/**
 * Locks a main unit's accessories, in ID order. Always called after the main
 * unit itself is locked: the lock order is main unit, then its accessories.
 */
export async function lockAccessories(trx: Executor, parentId: string): Promise<AssetDto[]> {
  return trx.selectFrom('assets').select(ASSET_COLUMNS).where('parent_asset_id', '=', parentId).orderBy('id').forUpdate().execute() as Promise<AssetDto[]>;
}

export async function setParent(trx: Executor, id: string, parentId: string | null) {
  await trx.updateTable('assets').set({ parent_asset_id: parentId }).where('id', '=', id).execute();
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
      parent_asset_id: null,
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
