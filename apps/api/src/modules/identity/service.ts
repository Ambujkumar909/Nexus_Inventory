import { hasRootPowers, UserRole, type SignUpInput, type UserDto } from '@nexus/shared';
import { sql } from 'kysely';
import type { Config } from '../../config';
import { PG, type Executor } from '../../db/database';
import type { Actor } from '../../platform/actor';
import { AppError, badRequest, conflict, forbidden, notFound, unauthorized } from '../../platform/errors';
import { refill, take, waitText, type Bucket } from '../../platform/rate-limit';
import { burnVerifyTime, hashPassword, passwordProblem, verifyPassword } from './passwords';
import { createSession, deleteUserSessions } from './sessions';

const USER_COLUMNS = ['id', 'email', 'name', 'employee_id', 'mobile_number', 'role', 'is_approved', 'created_at'] as const;

/** The Super Admin is listed only for the Super Admin. */
export async function listUsers(db: Executor, viewerRole?: UserRole): Promise<UserDto[]> {
  let q = db.selectFrom('users').select(USER_COLUMNS);
  if (viewerRole !== UserRole.SUPER_ADMIN) q = q.where('role', '<>', UserRole.SUPER_ADMIN);
  return q.orderBy('created_at', 'desc').execute();
}

export async function getUser(db: Executor, id: string): Promise<UserDto | undefined> {
  return db.selectFrom('users').select(USER_COLUMNS).where('id', '=', id).executeTakeFirst();
}

/**
 * Anyone can apply for an admin account, but it always starts as an unapproved
 * Admin. Roles are never taken from the browser (issue C2). The first Root is
 * made with the seed-root command, not by being the first to sign up.
 */
export async function signUp(db: Executor, input: SignUpInput): Promise<void> {
  const problem = passwordProblem(input.password, input);
  if (problem) throw badRequest(problem);
  const password_hash = await hashPassword(input.password);
  // An email or employee ID that already has an account gets the same answer as
  // a new application, so the form can't be used to find out who works here.
  // The application is simply not stored; nobody's account changes.
  await db
    .insertInto('users')
    .values({
      email: input.email,
      name: input.name,
      employee_id: input.employeeId,
      mobile_number: input.mobileNumber,
      role: UserRole.ADMIN,
      is_approved: false,
      password_hash,
    })
    .onConflict((oc) => oc.doNothing())
    .execute();
}

/** Guesses at one account: a burst of 10, then one more every 90 seconds (10 per 15 minutes at most). */
export const ACCOUNT_MAX_ATTEMPTS = 10;
export const ACCOUNT_BUCKET: Bucket = { capacity: ACCOUNT_MAX_ATTEMPTS, refillMs: 90_000 };

export async function signIn(
  db: Executor,
  config: Config,
  email: string,
  password: string,
  meta: { ip?: string; userAgent?: string },
): Promise<{ token: string; user: UserDto }> {
  const address = email.trim().toLowerCase();
  // Guesses at one account are limited however many addresses they come from
  // (OWASP ASVS 2.2.1). Every attempt counts, before the password is checked, so
  // parallel guesses can't slip past; a good sign-in clears the count. Unknown
  // emails are counted the same way, so the limit reveals nothing either.
  const throttleKey = `account ${address}`;
  if (config.RATE_LIMIT_ENABLED) {
    const { allowed, retryMs } = await take(db, throttleKey, ACCOUNT_BUCKET);
    if (!allowed) {
      throw new AppError(429, 'TOO_MANY_ATTEMPTS', `Too many sign-in attempts for this account. Please try again in ${waitText(retryMs)}.`);
    }
  }
  const row = await db.selectFrom('users').selectAll().where('email', '=', address).executeTakeFirst();
  if (!row) {
    await burnVerifyTime(password);
    throw unauthorized('Email or password is wrong.');
  }
  const check = await verifyPassword(row.password_hash, password);
  if (!check.ok) throw unauthorized('Email or password is wrong.');
  if (config.RATE_LIMIT_ENABLED) await refill(db, throttleKey);
  // Only after a correct password do we say the account is waiting (issue M8).
  if (!row.is_approved) {
    throw new AppError(403, 'PENDING_APPROVAL', 'Your account is waiting for a Root admin to approve it.');
  }
  if (check.needsRehash) {
    await db.updateTable('users').set({ password_hash: await hashPassword(password) }).where('id', '=', row.id).execute();
  }
  // The account can be removed while the password is being checked (a Root demoting
  // someone): then there is no account to sign in to, the same answer as a wrong password.
  const token = await createSession(db, config, row.id, meta).catch((err: { code?: string }) => {
    if (err.code === PG.FOREIGN_KEY_VIOLATION) throw unauthorized('Email or password is wrong.');
    throw err;
  });
  const { password_hash: _ignored, updated_at: _u, ...user } = row;
  return { token, user };
}

