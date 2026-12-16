import { sql } from 'kysely';
import { RequestStatus, type AssetCategory, type AssetRequestDto, type EmployeeRequestInput, type PublicRequestInput, type TrackResult } from '@nexus/shared';
import type { Executor } from '../../db/database';
import type { Actor } from '../../platform/actor';
import { lowered } from '../../platform/search';

export const REQUEST_COLUMNS = [
  'id',
  'employee_id',
  'employee_name',
  'employee_email',
  'type',
  'category',
  'reason',
  'status',
  'requested_at',
  'approved_by_name',
  'approved_at',
  'rejected_by_name',
  'rejected_at',
  'rejection_reason',
  'assigned_asset_id',
  'assigned_at',
  'assigned_by_name',
  'return_date',
  'actual_return_date',
  'return_approved_by_name',
  'return_note',
  'replacement_service_id',
  'verified',
  'cancelled_at',
] as const;

export async function getRequest(db: Executor, id: string): Promise<AssetRequestDto | undefined> {
  return db.selectFrom('asset_requests').select(REQUEST_COLUMNS).where('id', '=', id).executeTakeFirst();
}

export async function lockRequest(trx: Executor, id: string): Promise<AssetRequestDto | undefined> {
  return trx.selectFrom('asset_requests').select(REQUEST_COLUMNS).where('id', '=', id).forUpdate().executeTakeFirst();
}

/** The open loan for a unit, if any. At most one exists (partial unique index). */
export async function lockOpenLoanForAsset(trx: Executor, assetId: string): Promise<AssetRequestDto | undefined> {
  return trx
    .selectFrom('asset_requests')
    .select(REQUEST_COLUMNS)
    .where('assigned_asset_id', '=', assetId)
    .where('status', '=', RequestStatus.ASSIGNED)
    .forUpdate()
    .executeTakeFirst();
}

/**
 * Transaction-scoped locks that serialise public submissions for the same
 * employee ID and the same email. Employee is always locked first, so two
 * submissions can't wait on each other. Released at commit or rollback.
 */
export async function lockPublicLimits(trx: Executor, employeeId: string, email: string): Promise<void> {
  await lockEmployeeRequests(trx, employeeId);
  await sql`select pg_advisory_xact_lock(1002, hashtext(${email.trim().toLowerCase()}))`.execute(trx);
}

/**
 * The per-person lock taken by every new request (public form or signed in)
 * and by starting an offboarding, so the two can't slip past each other.
 * Always taken before the per-email lock. Released at commit or rollback.
 */
export async function lockEmployeeRequests(trx: Executor, employeeId: string): Promise<void> {
  await sql`select pg_advisory_xact_lock(1001, hashtext(${employeeId.trim().toLowerCase()}))`.execute(trx);
}

/** The open loan's request ID for a unit, read without a lock. Used to take locks in a fixed order. */
export async function findOpenLoanIdForAsset(db: Executor, assetId: string): Promise<string | undefined> {
  const r = await db
    .selectFrom('asset_requests')
    .select('id')
    .where('assigned_asset_id', '=', assetId)
    .where('status', '=', RequestStatus.ASSIGNED)
    .executeTakeFirst();
  return r?.id;
}

export async function countOpenForEmployee(db: Executor, employeeId: string): Promise<number> {
  const r = await db
    .selectFrom('asset_requests')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where(sql`lower(employee_id)`, '=', lowered(employeeId.trim()))
    .where('status', 'in', [RequestStatus.PENDING, RequestStatus.APPROVED])
    .executeTakeFirstOrThrow();
  return Number(r.n);
}

export async function countRecentForEmail(db: Executor, email: string): Promise<number> {
  const r = await db
    .selectFrom('asset_requests')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where(sql`lower(employee_email)`, '=', lowered(email))
    .where('requested_at', '>', sql<string>`now() - interval '24 hours'`)
    .executeTakeFirstOrThrow();
  return Number(r.n);
}

