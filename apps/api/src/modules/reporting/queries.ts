import { sql, type SelectQueryBuilder } from 'kysely';
import { touchesSuperAdmin } from '../audit';
import {
  AssetStatus,
  MAX_EXPORT_ROWS,
  RequestStatus,
  RequestType,
  RevisionStatus,
  todayInZone,
  type AssetProfile,
  type AuditEventDto,
  type AssetSummary,
  type Dashboard,
  type Page,
  type RequestListQuery,
  type RequestRow,
  type RevisionListQuery,
  type RevisionRow,
} from '@nexus/shared';
import type { Executor } from '../../db/database';
import type { Database } from '../../db/schema';
import type { Snapshot } from '../../platform/changes';
import { cappedCount } from '../../platform/paging';
import type { AssetCount } from '../assets';
import { dayAfter, likeContains, lowered } from '../../platform/search';

/**
 * Reporting reads across modules to build the lists and the dashboard.
 * It never writes: every change still goes through the module that owns the table.
 */

const REQUEST_COLUMNS = [
  'r.id',
  'r.employee_id',
  'r.employee_name',
  'r.employee_email',
  'r.type',
  'r.category',
  'r.reason',
  'r.status',
  'r.requested_at',
  'r.approved_by_name',
  'r.approved_at',
  'r.rejected_by_name',
  'r.rejected_at',
  'r.rejection_reason',
  'r.assigned_asset_id',
  'r.assigned_at',
  'r.assigned_by_name',
  'r.return_date',
  'r.actual_return_date',
  'r.return_approved_by_name',
  'r.return_note',
  'r.replacement_service_id',
  'r.verified',
  'r.cancelled_at',
] as const;

const ASSET_SUMMARY_COLUMNS = [
  'a.brand as asset_brand',
  'a.model as asset_model',
  'a.category as asset_category',
  'a.serial_number as asset_serial_number',
  'a.service_id as asset_service_id',
  'a.specs as asset_specs',
  'a.status as asset_status',
] as const;

type JoinedDb = Database & { r: Database['asset_requests']; a: Database['assets'] };
type Joined = SelectQueryBuilder<JoinedDb, 'r' | 'a', object>;

interface AssetColumns {
  asset_brand: string | null;
  asset_model: string | null;
  asset_category: AssetSummary['category'] | null;
  asset_serial_number: string | null;
  asset_service_id: string | null;
  asset_specs: string | null;
  asset_status: AssetSummary['status'] | null;
}

function toSummary(id: string | null, r: AssetColumns): AssetSummary | null {
  if (!id || r.asset_brand === null) return null;
  return {
    id,
    brand: r.asset_brand,
    model: r.asset_model ?? '',
    category: r.asset_category!,
    serial_number: r.asset_serial_number ?? '',
    service_id: r.asset_service_id ?? '',
    specs: r.asset_specs ?? '',
    status: r.asset_status!,
  };
}

function splitRow<T extends AssetColumns & { assigned_asset_id: string | null }>(row: T): RequestRow {
  const { asset_brand, asset_model, asset_category, asset_serial_number, asset_service_id, asset_specs, asset_status, ...request } = row;
  return {
    ...(request as unknown as RequestRow),
    asset: toSummary(row.assigned_asset_id, row),
  };
}

function requestBase(db: Executor): Joined {
  return db
    .selectFrom('asset_requests as r')
    .leftJoin('assets as a', 'a.id', 'r.assigned_asset_id') as unknown as Joined;
}

/** Statuses the queue shows: everything not yet closed. */
const QUEUE_STATUSES = [RequestStatus.PENDING, RequestStatus.APPROVED, RequestStatus.ASSIGNED];

/**
 * The filters of a request list. Only the brand filter reads the joined unit,
 * so a count or a page of IDs without it skips the join to assets.
 */