export async function changeOwnPassword(db: Executor, actor: Actor, sessionId: string, current: string, next: string) {
  const row = await db.selectFrom('users').select(['password_hash']).where('id', '=', actor.id).executeTakeFirstOrThrow();
  if (!(await verifyPassword(row.password_hash, current)).ok) throw badRequest('Your current password is wrong.');
  if (next === current) throw badRequest('Choose a password different from your current one.');
  const me = await db.selectFrom('users').select(['email', 'name', 'employee_id']).where('id', '=', actor.id).executeTakeFirstOrThrow();
  const problem = passwordProblem(next, { email: me.email, name: me.name, employeeId: me.employee_id });
  if (problem) throw badRequest(problem);
  const hash = await hashPassword(next);
  // Employee-portal sign-ins made with the old password end in the database (migration 0020).
  await db.updateTable('users').set({ password_hash: hash }).where('id', '=', actor.id).execute();
  // Sign out everywhere else.
  await deleteUserSessions(db, actor.id, sessionId);
}

/**
 * Locks the acting Root and the target (in ID order, so two Roots acting on
 * each other wait instead of deadlocking), then checks under the lock that the
 * actor is still an approved Root. Without this, two Roots demoting each other
 * at the same moment could both succeed and leave no Root at all.
 */
async function loadTarget(db: Executor, actor: Actor, id: string) {
  if (id === actor.id) throw forbidden('You cannot change your own access. Ask another Root admin.');
  const rows = await db
    .selectFrom('users')
    .select(['id', 'role', 'is_approved'])
    .where('id', 'in', [actor.id, id])
    .orderBy('id')
    .forUpdate()
    .execute();
  const me = rows.find((r) => r.id === actor.id);
  if (!me || !hasRootPowers(me.role) || !me.is_approved) throw forbidden('Only a Root admin can do that.');
  const target = rows.find((r) => r.id === id);
  // The Super Admin is not shown to anyone else, so to them it does not exist.
  if (!target || target.role === UserRole.SUPER_ADMIN) throw notFound('That user no longer exists.');
  return target;
}

export async function setRole(db: Executor, actor: Actor, id: string, role: UserRole): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const target = await loadTarget(trx, actor, id);
    if (target.role === role) return;
    await trx
      .updateTable('users')
      .set(role === UserRole.ROOT ? { role, is_approved: true } : { role })
      .where('id', '=', id)
      .execute();
  });
}

export async function setApproval(db: Executor, actor: Actor, id: string, approved: boolean): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const target = await loadTarget(trx, actor, id);
    if (!approved && target.role === UserRole.ROOT) {
      throw conflict('Change this Root admin to Admin before suspending them.');
    }
    await trx.updateTable('users').set({ is_approved: approved }).where('id', '=', id).execute();
    // A suspended admin is signed out at once (issue M7); the database also ends their
    // employee-portal sign-ins (migration 0020).
    if (!approved) await deleteUserSessions(trx, id);
  });
}

/**
 * Gives someone from the employee directory a staff account, or changes the one they have.
 * Admins may make Admins of people with no staff account; only a Root makes Roots or changes
 * an existing account. A new account takes the person's employee password, so they keep one password.
 *
 * An account that was never approved (a public sign-up, or a suspended one) can carry a
 * password anyone chose, so granting access through it takes the employee password instead.
 * The hidden Super Admin answers like any other person who can't be changed here.
 */