/** The database picks the request ID from a sequence (issue H2). Status is always PENDING. */
export async function insertPublicRequest(db: Executor, input: PublicRequestInput, ip: string | null): Promise<AssetRequestDto> {
  return db
    .insertInto('asset_requests')
    .values({
      employee_id: input.employeeId,
      employee_name: input.name,
      employee_email: input.email,
      type: input.type as AssetRequestDto['type'],
      category: input.category as AssetRequestDto['category'],
      reason: input.reason,
      status: RequestStatus.PENDING,
      return_date: input.type === 'TEMPORARY' ? (input.returnDate ?? null) : null,
      replacement_service_id: input.type === 'REPLACEMENT' ? (input.replacementServiceId ?? null) : null,
      submitted_ip: ip,
    })
    .returning(REQUEST_COLUMNS)
    .executeTakeFirstOrThrow();
}

/**
 * Tracking needs both the request ID and the employee ID, so knowing one
 * colleague's ID is not enough to read their request (issue H8). Returns only
 * what the employee needs to see.
 */
export async function track(db: Executor, requestId: string, employeeId: string): Promise<TrackResult | undefined> {
  const row = await db
    .selectFrom('asset_requests')
    .select(['id', 'status', 'type', 'category', 'requested_at', 'return_date', 'employee_name'])
    .where(sql`upper(id)`, '=', requestId.trim().toUpperCase())
    .where(sql`lower(employee_id)`, '=', lowered(employeeId.trim()))
    .executeTakeFirst();
  if (!row) return undefined;
  const { employee_name, ...rest } = row;
  return { ...rest, first_name: employee_name.trim().split(/\s+/)[0] ?? '' };
}

export async function markApproved(trx: Executor, id: string, actor: Actor) {
  await trx
    .updateTable('asset_requests')
    .set({ status: RequestStatus.APPROVED, approved_by_id: actor.id, approved_by_name: actor.name, approved_at: new Date().toISOString() })
    .where('id', '=', id)
    .execute();
}

export async function markRejected(trx: Executor, id: string, actor: Actor, reason: string | null) {
  await trx
    .updateTable('asset_requests')
    .set({
      status: RequestStatus.REJECTED,
      rejected_by_id: actor.id,
      rejected_by_name: actor.name,
      rejected_at: new Date().toISOString(),
      rejection_reason: reason,
    })
    .where('id', '=', id)
    .execute();
}

export async function markAssigned(trx: Executor, id: string, assetId: string, actor: Actor, category: AssetCategory) {
  await trx
    .updateTable('asset_requests')
    .set((eb) => ({
      // A request imported without a category takes the category of the unit it
      // got, so lists filter on one indexed column (see migration 0005).
      category: eb.fn.coalesce('category', eb.val(category)),
      status: RequestStatus.ASSIGNED,
      assigned_asset_id: assetId,
      // The statement's own time, not the transaction's: the offboarding gate runs in this
      // statement, so a loan stamped here can't look older than an offboarding it got past.
      assigned_at: sql<string>`statement_timestamp()`,
      assigned_by_id: actor.id,
      assigned_by_name: actor.name,
    }))
    .where('id', '=', id)
    .execute();
}

export async function markReturned(trx: Executor, id: string, actor: Actor, note: string | null) {
  await trx
    .updateTable('asset_requests')
    .set({
      status: RequestStatus.RETURNED,
      actual_return_date: sql<string>`now()`,
      return_approved_by_id: actor.id,
      return_approved_by_name: actor.name,
      return_note: note,
    })
    .where('id', '=', id)
    .execute();
}

export interface VerifiedEmployee {
  employee_id: string;
  name: string;
  email: string;
}

/** A request from an employee signed in from the directory: who sent it comes from the directory, not the form. */
export async function insertEmployeeRequest(db: Executor, who: VerifiedEmployee, input: EmployeeRequestInput, ip: string | null): Promise<AssetRequestDto> {
  return db
    .insertInto('asset_requests')
    .values({
      employee_id: who.employee_id,
      employee_name: who.name,
      employee_email: who.email,
      type: input.type as AssetRequestDto['type'],
      category: input.category as AssetRequestDto['category'],
      reason: input.reason,
      status: RequestStatus.PENDING,
      return_date: input.type === 'TEMPORARY' ? (input.returnDate ?? null) : null,
      replacement_service_id: input.type === 'REPLACEMENT' ? (input.replacementServiceId ?? null) : null,
      submitted_ip: ip,
      verified: true,
    })
    .returning(REQUEST_COLUMNS)
    .executeTakeFirstOrThrow();
}