function filteredRequests(db: Executor, f: Omit<RequestListQuery, 'page' | 'pageSize'>, withoutUnit = false): Joined {
  const needsUnit = !withoutUnit || !!f.brand;
  let q = needsUnit ? requestBase(db) : (db.selectFrom('asset_requests as r') as unknown as Joined);
  switch (f.view) {
    case 'queue':
      // Rejected and cancelled requests stay out of the way unless asked for (issue L6).
      // Listed statuses, not "<>", so Postgres can use the queue's partial index.
      q = q.where(
        'r.status',
        'in',
        f.includeRejected || f.status === RequestStatus.REJECTED || f.status === RequestStatus.CANCELLED
          ? [...QUEUE_STATUSES, RequestStatus.REJECTED, RequestStatus.CANCELLED]
          : QUEUE_STATUSES,
      );
      break;
    case 'loans':
      q = q.where('r.status', '=', RequestStatus.ASSIGNED).where('r.type', '=', RequestType.TEMPORARY);
      break;
    case 'history':
      q = q.where('r.status', 'in', [RequestStatus.ASSIGNED, RequestStatus.RETURNED]).where('r.assigned_asset_id', 'is not', null);
      break;
    case 'all':
      break;
  }
  if (f.status) q = q.where('r.status', '=', f.status);
  if (f.type) q = q.where('r.type', '=', f.type);
  // A request's category is what was asked for, and a unit handed out on it must match.
  // Requests imported without one take their unit's category when it is handed out
  // (migration 0005 filled in the old ones), so this is one indexed column.
  if (f.category) q = q.where('r.category', '=', f.category);
  if (f.brand) q = q.where(sql`lower(a.brand)`, '=', lowered(f.brand));
  if (f.q) {
    // The request's own text, or the text of the unit it got. Written as two
    // indexed lookups: an OR across the join made Postgres scan every request.
    const like = likeContains(f.q);
    q = q.where((eb) =>
      eb.or([
        eb('r.search_text', 'like', like),
        eb('r.assigned_asset_id', '=', sql<string>`any(array(select id from assets where search_text like ${like}))`),
      ]),
    );
  }
  if (f.from || f.to) {
    const from = f.from ? sql<string>`(${f.from}::timestamp at time zone ${f.tz})` : null;
    const to = f.to ? sql<string>`(${dayAfter(f.to)}::timestamp at time zone ${f.tz})` : null;
    if (f.view === 'history') {
      // Matches when the unit was handed over or given back inside the range.
      q = q.where((eb) =>
        eb.or(
          (['r.assigned_at', 'r.actual_return_date'] as const).map((col) =>
            eb.and([eb(col, 'is not', null), ...(from ? [eb(col, '>=', from)] : []), ...(to ? [eb(col, '<', to)] : [])]),
          ),
        ),
      );
    } else if (f.view === 'loans') {
      if (f.from) q = q.where('r.return_date', '>=', f.from);
      if (f.to) q = q.where('r.return_date', '<=', f.to);
    } else {
      if (from) q = q.where('r.requested_at', '>=', from);
      if (to) q = q.where('r.requested_at', '<', to);
    }
  }
  return q;
}

function ordered<O>(q: SelectQueryBuilder<JoinedDb, 'r' | 'a', O>, view: RequestListQuery['view']) {
  if (view === 'loans') return q.orderBy('r.return_date', 'asc').orderBy('r.id', 'asc');
  if (view === 'history') return q.orderBy(sql`coalesce(r.actual_return_date, r.assigned_at) desc`).orderBy('r.id', 'desc');
  return q.orderBy('r.requested_at', 'desc').orderBy('r.id', 'desc');
}

function orderedRequests(q: Joined, view: RequestListQuery['view']) {
  return ordered(q.select([...REQUEST_COLUMNS, ...ASSET_SUMMARY_COLUMNS]), view);
}

export async function listRequests(db: Executor, query: RequestListQuery): Promise<Page<RequestRow>> {
  const { page, pageSize, ...filters } = query;
  // Find the page's IDs first, from the request table alone, and only then read
  // those rows with their units. A deep page then walks an index instead of
  // reading and joining every row it skips (found at 1M requests under load).
  const pageIds = ordered(filteredRequests(db, filters, true).select('r.id'), filters.view)
    .limit(pageSize)
    .offset((page - 1) * pageSize);
  const [rows, count] = await Promise.all([
    orderedRequests(requestBase(db).where('r.id', 'in', pageIds), filters.view).execute(),
    cappedCount(db, filteredRequests(db, filters, true)),
  ]);
  return { items: rows.map(splitRow), ...count, page, pageSize };
}

export async function exportRequests(db: Executor, query: RequestListQuery): Promise<{ items: RequestRow[]; truncated: boolean }> {
  const { page: _page, pageSize: _size, ...filters } = query;
  const rows = await orderedRequests(filteredRequests(db, filters), filters.view)
    .limit(MAX_EXPORT_ROWS + 1)
    .execute();
  return { items: rows.slice(0, MAX_EXPORT_ROWS).map(splitRow), truncated: rows.length > MAX_EXPORT_ROWS };
}