export async function grantStaff(
  trx: Executor,
  actor: Actor,
  person: { name: string; employeeId: string; email: string },
  role: typeof UserRole.ADMIN | typeof UserRole.ROOT,
  employeePasswordHash: string | null,
): Promise<void> {
  const email = person.email.trim().toLowerCase();
  // The actor and any account for this email, locked together in ID order, as loadTarget does,
  // so two Roots changing each other's access wait for one another instead of deadlocking.
  const rows = await trx
    .selectFrom('users')
    .select(['id', 'role', 'is_approved', 'email'])
    .where((eb) => eb.or([eb('id', '=', actor.id), eb('email', '=', email)]))
    .orderBy('id')
    .forUpdate()
    .execute();
  const me = rows.find((r) => r.id === actor.id);
  if (!me || !me.is_approved || !(hasRootPowers(me.role) || me.role === UserRole.ADMIN)) throw forbidden('Only staff can do that.');
  const isRoot = hasRootPowers(me.role);
  if (role === UserRole.ROOT && !isRoot) throw forbidden('Only a Root admin can make someone a Root.');
  const existing = rows.find((r) => r.email === email);
  if (existing) {
    if (existing.id === actor.id) throw forbidden('You cannot change your own access. Ask another Root admin.');
    if (existing.role === UserRole.SUPER_ADMIN) {
      if (!employeePasswordHash) throw badRequest('Set a password for them first, then give them staff access.');
      throw conflict(CANNOT_CHANGE_HERE);
    }
    if (!isRoot) throw forbidden('Only a Root admin can change an existing staff account.');
    if (existing.is_approved) {
      await trx.updateTable('users').set({ role }).where('id', '=', existing.id).execute();
      return;
    }
    if (!employeePasswordHash) throw badRequest('Set a password for them first, then give them staff access.');
    await trx
      .updateTable('users')
      .set({ role, is_approved: true, password_hash: employeePasswordHash, name: person.name })
      .where('id', '=', existing.id)
      .execute();
    await deleteUserSessions(trx, existing.id);
    return;
  }
  if (!employeePasswordHash) throw badRequest('Set a password for them first, then give them staff access.');
  // A sign-up that was never approved may hold this person's employee ID; the directory decides whose it is.
  await trx
    .deleteFrom('users')
    .where(sql<boolean>`lower(employee_id) = lower(${person.employeeId})`)
    .where('is_approved', '=', false)
    .where('role', '<>', UserRole.SUPER_ADMIN)
    .execute();
  await trx
    .insertInto('users')
    .values({ email, name: person.name, employee_id: person.employeeId, mobile_number: null, role, is_approved: true, password_hash: employeePasswordHash })
    .execute()
    .catch((err: { code?: string }) => {
      if (err.code === PG.UNIQUE_VIOLATION) throw conflict('Another staff account already uses this employee ID.');
      throw err;
    });
}

const CANNOT_CHANGE_HERE = 'This person’s access can’t be changed here.';

/**
 * A Root takes someone's staff account away. Returns its password, so they keep signing in as an
 * employee with it, but only from an approved account: an unapproved one may hold a password
 * someone else chose. The hidden Super Admin is left alone, as for anyone without a staff account.
 */
export async function revokeStaff(trx: Executor, actor: Actor, email: string): Promise<string | null> {
  const target = await trx.selectFrom('users').select(['id', 'role']).where('email', '=', email.trim().toLowerCase()).executeTakeFirst();
  if (!target || target.role === UserRole.SUPER_ADMIN) return null;
  const t = await loadTarget(trx, actor, target.id);
  const { password_hash } = await trx.selectFrom('users').select('password_hash').where('id', '=', t.id).executeTakeFirstOrThrow();
  await deleteUserSessions(trx, t.id);
  await trx.deleteFrom('users').where('id', '=', t.id).execute();
  return t.is_approved ? password_hash : null;
}

/** Removes the account and its sign-ins. Audit history keeps the person's name. */
export async function removeUser(db: Executor, actor: Actor, id: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const target = await loadTarget(trx, actor, id);
    if (target.role === UserRole.ROOT) throw conflict('Change this Root admin to Admin before removing them.');
    // Someone in the employee directory keeps their one password: the database hands it back
    // to their directory entry when an approved account goes (migration 0020).
    await trx.deleteFrom('users').where('id', '=', id).execute();
  });
}

/** Used by the seed-root command. Creates the Root, or promotes an existing account with that email. */
export async function upsertRoot(
  db: Executor,
  input: { email: string; name: string; employeeId: string; mobileNumber?: string | null; password: string },
): Promise<'created' | 'promoted'> {
  const password_hash = await hashPassword(input.password);
  const existing = await db.selectFrom('users').select(['id', 'role']).where('email', '=', input.email.toLowerCase()).executeTakeFirst();
  if (existing?.role === UserRole.SUPER_ADMIN) throw conflict('That email belongs to the Super Admin.');
  if (existing) {
    await db
      .updateTable('users')
      .set({ role: UserRole.ROOT, is_approved: true, password_hash })
      .where('id', '=', existing.id)
      .execute();
    await deleteUserSessions(db, existing.id);
    return 'promoted';
  }
  await db
    .insertInto('users')
    .values({
      email: input.email.toLowerCase(),
      name: input.name,
      employee_id: input.employeeId,
      mobile_number: input.mobileNumber ?? null,
      role: UserRole.ROOT,
      is_approved: true,
      password_hash,
    })
    .execute();
  return 'created';
}

