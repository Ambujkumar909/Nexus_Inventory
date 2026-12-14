import { sql, type SelectQueryBuilder } from 'kysely';
import {
  AssetStatus,
  MAX_EXPORT_ROWS,
  RequestStatus,
  RequestType,
  RevisionStatus,
  todayInZone,
  type AssetProfile,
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
import { dayAfter, likeContains } from '../../platform/search';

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

type Joined = SelectQueryBuilder<Database & { r: Database['asset_requests']; a: Database['assets'] }, 'r' | 'a', object>;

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

function filteredRequests(db: Executor, f: Omit<RequestListQuery, 'page' | 'pageSize'>): Joined {
  let q = requestBase(db);
  switch (f.view) {
    case 'queue':
      q = q.where('r.status', '<>', RequestStatus.RETURNED);
      // Rejected requests stay out of the way unless asked for (issue L6).
      if (!f.includeRejected && f.status !== RequestStatus.REJECTED) q = q.where('r.status', '<>', RequestStatus.REJECTED);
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
  // A request's category is what was asked for; once a unit is given, the unit's category counts.
  if (f.category) q = q.where(sql`coalesce(a.category, r.category)`, '=', f.category);
  if (f.brand) q = q.where(sql`lower(a.brand)`, '=', f.brand.toLowerCase());
  if (f.q) {
    const like = likeContains(f.q);
    q = q.where((eb) => eb.or([eb('r.search_text', 'like', like), eb('a.search_text', 'like', like)]));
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

function orderedRequests(q: Joined, view: RequestListQuery['view']) {
  const s = q.select([...REQUEST_COLUMNS, ...ASSET_SUMMARY_COLUMNS]);
  if (view === 'loans') return s.orderBy('r.return_date', 'asc').orderBy('r.id', 'asc');
  if (view === 'history') return s.orderBy(sql`coalesce(r.actual_return_date, r.assigned_at) desc`).orderBy('r.id', 'desc');
  return s.orderBy('r.requested_at', 'desc').orderBy('r.id', 'desc');
}

export async function listRequests(db: Executor, query: RequestListQuery): Promise<Page<RequestRow>> {
  const { page, pageSize, ...filters } = query;
  const [rows, count] = await Promise.all([
    orderedRequests(filteredRequests(db, filters), filters.view)
      .limit(pageSize)
      .offset((page - 1) * pageSize)
      .execute(),
    filteredRequests(db, filters)
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .executeTakeFirstOrThrow(),
  ]);
  return { items: rows.map(splitRow), total: Number(count.n), page, pageSize };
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
    base()
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .executeTakeFirstOrThrow(),
  ]);
  const items = rows.map((row) => {
    const { asset_brand, asset_model, asset_category, asset_serial_number, asset_service_id, asset_specs, asset_status, ...rev } = row;
    return { ...(rev as unknown as RevisionRow), asset: toSummary(row.asset_id, row) };
  });
  return { items, total: Number(count.n), page, pageSize };
}

// ---- One unit with its loans

export async function assetProfile(db: Executor, assetId: string): Promise<AssetProfile | undefined> {
  const asset = await db
    .selectFrom('assets')
    .select([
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
    ])
    .where('id', '=', assetId)
    .executeTakeFirst();
  if (!asset) return undefined;
  const loans = await db
    .selectFrom('asset_requests as r')
    .select(REQUEST_COLUMNS)
    .where('r.assigned_asset_id', '=', assetId)
    .orderBy('r.assigned_at', 'desc')
    .orderBy('r.id', 'desc')
    .limit(500)
    .execute();
  return { asset, loans };
}

// ---- Dashboard

export async function dashboard(db: Executor, tz: string): Promise<Dashboard> {
  // Loans due by the end of the day after tomorrow, in the user's days, or already overdue.
  const today = todayInZone(tz);
  const dueBy = dayAfter(dayAfter(today));

  const [statusRows, brandRows, purchaseRows, pendingRequests, pendingRevisions, dueRows] = await Promise.all([
    db
      .selectFrom('assets')
      .select(['category', 'status', (eb) => eb.fn.countAll<string>().as('n')])
      .groupBy(['category', 'status'])
      .execute(),
    db
      .selectFrom('assets')
      .select(['category', 'brand', (eb) => eb.fn.countAll<string>().as('n')])
      .where('status', '<>', AssetStatus.SCRAP)
      .groupBy(['category', 'brand'])
      .execute(),
    db
      .selectFrom('assets')
      .select([sql<string>`to_char(purchase_date, 'YYYY-MM')`.as('month'), 'category', 'brand', (eb) => eb.fn.countAll<string>().as('n')])
      .where('purchase_date', 'is not', null)
      .groupBy([sql`to_char(purchase_date, 'YYYY-MM')`, 'category', 'brand'])
      .orderBy('month')
      .execute(),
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

  const byCategoryStatus = statusRows.map((r) => ({ category: r.category, status: r.status, count: Number(r.n) }));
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
    byCategoryBrand: brandRows.map((r) => ({ category: r.category, brand: r.brand, count: Number(r.n) })),
    purchases: purchaseRows.map((r) => ({ month: r.month, category: r.category, brand: r.brand, count: Number(r.n) })),
    dueLoans: dueRows.map(splitRow),
  };
}
