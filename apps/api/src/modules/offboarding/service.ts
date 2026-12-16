import { sql } from 'kysely';
import { AssetStatus, OffboardingStatus, RequestStatus, type AssetDto, type OffboardingStartInput } from '@nexus/shared';
import type { Db, Executor } from '../../db/database';
import type { Actor } from '../../platform/actor';
import { badRequest, conflict, notFound } from '../../platform/errors';
import * as assets from '../assets';
import * as custody from '../custody';
import * as employees from '../employees';
import * as requests from '../requests';

const COLUMNS = [
  'id',
  'employee_id',
  'employee_name',
  'last_day',
  'note',
  'status',
  'started_by_name',
  'started_at',
  'closed_by_name',
  'closed_at',
] as const;

export interface OffboardingDto {
  id: string;
  employee_id: string;
  employee_name: string;
  last_day: string | null;
  note: string | null;
  status: OffboardingStatus;
  started_by_name: string | null;
  started_at: string;
  closed_by_name: string | null;
  closed_at: string | null;
}

/** The note written on a loan closed because its unit was lost. The checklist reads it back. */
export const LOST_PREFIX = 'Lost during offboarding';

export type ItemState = 'OUT' | 'RETURNED' | 'LOST';

export interface ChecklistItem {
  request_id: string;
  state: ItemState;
  assigned_at: string | null;
  returned_at: string | null;
  return_note: string | null;
  unit: Pick<AssetDto, 'id' | 'brand' | 'model' | 'category' | 'service_id' | 'serial_number' | 'status'> | null;
  /** Accessories that went out with this unit (still linked to it). */
  accessories: Pick<AssetDto, 'id' | 'category' | 'service_id' | 'status'>[];
}

const pickUnit = (a: AssetDto) => ({ id: a.id, brand: a.brand, model: a.model, category: a.category, service_id: a.service_id, serial_number: a.serial_number, status: a.status });

async function getOne(db: Executor, id: string): Promise<OffboardingDto | undefined> {
  return db.selectFrom('offboardings').select(COLUMNS).where('id', '=', id).executeTakeFirst() as Promise<OffboardingDto | undefined>;
}

/**
 * The checklist: every unit the person holds, plus what came back since the
 * offboarding started. Worked out from the loans each time, so it is always
 * what the inventory says.
 */
export async function checklist(db: Executor, o: OffboardingDto): Promise<ChecklistItem[]> {
  const loans = await requests.loansForEmployee(db, o.employee_id, o.started_at);
  return Promise.all(
    loans.map(async (loan) => {
      const unit = loan.assigned_asset_id ? await assets.getAsset(db, loan.assigned_asset_id) : undefined;
      const linked = unit ? await assets.listAccessories(db, unit.id) : [];
      const state: ItemState =
        loan.status === RequestStatus.ASSIGNED ? 'OUT' : loan.return_note?.includes(LOST_PREFIX) ? 'LOST' : 'RETURNED';
      return {
        request_id: loan.id,
        state,
        assigned_at: loan.assigned_at,
        returned_at: loan.actual_return_date,
        return_note: loan.return_note,
        unit: unit ? pickUnit(unit) : null,
        accessories: linked
          .filter((a) => state !== 'OUT' || a.status === AssetStatus.ASSIGNED)
          .map((a) => ({ id: a.id, category: a.category, service_id: a.service_id, status: a.status })),
      };
    }),
  );
}

export async function listOffboardings(db: Executor, q: { status?: OffboardingStatus; page: number; pageSize: number }) {
  let query = db.selectFrom('offboardings');
  if (q.status) query = query.where('status', '=', q.status);
  const [rows, count] = await Promise.all([
    query.select(COLUMNS).orderBy('started_at', 'desc').orderBy('id', 'desc').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute(),
    query.select((eb) => eb.fn.countAll<string>().as('n')).executeTakeFirstOrThrow(),
  ]);
  const items = await Promise.all(
    (rows as OffboardingDto[]).map(async (o) => {
      if (o.status !== 'OPEN') return { ...o, open_items: 0 };
      const list = await checklist(db, o);
      return { ...o, open_items: list.filter((i) => i.state === 'OUT').length };
    }),
  );
  return { items, total: Number(count.n), page: q.page, pageSize: q.pageSize, capped: false };
}

export async function getOffboarding(db: Executor, id: string) {
  const o = await getOne(db, id);
  if (!o) throw notFound('That offboarding no longer exists.');
  return { offboarding: o, items: await checklist(db, o) };
}

