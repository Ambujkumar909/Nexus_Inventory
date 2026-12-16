import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import type { Config } from '../../config';
import type { Db } from '../../db/database';
import { badRequest } from '../../platform/errors';
import { perWindow, take } from '../../platform/rate-limit';
import { enqueueEmail } from '../notifications';
import { createEmployeeSession, hashToken } from './sessions';

/** A sign-in link works once, for this long. */
export const SIGN_IN_LINK_MINUTES = 15;
/** Sign-in emails per address: a burst of 3, then one every 5 minutes; more are dropped silently. */
export const SIGN_IN_EMAILS_PER_WINDOW = 3;

/**
 * Emails a one-time sign-in link to someone in the employee directory. The
 * caller gets the same answer whether or not the address is known. The secret
 * travels in the URL fragment (#), which browsers never send to a server.
 */
export async function requestSignInLink(db: Db, config: Config, email: string, ip: string | null): Promise<void> {
  const address = email.trim().toLowerCase();
  const { allowed } = await take(db, `employee-link ${address}`, perWindow(SIGN_IN_EMAILS_PER_WINDOW, 15));
  const person = await db.selectFrom('employees').select(['id', 'name', 'status']).where('email', '=', address).executeTakeFirst();
  if (!person || person.status !== 'ACTIVE' || !allowed) return;

  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + SIGN_IN_LINK_MINUTES * 60_000);
  await db.transaction().execute(async (trx) => {
    // One at a time per person, so two requests at once can't both leave a working link.
    await sql`select pg_advisory_xact_lock(1004, hashtext(${person.id}))`.execute(trx);
    await trx
      .updateTable('employee_sign_in_tokens')
      .set({ used_at: sql<string>`now()` })
      .where('employee_id', '=', person.id)
      .where('used_at', 'is', null)
      .execute();
    await trx.insertInto('employee_sign_in_tokens').values({ token_hash: hashToken(token), employee_id: person.id, expires_at: expiresAt.toISOString(), ip }).execute();
    await enqueueEmail(trx, {
      kind: 'employee.sign_in',
      to: address,
      subject: 'Your Nexus Inventory sign-in link',
      body:
        `Hi ${person.name.split(/\s+/)[0]},\n\nOpen this link within ${SIGN_IN_LINK_MINUTES} minutes to see and send your equipment requests:\n\n` +
        `${config.APP_BASE_URL}/#/employee?token=${token}\n\nThe link works once. If you did not ask for it, you can ignore this email.`,
      sensitive: true,
      expiresAt,
    });
  });
}

/**
 * Uses up a sign-in link in one statement (two tabs opening it at once can't
 * both sign in) and starts a session, if the person is still active.
 */
export async function useSignInLink(db: Db, token: string, meta: { ip?: string; userAgent?: string }): Promise<string> {
  return db.transaction().execute(async (trx) => {
    const used = await trx
      .updateTable('employee_sign_in_tokens')
      .set({ used_at: sql<string>`now()` })
      .where('token_hash', '=', hashToken(token))
      .where('used_at', 'is', null)
      .where('expires_at', '>', sql<string>`now()`)
      .returning('employee_id')
      .executeTakeFirst();
    const person = used ? await trx.selectFrom('employees').select(['id', 'status']).where('id', '=', used.employee_id).executeTakeFirst() : undefined;
    if (!person || person.status !== 'ACTIVE') throw badRequest('This sign-in link has expired or was already used. Please ask for a new one.');
    return createEmployeeSession(trx, person.id, meta);
  });
}
