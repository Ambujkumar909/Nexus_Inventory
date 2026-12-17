import { sql } from 'kysely';
import type { Config } from '../../config';
import { PG, type Executor } from '../../db/database';
import { AppError, badRequest, notFound, unauthorized } from '../../platform/errors';
import { refill, take, waitText } from '../../platform/rate-limit';
import { ACCOUNT_BUCKET, burnVerifyTime, hashPassword, passwordProblem, staffLogin, verifyPassword, visibleStaffLogin } from '../identity';
import { createEmployeeSession } from './sessions';

const WRONG = 'Email or password is wrong.';

/**
 * Signs in someone from the employee directory with a password. Staff (Admin,
 * Root) in the directory use their staff password, so each person has one.
 * Guesses are limited per account like staff sign-in, unknown emails cost the
 * same time and get the same answer, and a good sign-in refills the bucket.
 */
export async function signInEmployee(
  db: Executor,
  config: Config,
  email: string,
  password: string,
  meta: { ip?: string; userAgent?: string },
): Promise<string> {
  const address = email.trim().toLowerCase();
  // The same bucket as staff sign-in: staff in the directory use one password in both
  // places, so two buckets would double the guesses anyone gets at it.
  const key = `account ${address}`;
  if (config.RATE_LIMIT_ENABLED) {
    const { allowed, retryMs } = await take(db, key, ACCOUNT_BUCKET);
    if (!allowed) throw new AppError(429, 'TOO_MANY_ATTEMPTS', `Too many sign-in attempts for this account. Please try again in ${waitText(retryMs)}.`);
  }
  const person = await db.selectFrom('employees').select(['id', 'status', 'password_hash']).where('email', '=', address).executeTakeFirst();
  const stored = person ? ((await staffLogin(db, address))?.passwordHash ?? person.password_hash) : null;
  if (!person || person.status !== 'ACTIVE' || !stored) {
    await burnVerifyTime(password);
    throw unauthorized(WRONG);
  }
  if (!(await verifyPassword(stored, password)).ok) throw unauthorized(WRONG);
  if (config.RATE_LIMIT_ENABLED) await refill(db, key);
  // Deleted while the password was being checked: no one to sign in.
  return createEmployeeSession(db, person.id, meta).catch((err: { code?: string }) => {
    if (err.code === PG.FOREIGN_KEY_VIOLATION) throw unauthorized(WRONG);
    throw err;
  });
}

/**
 * An Admin or Root sets a person's password, for their first sign-in or when they forget it.
 * Ends their employee sessions. The staff check runs again under the row lock that giving
 * staff access takes, so a grant at the same moment can't leave a stray password behind.
 */
export async function setEmployeePassword(db: Executor, id: string, password: string): Promise<void> {
  const person = await db.selectFrom('employees').select(['id', 'email']).where('id', '=', id).executeTakeFirst();
  if (!person) throw notFound('Employee not found.');
  const isStaff = () => badRequest('This person is staff and signs in with their staff password. They can change it under Change password.');
  if (await visibleStaffLogin(db, person.email)) throw isStaff();
  const weak = passwordProblem(password, { email: person.email });
  if (weak) throw badRequest(weak);
  const hash = await hashPassword(password);
  await db.transaction().execute(async (trx) => {
    const locked = await trx.selectFrom('employees').select(['id', 'email']).where('id', '=', id).forUpdate().executeTakeFirst();
    if (!locked) throw notFound('Employee not found.');
    if (await visibleStaffLogin(trx, locked.email)) throw isStaff();
    await trx.updateTable('employees').set({ password_hash: hash }).where('id', '=', id).execute();
    await trx.deleteFrom('employee_sessions').where('employee_id', '=', id).execute();
  });
}

/** An employee changes their own password. Other sessions end; this one stays. */
export async function changeEmployeePassword(db: Executor, who: { id: string; email: string; sessionId: string }, current: string, next: string): Promise<void> {
  const isStaff = () => badRequest('You sign in with your staff password. Change it from Staff sign in, under Change password.');
  if (await staffLogin(db, who.email)) throw isStaff();
  const row = await db.selectFrom('employees').select('password_hash').where('id', '=', who.id).executeTakeFirstOrThrow();
  if (!row.password_hash || !(await verifyPassword(row.password_hash, current)).ok) throw badRequest('Your current password is wrong.');
  const weak = passwordProblem(next, { email: who.email });
  if (weak) throw badRequest(weak);
  const hash = await hashPassword(next);
  await db.transaction().execute(async (trx) => {
    const locked = await trx.selectFrom('employees').select('password_hash').where('id', '=', who.id).forUpdate().executeTakeFirstOrThrow();
    // Given staff access, or the password changed elsewhere, while this one was being checked.
    if (await staffLogin(trx, who.email)) throw isStaff();
    if (locked.password_hash !== row.password_hash) throw badRequest('Your current password is wrong.');
    await trx.updateTable('employees').set({ password_hash: hash }).where('id', '=', who.id).execute();
    await trx.deleteFrom('employee_sessions').where('employee_id', '=', who.id).where('id', '<>', who.sessionId).execute();
  });
}

/** Adds each person's role (from staff accounts) and whether they can sign in yet. */
export async function withAccess<T extends { id: string; email: string }>(
  db: Executor,
  rows: T[],
  roles: Map<string, string>,
): Promise<(T & { role: 'EMPLOYEE' | 'ADMIN' | 'ROOT'; has_password: boolean })[]> {
  const ids = rows.map((r) => r.id);
  const withHash = ids.length
    ? new Set((await db.selectFrom('employees').select('id').where('id', 'in', ids).where(sql<boolean>`password_hash IS NOT NULL`).execute()).map((r) => r.id))
    : new Set<string>();
  return rows.map((r) => {
    const role = roles.get(r.email);
    return { ...r, role: role === 'ROOT' ? 'ROOT' : role === 'ADMIN' ? 'ADMIN' : 'EMPLOYEE', has_password: !!role || withHash.has(r.id) };
  });
}
