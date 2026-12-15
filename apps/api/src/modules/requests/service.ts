import { RequestStatus, type AssetRequestDto, type EmployeeRequestInput } from '@nexus/shared';
import type { Config } from '../../config';
import { inTransaction, type Db } from '../../db/database';
import type { Actor } from '../../platform/actor';
import { conflict, notFound, tooMany } from '../../platform/errors';
import * as assets from '../assets';
import { notifyRequest } from '../notifications';
import * as repo from './repository';

/**
 * A signed-in employee's own request. The same limits as the public form apply,
 * under the same locks, so the two paths can't be combined to get round them.
 */
export async function submitAsEmployee(db: Db, config: Config, who: repo.VerifiedEmployee, input: EmployeeRequestInput, ip: string | null) {
  return db.transaction().execute(async (trx) => {
    await repo.lockPublicLimits(trx, who.employee_id, who.email);
    if ((await repo.countOpenForEmployee(trx, who.employee_id)) >= config.PUBLIC_MAX_OPEN_PER_EMPLOYEE) {
      throw tooMany(`You already have ${config.PUBLIC_MAX_OPEN_PER_EMPLOYEE} open requests. Please wait for those to be handled.`);
    }
    if ((await repo.countRecentForEmail(trx, who.email)) >= config.PUBLIC_MAX_PER_EMAIL_PER_DAY) {
      throw tooMany('Too many requests from you today. Please try again tomorrow.');
    }
    return repo.insertEmployeeRequest(trx, who, input, ip);
  });
}

/** Locks one of the employee's own requests. Someone else's request reads as missing. */
async function lockOwn(trx: Parameters<typeof repo.lockRequest>[0], id: string, employeeId: string): Promise<AssetRequestDto> {
  const r = await repo.lockRequest(trx, id);
  if (!r || r.employee_id.trim().toLowerCase() !== employeeId.trim().toLowerCase()) throw notFound('No request of yours has that ID.');
  return r;
}

/** An employee may change a request until someone has looked at it (it is still pending). */
export async function editOwn(db: Db, employeeId: string, id: string, input: EmployeeRequestInput): Promise<AssetRequestDto> {
  return db.transaction().execute(async (trx) => {
    const r = await lockOwn(trx, id, employeeId);
    if (r.status !== RequestStatus.PENDING) throw conflict(`This request is already ${r.status.toLowerCase()}, so it can't be changed. You can cancel it instead.`);
    await repo.updatePending(trx, id, input);
    return (await repo.getRequest(trx, id))!;
  });
}

/**
 * An employee may withdraw a request until a unit is handed over. The request
 * row is locked, and assigning a unit locks it too, so when both happen at once
 * exactly one wins: either it is cancelled, or it is handed over.
 */
export async function cancelOwn(db: Db, employeeId: string, id: string): Promise<AssetRequestDto> {
  return db.transaction().execute(async (trx) => {
    const r = await lockOwn(trx, id, employeeId);
    if (r.status !== RequestStatus.PENDING && r.status !== RequestStatus.APPROVED) {
      throw conflict(
        r.status === RequestStatus.ASSIGNED
          ? 'A device has already been handed over for this request, so it can no longer be cancelled.'
          : `This request is already ${r.status.toLowerCase()}.`,
      );
    }
    await repo.markCancelled(trx, id);
    return (await repo.getRequest(trx, id))!;
  });
}

/** Approves a pending request and emails the employee, in one transaction. */
export async function approveRequest(db: Db, config: Config, actor: Actor, id: string): Promise<AssetRequestDto> {
  return db.transaction().execute(async (trx) => {
    const r = await repo.lockRequest(trx, id);
    if (!r) throw notFound('That request no longer exists.');
    if (r.status !== RequestStatus.PENDING) throw conflict(`This request is already ${r.status.toLowerCase()}.`);
    await repo.markApproved(trx, id, actor);
    await notifyRequest(trx, config, 'approved', r);
    return (await repo.getRequest(trx, id))!;
  });
}

/** Rejects every pending or approved request for someone being offboarded. */
export async function rejectOpenForEmployee(db: Parameters<typeof repo.rejectOpenForEmployee>[0], employeeId: string, actor: Actor, reason: string) {
  return repo.rejectOpenForEmployee(db, employeeId, actor, reason);
}

/** Today's date in the app's time zone, as YYYY-MM-DD. */
export function todayIn(timeZone: string, now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

function addDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Queues a reminder for each temporary loan due soon, and one more once it is
 * overdue. Safe to run as often as you like: each reminder has its own dedupe
 * key (per request, return date and kind), so it is queued once only.
 */
export async function queueDueReminders(db: Db, config: Config, now = new Date()): Promise<{ queued: number }> {
  if (!config.NOTIFY_EMPLOYEES) return { queued: 0 };
  const today = todayIn(config.APP_TIME_ZONE, now);
  const loans = await repo.loansDueBy(db, addDays(today, config.REMINDER_DAYS_BEFORE));
  let queued = 0;
  for (const loan of loans) {
    const event = loan.return_date! < today ? 'overdue' : 'due_soon';
    const unit = loan.assigned_asset_id ? await assets.getAsset(db, loan.assigned_asset_id) : undefined;
    const added = await inTransaction(db, (trx) => notifyRequest(trx, config, event, loan, unit, `:${loan.return_date}`));
    if (added) queued += 1;
  }
  return { queued };
}