/** Every request for one employee ID, newest first. */
export async function listForEmployee(db: Executor, employeeId: string, limit = 100): Promise<AssetRequestDto[]> {
  return db
    .selectFrom('asset_requests')
    .select(REQUEST_COLUMNS)
    .where(sql`lower(employee_id)`, '=', lowered(employeeId.trim()))
    .orderBy('requested_at', 'desc')
    .orderBy('id', 'desc')
    .limit(limit)
    .execute();
}

/** Changes a pending request's details. The caller holds the row lock and has checked it is still pending. */
export async function updatePending(trx: Executor, id: string, input: EmployeeRequestInput) {
  await trx
    .updateTable('asset_requests')
    .set({
      type: input.type as AssetRequestDto['type'],
      category: input.category as AssetRequestDto['category'],
      reason: input.reason,
      return_date: input.type === 'TEMPORARY' ? (input.returnDate ?? null) : null,
      replacement_service_id: input.type === 'REPLACEMENT' ? (input.replacementServiceId ?? null) : null,
    })
    .where('id', '=', id)
    .where('status', '=', RequestStatus.PENDING)
    .execute();
}

export async function markCancelled(trx: Executor, id: string) {
  await trx
    .updateTable('asset_requests')
    .set({ status: RequestStatus.CANCELLED, cancelled_at: new Date().toISOString() })
    .where('id', '=', id)
    .where('status', 'in', [RequestStatus.PENDING, RequestStatus.APPROVED])
    .execute();
}

/**
 * Rejects every pending or approved request for one employee (used when they
 * are offboarded). The update waits on any row another transaction holds, then
 * re-checks the status, so a request handed a unit at that moment is left alone
 * (it shows up as a loan on the checklist instead).
 */
export async function rejectOpenForEmployee(trx: Executor, employeeId: string, actor: Actor, reason: string): Promise<AssetRequestDto[]> {
  return trx
    .updateTable('asset_requests')
    .set({
      status: RequestStatus.REJECTED,
      rejected_by_id: actor.id,
      rejected_by_name: actor.name,
      rejected_at: new Date().toISOString(),
      rejection_reason: reason,
    })
    .where(sql`lower(employee_id)`, '=', lowered(employeeId.trim()))
    .where('status', 'in', [RequestStatus.PENDING, RequestStatus.APPROVED])
    .returning(REQUEST_COLUMNS)
    .execute();
}

/** Loans for one employee: those still open, and those returned since a moment (an offboarding's start). */
export async function loansForEmployee(db: Executor, employeeId: string, returnedSince: string): Promise<AssetRequestDto[]> {
  return db
    .selectFrom('asset_requests')
    .select(REQUEST_COLUMNS)
    .where(sql`lower(employee_id)`, '=', lowered(employeeId.trim()))
    .where((eb) =>
      eb.or([
        eb('status', '=', RequestStatus.ASSIGNED),
        eb.and([eb('status', '=', RequestStatus.RETURNED), eb('actual_return_date', '>=', returnedSince), eb('assigned_asset_id', 'is not', null)]),
      ]),
    )
    .orderBy('assigned_at')
    .orderBy('id')
    .execute();
}

/** Open temporary loans whose return date is on or before the given day (for reminders). */
export async function loansDueBy(db: Executor, day: string, limit = 500): Promise<AssetRequestDto[]> {
  return db
    .selectFrom('asset_requests')
    .select(REQUEST_COLUMNS)
    .where('status', '=', RequestStatus.ASSIGNED)
    .where('return_date', 'is not', null)
    .where('return_date', '<=', day)
    .orderBy('return_date')
    .orderBy('id')
    .limit(limit)
    .execute();
}