export async function getRequestRow(db: Executor, id: string): Promise<RequestRow | undefined> {
  const row = await orderedRequests(requestBase(db).where('r.id', '=', id), 'all').executeTakeFirst();
  return row ? splitRow(row) : undefined;
}

// ---- Revisions

const REVISION_COLUMNS = [
  'v.id',
  'v.asset_id',
  'v.proposed_by_name',
  'v.requested_at',
  'v.old_values',
  'v.new_values',
  'v.status',
  'v.reviewed_by_name',
  'v.reviewed_at',
  'v.rejection_reason',
] as const;

export async function listRevisions(db: Executor, query: RevisionListQuery): Promise<Page<RevisionRow>> {
  const { page, pageSize, view, status, q: text } = query;
  const base = () => {
    let q = db.selectFrom('asset_revisions as v').leftJoin('assets as a', 'a.id', 'v.asset_id');
    q = view === 'pending' ? q.where('v.status', '=', RevisionStatus.PENDING) : q.where('v.status', '<>', RevisionStatus.PENDING);
    if (status) q = q.where('v.status', '=', status);
    if (text) {
      const like = likeContains(text);
      q = q.where((eb) => eb.or([eb('a.search_text', 'like', like), eb(sql`lower(coalesce(v.proposed_by_name, ''))`, 'like', like)]));
    }
    return q;
  };
  const [rows, count] = await Promise.all([
    base()
      .select([...REVISION_COLUMNS, ...ASSET_SUMMARY_COLUMNS])
      .orderBy(view === 'pending' ? 'v.requested_at' : sql`coalesce(v.reviewed_at, v.requested_at)`, view === 'pending' ? 'asc' : 'desc')
      .orderBy('v.id')
      .limit(pageSize)
      .offset((page - 1) * pageSize)
      .execute(),
    cappedCount(db, base()),
  ]);
  const items = rows.map((row) => {
    const { asset_brand, asset_model, asset_category, asset_serial_number, asset_service_id, asset_specs, asset_status, ...rev } = row;
    return { ...(rev as unknown as RevisionRow), asset: toSummary(row.asset_id, row) };
  });
  return { items, ...count, page, pageSize };
}

// ---- One unit with its loans

