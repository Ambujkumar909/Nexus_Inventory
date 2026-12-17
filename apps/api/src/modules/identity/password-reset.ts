import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import type { Config } from '../../config';
import type { Db } from '../../db/database';
import { badRequest } from '../../platform/errors';
import { perWindow, refill, take } from '../../platform/rate-limit';
import { enqueueEmail } from '../notifications';
import { hashPassword, passwordProblem } from './passwords';
import { deleteUserSessions } from './sessions';

/** A reset link works once, for this long. */
export const RESET_LINK_MINUTES = 30;
/** Reset emails per address per hour; more are dropped silently. */
export const RESET_EMAILS_PER_HOUR = 3;

const hashToken = (token: string) => createHash('sha256').update(token).digest();

/**
 * Emails a one-time reset link if an approved account has this address. The
 * answer to the caller is the same either way, so it can't be used to find out
 * who has an account. The link is in the URL fragment (#), which browsers never
 * send to a server, so it stays out of proxy and server logs.
 */
export async function requestPasswordReset(db: Db, config: Config, email: string, ip: string | null): Promise<void> {
  const address = email.trim().toLowerCase();
  // Counted before the lookup, for every address, so the count reveals nothing.
  const { allowed } = await take(db, `password-reset ${address}`, perWindow(RESET_EMAILS_PER_HOUR, 60));
  const user = await db.selectFrom('users').select(['id', 'name', 'is_approved']).where('email', '=', address).executeTakeFirst();
  if (!user || !user.is_approved || !allowed) return;

  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + RESET_LINK_MINUTES * 60_000);
  await db.transaction().execute(async (trx) => {
    // Only the newest link works. One at a time per account, so two requests
    // at once can't both leave a working link.
    await sql`select pg_advisory_xact_lock(1005, hashtext(${user.id}))`.execute(trx);
    await trx.updateTable('password_reset_tokens').set({ used_at: sql<string>`now()` }).where('user_id', '=', user.id).where('used_at', 'is', null).execute();
    await trx.insertInto('password_reset_tokens').values({ token_hash: hashToken(token), user_id: user.id, expires_at: expiresAt.toISOString(), ip }).execute();
    await enqueueEmail(trx, {
      kind: 'password.reset',
      to: address,
      subject: 'Reset your Nexus Inventory password',
      body:
        `Hi ${user.name.split(/\s+/)[0]},\n\nSomeone (hopefully you) asked to reset the password for your Nexus Inventory admin account. ` +
        `Open this link within ${RESET_LINK_MINUTES} minutes to choose a new one:\n\n${config.APP_BASE_URL}/#/reset-password?token=${token}\n\n` +
        `The link works once. If you did not ask for this, you can ignore this email; your password stays as it is.`,
      sensitive: true,
      expiresAt,
    });
  });
}

/**
 * Sets a new password with a reset link. The password is checked first, so a
 * weak one doesn't use up the link. The link is then used up in one statement,
 * so two tabs submitting it at once can't both succeed. Every session ends.
 */
export async function confirmPasswordReset(db: Db, token: string, newPassword: string): Promise<void> {
  const invalid = () => badRequest('This reset link has expired or was already used. Please ask for a new one.');
  const pending = await db
    .selectFrom('password_reset_tokens as t')
    .innerJoin('users as u', 'u.id', 't.user_id')
    .select(['u.id', 'u.email', 'u.name', 'u.employee_id'])
    .where('t.token_hash', '=', hashToken(token))
    .where('t.used_at', 'is', null)
    .where('t.expires_at', '>', sql<string>`now()`)
    .executeTakeFirst();
  if (!pending) throw invalid();
  const problem = passwordProblem(newPassword, { email: pending.email, name: pending.name, employeeId: pending.employee_id });
  if (problem) throw badRequest(problem);
  const hash = await hashPassword(newPassword);

  await db.transaction().execute(async (trx) => {
    const used = await trx
      .updateTable('password_reset_tokens')
      .set({ used_at: sql<string>`now()` })
      .where('token_hash', '=', hashToken(token))
      .where('used_at', 'is', null)
      .where('expires_at', '>', sql<string>`now()`)
      .returning('user_id')
      .executeTakeFirst();
    if (!used) throw invalid();
    // Employee-portal sign-ins made with the old password end in the database (migration 0020).
    await trx.updateTable('users').set({ password_hash: hash }).where('id', '=', used.user_id).execute();
    await deleteUserSessions(trx, used.user_id);
  });
  await refill(db, `account ${pending.email}`);
}

export async function purgeExpiredResetTokens(db: Db): Promise<number> {
  const res = await db.deleteFrom('password_reset_tokens').where('expires_at', '<', sql<string>`now() - interval '1 day'`).executeTakeFirst();
  return Number(res.numDeletedRows);
}