/**
 * Opens an offboarding and rejects the person's pending and approved requests
 * in the same transaction. From the moment it commits, the database refuses
 * any new request, approval or hand-over for them (migration 0013).
 */
export async function startOffboarding(db: Db, actor: Actor, input: OffboardingStartInput) {
  const person = await employees.findEmployeeByEmployeeId(db, input.employeeId);
  const name = person?.name ?? input.name;
  if (!name) throw badRequest('This employee ID is not in the directory. Please give their name too.');
  const employeeId = person?.employee_id ?? input.employeeId;
  return db.transaction().execute(async (trx) => {
    // The same per-person lock a new request takes, so a request sent at this
    // moment either commits first (and is rejected below) or waits and then
    // meets the open offboarding in the database.
    await requests.lockEmployeeRequests(trx, employeeId);
    // A change of this person's employee ID takes the same lock (migration 0016).
    // If one finished while we waited, the ID we were given is no longer theirs.
    if (person && !(await employees.findEmployeeByEmployeeId(trx, employeeId))) {
      throw conflict('This person’s employee ID was just changed. Please check it and start again.');
    }
    const created = (await trx
      .insertInto('offboardings')
      .values({
        employee_id: employeeId,
        employee_name: name,
        last_day: input.lastDay || null,
        note: input.note || null,
        started_by_id: actor.id,
        started_by_name: actor.name,
      })
      .returning(COLUMNS)
      .executeTakeFirstOrThrow()) as OffboardingDto;
    const rejected = await requests.rejectOpenForEmployee(trx, created.employee_id, actor, 'Closed because this person is leaving (offboarding started).');
    return { offboarding: created, rejected: rejected.map((r) => r.id) };
  });
}

async function lockOpen(trx: Executor, id: string): Promise<OffboardingDto> {
  const o = (await trx.selectFrom('offboardings').select(COLUMNS).where('id', '=', id).forUpdate().executeTakeFirst()) as OffboardingDto | undefined;
  if (!o) throw notFound('That offboarding no longer exists.');
  if (o.status !== 'OPEN') throw conflict(`This offboarding is already ${o.status.toLowerCase()}.`);
  return o;
}

/** A unit the person can't give back: the loan is closed and the unit scrapped, with what happened. */
export async function markLost(db: Db, actor: Actor, id: string, requestId: string, note: string) {
  const o = await getOne(db, id);
  if (!o) throw notFound('That offboarding no longer exists.');
  if (o.status !== 'OPEN') throw conflict(`This offboarding is already ${o.status.toLowerCase()}.`);
  const loan = await requests.getRequest(db, requestId);
  if (!loan || loan.employee_id.trim().toLowerCase() !== o.employee_id.trim().toLowerCase()) throw notFound('That loan is not on this checklist.');
  if (loan.status !== RequestStatus.ASSIGNED || !loan.assigned_asset_id) throw conflict('That device is already back.');
  return custody.scrap(db, actor, loan.assigned_asset_id, `${LOST_PREFIX}: ${note}`, { accessoriesLost: true });
}

/** Closes the offboarding once nothing is still out, and marks the person as left in the directory. */
export async function completeOffboarding(db: Db, actor: Actor, id: string) {
  return db.transaction().execute(async (trx) => {
    const o = await lockOpen(trx, id);
    const open = (await checklist(trx, o)).filter((i) => i.state === 'OUT');
    if (open.length) throw conflict(`${open.length} device${open.length === 1 ? ' is' : 's are'} still out. Take the return or mark ${open.length === 1 ? 'it' : 'them'} as lost first.`);
    await trx
      .updateTable('offboardings')
      .set({ status: OffboardingStatus.COMPLETED, closed_by_id: actor.id, closed_by_name: actor.name, closed_at: sql<string>`now()` })
      .where('id', '=', id)
      .execute();
    const markedLeft = await employees.markLeftByEmployeeId(trx, o.employee_id);
    return { offboarding: (await getOne(trx, id))!, markedLeft };
  });
}

/** Stops an offboarding started by mistake. Rejected requests stay rejected. */
export async function cancelOffboarding(db: Db, actor: Actor, id: string) {
  return db.transaction().execute(async (trx) => {
    await lockOpen(trx, id);
    await trx
      .updateTable('offboardings')
      .set({ status: OffboardingStatus.CANCELLED, closed_by_id: actor.id, closed_by_name: actor.name, closed_at: sql<string>`now()` })
      .where('id', '=', id)
      .execute();
    return { offboarding: (await getOne(trx, id))! };
  });
}
