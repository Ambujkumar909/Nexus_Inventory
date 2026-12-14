import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import type { Config } from '../../config';
import type { Executor } from '../../db/database';

/** Separate from the admin cookie: an employee session can never open admin pages. */
export function employeeCookieName(config: Pick<Config, 'COOKIE_SECURE'>): string {
  return config.COOKIE_SECURE ? '__Host-nexus_employee' : 'nexus_employee';
}

/** An employee only needs the app for a few minutes at a time. */
export const EMPLOYEE_SESSION_HOURS = 8;
export const MAX_SESSIONS_PER_EMPLOYEE = 5;

export const hashToken = (token: string) => createHash('sha256').update(token).digest();

export interface EmployeeSession {
  sessionId: string;
  id: string;
  employeeId: string;
  name: string;
  email: string;
}

export async function createEmployeeSession(db: Executor, employeeRowId: string, meta: { ip?: string; userAgent?: string }): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db
    .insertInto('employee_sessions')
    .values({
      token_hash: hashToken(token),
      employee_id: employeeRowId,
      expires_at: new Date(Date.now() + EMPLOYEE_SESSION_HOURS * 3_600_000).toISOString(),
      ip: meta.ip ?? null,
      user_agent: meta.userAgent?.slice(0, 300) ?? null,
    })
    .execute();
  await db
    .deleteFrom('employee_sessions')
    .where('employee_id', '=', employeeRowId)
    .where('id', 'not in', (eb) =>
      eb
        .selectFrom('employee_sessions')
        .select('id')
        .where('employee_id', '=', employeeRowId)
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc')
        .limit(MAX_SESSIONS_PER_EMPLOYEE),
    )
    .execute();
  return token;
}

/** Checked on every request, so someone marked as left loses access at once. */
export async function findEmployeeSession(db: Executor, token: string): Promise<EmployeeSession | null> {
  if (!token || token.length > 100) return null;
  const row = await db
    .selectFrom('employee_sessions as s')
    .innerJoin('employees as e', 'e.id', 's.employee_id')
    .select(['s.id as sessionId', 'e.id', 'e.employee_id', 'e.name', 'e.email', 'e.status'])
    .where('s.token_hash', '=', hashToken(token))
    .where('s.expires_at', '>', sql<string>`now()`)
    .executeTakeFirst();
  if (!row) return null;
  if (row.status !== 'ACTIVE') {
    await db.deleteFrom('employee_sessions').where('id', '=', row.sessionId).execute();
    return null;
  }
  return { sessionId: row.sessionId, id: row.id, employeeId: row.employee_id, name: row.name, email: row.email };
}

export async function deleteEmployeeSession(db: Executor, sessionId: string) {
  await db.deleteFrom('employee_sessions').where('id', '=', sessionId).execute();
}

export async function deleteSessionsOf(db: Executor, employeeRowId: string) {
  await db.deleteFrom('employee_sessions').where('employee_id', '=', employeeRowId).execute();
}

export async function purgeExpiredEmployeeSessions(db: Executor): Promise<number> {
  const a = await db.deleteFrom('employee_sessions').where('expires_at', '<=', sql<string>`now()`).executeTakeFirst();
  const b = await db.deleteFrom('employee_sign_in_tokens').where('expires_at', '<', sql<string>`now() - interval '1 day'`).executeTakeFirst();
  return Number(a.numDeletedRows) + Number(b.numDeletedRows);
}