export async function setPassword(db: Executor, email: string, password: string): Promise<boolean> {
  const res = await db
    .updateTable('users')
    .set({ password_hash: await hashPassword(password) })
    .where('email', '=', email.toLowerCase())
    .returning('id')
    .executeTakeFirst();
  if (res) await deleteUserSessions(db, res.id);
  return !!res;
}

/** An approved staff account for this email, if any: staff in the employee directory sign in there with the same password. */
export async function staffLogin(db: Executor, email: string): Promise<{ role: UserRole; passwordHash: string } | null> {
  const row = await db
    .selectFrom('users')
    .select(['role', 'password_hash'])
    .where('email', '=', email.trim().toLowerCase())
    .where('is_approved', '=', true)
    .executeTakeFirst();
  return row ? { role: row.role as UserRole, passwordHash: row.password_hash } : null;
}

/**
 * The same, as Roots and Admins may see it: the hidden Super Admin counts as no staff account,
 * so the directory's answers about that email are the same as for anyone else.
 */
export async function visibleStaffLogin(db: Executor, email: string): Promise<{ role: UserRole; passwordHash: string } | null> {
  const found = await staffLogin(db, email);
  return found && found.role !== UserRole.SUPER_ADMIN ? found : null;
}

/** Staff roles by email, for the employee directory. The Super Admin is left out, as everywhere Roots and Admins look. */
export async function staffRolesByEmail(db: Executor, emails: string[]): Promise<Map<string, UserRole>> {
  if (emails.length === 0) return new Map();
  const rows = await db
    .selectFrom('users')
    .select(['email', 'role'])
    .where('email', 'in', emails)
    .where('is_approved', '=', true)
    .where('role', '<>', UserRole.SUPER_ADMIN)
    .execute();
  return new Map(rows.map((r) => [r.email, r.role as UserRole]));
}

export async function countRoots(db: Executor): Promise<number> {
  const r = await db.selectFrom('users').select((eb) => eb.fn.countAll<string>().as('n')).where('role', '=', UserRole.ROOT).executeTakeFirstOrThrow();
  return Number(r.n);
}

export type SuperAdminInput = { email: string; name: string; employeeId: string; mobileNumber?: string | null; password: string };

/**
 * Used by the seed-super-admin command only. There is one Super Admin: running
 * it again with the same email sets a new password; another email is refused.
 * An existing account with that email becomes the Super Admin.
 */
export async function upsertSuperAdmin(db: Executor, input: SuperAdminInput): Promise<'created' | 'promoted' | 'updated'> {
  const email = input.email.toLowerCase();
  const password_hash = await hashPassword(input.password);
  return db.transaction().execute(async (trx) => {
    await sql`SELECT set_config('nexus.super_admin_setup', 'on', true)`.execute(trx);
    const current = await trx.selectFrom('users').select(['id', 'email']).where('role', '=', UserRole.SUPER_ADMIN).forUpdate().executeTakeFirst();
    if (current && current.email !== email) throw conflict('A Super Admin already exists. There can be only one.');
    if (current) {
      await trx.updateTable('users').set({ password_hash, name: input.name }).where('id', '=', current.id).execute();
      await deleteUserSessions(trx, current.id);
      return 'updated';
    }
    const existing = await trx.selectFrom('users').select('id').where('email', '=', email).executeTakeFirst();
    if (existing) {
      await trx.updateTable('users').set({ role: UserRole.SUPER_ADMIN, is_approved: true, password_hash }).where('id', '=', existing.id).execute();
      await deleteUserSessions(trx, existing.id);
      return 'promoted';
    }
    await trx
      .insertInto('users')
      .values({ email, name: input.name, employee_id: input.employeeId, mobile_number: input.mobileNumber ?? null, role: UserRole.SUPER_ADMIN, is_approved: true, password_hash })
      .execute();
    return 'created';
  });
}

export async function superAdminEmail(db: Executor): Promise<string | null> {
  const row = await db.selectFrom('users').select('email').where('role', '=', UserRole.SUPER_ADMIN).executeTakeFirst();
  return row?.email ?? null;
}
