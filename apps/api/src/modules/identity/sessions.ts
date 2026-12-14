import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import type { UserRole } from '@nexus/shared';
import type { Config } from '../../config';
import type { Executor } from '../../db/database';

/**
 * Over HTTPS the cookie carries the __Host- prefix: browsers then accept it only
 * when it is Secure, has path=/ and names no domain, so another site on a sister
 * subdomain cannot plant or overwrite it (OWASP ASVS 3.4.4).
 */
export function sessionCookieName(config: Pick<Config, 'COOKIE_SECURE'>): string {
  return config.COOKIE_SECURE ? '__Host-nexus_session' : 'nexus_session';
}

/** Sign-ins kept per person; the oldest go first (a new browser each day can't pile them up). */
export const MAX_SESSIONS_PER_USER = 10;

const hashToken = (token: string) => createHash('sha256').update(token).digest();

export interface SessionUser {
  sessionId: string;
  userId: string;
  name: string;
  role: UserRole;
}

export async function createSession(
  db: Executor,
  config: Config,
  userId: string,
  meta: { ip?: string; userAgent?: string },
): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db
    .insertInto('sessions')
    .values({
      token_hash: hashToken(token),
      user_id: userId,
      expires_at: new Date(Date.now() + config.SESSION_IDLE_HOURS * 3_600_000).toISOString(),
      ip: meta.ip ?? null,
      user_agent: meta.userAgent?.slice(0, 300) ?? null,
    })
    .execute();
  await db
    .deleteFrom('sessions')
    .where('user_id', '=', userId)
    .where('id', 'not in', (eb) =>
      eb.selectFrom('sessions').select('id').where('user_id', '=', userId).orderBy('created_at', 'desc').orderBy('id', 'desc').limit(MAX_SESSIONS_PER_USER),
    )
    .execute();
  return token;
}

/**
 * Looks up a session and its user on every request, so a suspended or removed
 * admin loses access at once (issues C3 and M7). Slides the idle timeout.
 */
export async function findSession(db: Executor, config: Config, token: string): Promise<SessionUser | null> {
  if (!token || token.length > 100) return null;
  const row = await db
    .selectFrom('sessions as s')
    .innerJoin('users as u', 'u.id', 's.user_id')
    .select(['s.id as sessionId', 's.last_seen_at', 's.created_at', 'u.id as userId', 'u.name', 'u.role', 'u.is_approved'])
    .where('s.token_hash', '=', hashToken(token))
    .where('s.expires_at', '>', sql<string>`now()`)
    .executeTakeFirst();
  if (!row) return null;

  const maxAgeMs = config.SESSION_MAX_HOURS * 3_600_000;
  if (!row.is_approved || Date.now() - Date.parse(row.created_at) > maxAgeMs) {
    await db.deleteFrom('sessions').where('id', '=', row.sessionId).execute();
    return null;
  }

  // Refresh at most once every five minutes to keep writes low.
  if (Date.now() - Date.parse(row.last_seen_at) > 5 * 60_000) {
    const idleEnd = Date.now() + config.SESSION_IDLE_HOURS * 3_600_000;
    const hardEnd = Date.parse(row.created_at) + maxAgeMs;
    await db
      .updateTable('sessions')
      .set({ last_seen_at: new Date().toISOString(), expires_at: new Date(Math.min(idleEnd, hardEnd)).toISOString() })
      .where('id', '=', row.sessionId)
      .execute();
  }
  return { sessionId: row.sessionId, userId: row.userId, name: row.name, role: row.role };
}

export async function deleteSession(db: Executor, sessionId: string): Promise<void> {
  await db.deleteFrom('sessions').where('id', '=', sessionId).execute();
}

export async function deleteUserSessions(db: Executor, userId: string, exceptSessionId?: string): Promise<void> {
  let q = db.deleteFrom('sessions').where('user_id', '=', userId);
  if (exceptSessionId) q = q.where('id', '<>', exceptSessionId);
  await q.execute();
}

export async function purgeExpiredSessions(db: Executor): Promise<number> {
  const res = await db.deleteFrom('sessions').where('expires_at', '<=', sql<string>`now()`).executeTakeFirst();
  return Number(res.numDeletedRows);
}