const PROFILE_ASSET_COLUMNS = [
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

export async function assetProfile(db: Executor, assetId: string): Promise<AssetProfile | undefined> {
  // The reads go out together: one wait for a database connection instead of several.
  const [asset, loans, accessories] = await Promise.all([
    db.selectFrom('assets').select(PROFILE_ASSET_COLUMNS).where('id', '=', assetId).executeTakeFirst(),
    db
      .selectFrom('asset_requests as r')
      .select(REQUEST_COLUMNS)
      .where('r.assigned_asset_id', '=', assetId)
      .orderBy('r.assigned_at', 'desc')
      .orderBy('r.id', 'desc')
      .limit(500)
      .execute(),
    db.selectFrom('assets').select(PROFILE_ASSET_COLUMNS).where('parent_asset_id', '=', assetId).orderBy('category').orderBy('id').execute(),
  ]);
  if (!asset) return undefined;
  const parent = asset.parent_asset_id
    ? await db.selectFrom('assets').select(PROFILE_ASSET_COLUMNS).where('id', '=', asset.parent_asset_id).executeTakeFirst()
    : undefined;
  return { asset, loans, accessories, parent: parent ?? null };
}

// ---- Dashboard

/** Adds up counts that share a key, keeping first-seen order. */
function sumBy<T extends { count: number }, K extends readonly string[], R>(
  rows: T[],
  key: (row: T) => K,
  make: (key: K, count: number) => R,
): R[] {
  const totals = new Map<string, { key: K; count: number }>();
  for (const row of rows) {
    const k = key(row);
    const id = k.join('\u0000');
    const t = totals.get(id);
    if (t) t.count += row.count;
    else totals.set(id, { key: k, count: row.count });
  }
  return [...totals.values()].map((t) => make(t.key, t.count));
}

export async function dashboard(db: Executor, tz: string, unitCounts: Snapshot<AssetCount[]>): Promise<Dashboard> {
  // Loans due by the end of the day after tomorrow, in the user's days, or already overdue.
  const today = todayInZone(tz);
  const dueBy = dayAfter(dayAfter(today));

  const [counts, pendingRequests, pendingRevisions, dueRows] = await Promise.all([
    unitCounts.get(),
    db
      .selectFrom('asset_requests')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('status', '=', RequestStatus.PENDING)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom('asset_revisions')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('status', '=', RevisionStatus.PENDING)
      .executeTakeFirstOrThrow(),
    orderedRequests(
      requestBase(db)
        .where('r.status', '=', RequestStatus.ASSIGNED)
        .where('r.type', '=', RequestType.TEMPORARY)
        .where('r.return_date', '<=', dueBy),
      'loans',
    )
      .limit(200)
      .execute(),
  ]);

  const byCategoryStatus = sumBy(counts, (c) => [c.category, c.status] as const, ([category, status], count) => ({ category, status, count }));
  const byCategoryBrand = sumBy(
    counts.filter((c) => c.status !== AssetStatus.SCRAP),
    (c) => [c.category, c.brand] as const,
    ([category, brand], count) => ({ category, brand, count }),
  );
  const purchases = sumBy(
    counts.filter((c): c is AssetCount & { month: string } => c.month !== null),
    (c) => [c.month, c.category, c.brand] as const,
    ([month, category, brand], count) => ({ month, category, brand, count }),
  ).sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0));
  const sum = (pred: (r: (typeof byCategoryStatus)[number]) => boolean) => byCategoryStatus.filter(pred).reduce((n, r) => n + r.count, 0);

  return {
    cards: {
      totalAssets: sum((r) => r.status !== AssetStatus.SCRAP),
      availableAssets: sum((r) => r.status === AssetStatus.AVAILABLE),
      assignedAssets: sum((r) => r.status === AssetStatus.ASSIGNED),
      maintenanceAssets: sum((r) => r.status === AssetStatus.MAINTENANCE),
      scrappedAssets: sum((r) => r.status === AssetStatus.SCRAP),
      pendingRequests: Number(pendingRequests.n),
      pendingRevisions: Number(pendingRevisions.n),
    },
    byCategoryStatus,
    byCategoryBrand,
    purchases,
    dueLoans: dueRows.map(splitRow),
  };
}

const TIMELINE_LIMIT = 500;

/**
 * Everything that happened to one unit, newest first, from the audit log: the
 * unit's own changes, every request it was handed out on (from submission to
 * return), and every proposed edit. Capped at 500 events.
 */
export async function assetTimeline(db: Executor, assetId: string, viewerRole?: string): Promise<AuditEventDto[] | undefined> {
  const exists = await db.selectFrom('assets').select('id').where('id', '=', assetId).executeTakeFirst();
  if (!exists) return undefined;
  // Three separate lookups on (entity_type, entity_id), merged here. One query
  // with OR made Postgres walk the whole log newest first, which timed out on a
  // large log (about a second idle, 30 s under load, for 1.4 million events).
  const newest = (q: ReturnType<typeof events>) => q.orderBy('e.id', 'desc').limit(TIMELINE_LIMIT).execute();
  const hide = viewerRole !== 'SUPER_ADMIN';
  const events = () => {
    const q = db.selectFrom('audit_events as e').select(['e.id', 'e.at', 'e.actor_type', 'e.actor_id', 'e.actor_name', 'e.action', 'e.entity_type', 'e.entity_id', 'e.before', 'e.after']);
    return hide ? q.where(sql<boolean>`NOT ${touchesSuperAdmin('e.actor_id', 'e.entity_type', 'e.entity_id')}`) : q;
  };
  const groups = await Promise.all([
    newest(events().where('e.entity_type', '=', 'assets').where('e.entity_id', '=', assetId)),
    newest(
      events()
        .where('e.entity_type', '=', 'asset_requests')
        .where('e.entity_id', 'in', db.selectFrom('asset_requests').select('id').where('assigned_asset_id', '=', assetId)),
    ),
    newest(
      events()
        .where('e.entity_type', '=', 'asset_revisions')
        .where('e.entity_id', 'in', db.selectFrom('asset_revisions').select(sql<string>`id::text`.as('id')).where('asset_id', '=', assetId)),
    ),
  ]);
  const rows = groups.flat().sort((a, b) => (BigInt(b.id) > BigInt(a.id) ? 1 : BigInt(b.id) < BigInt(a.id) ? -1 : 0));
  return rows.slice(0, TIMELINE_LIMIT) as AuditEventDto[];
}
