import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { countRoots, findSession, purgeExpiredSessions, setPassword, upsertRoot } from '../src/modules/identity';
import { ROOT, client, sessionCookie, setup, signInAdmin, signInRoot, type Call, type TestEnv } from './helpers';

let env: TestEnv;
let root: Call;

beforeAll(async () => {
  env = await setup({ SESSION_IDLE_HOURS: '12', SESSION_MAX_HOURS: '168' });
  root = await signInRoot(env);
});
afterAll(() => env.close());

async function freshSession(email = ROOT.email, password = ROOT.password) {
  const res = await client(env.app)('POST', '/api/auth/sign-in', { email, password });
  expect(res.statusCode).toBe(200);
  const cookie = sessionCookie(res);
  return { cookie, token: cookie.split('=')[1]!, call: client(env.app, cookie) };
}

describe('session lifetime', () => {
  it('a session that sat idle past its end is refused', async () => {
    const s = await freshSession();
    await sql`update sessions set expires_at = now() - interval '1 minute' where token_hash = sha256(convert_to(${s.token}, 'UTF8'))`.execute(env.db);
    expect((await s.call('GET', '/api/auth/me')).statusCode).toBe(401);
  });

  it('a session older than the longest allowed age is refused and deleted, even if used recently', async () => {
    const s = await freshSession();
    await sql`update sessions set created_at = now() - interval '200 hours' where token_hash = sha256(convert_to(${s.token}, 'UTF8'))`.execute(env.db);
    expect(await findSession(env.db, env.config, s.token)).toBeNull();
    const left = await sql<{ n: string }>`select count(*) as n from sessions where token_hash = sha256(convert_to(${s.token}, 'UTF8'))`.execute(env.db);
    expect(Number(left.rows[0]!.n)).toBe(0);
  });

  it('using a session pushes its idle end forward, never past the longest allowed age', async () => {
    const s = await freshSession();
    await sql`update sessions set last_seen_at = now() - interval '10 minutes', created_at = now() - interval '167 hours'
              where token_hash = sha256(convert_to(${s.token}, 'UTF8'))`.execute(env.db);
    expect(await findSession(env.db, env.config, s.token)).not.toBeNull();
    const row = await sql<{ left_hours: number }>`
      select extract(epoch from (expires_at - now())) / 3600 as left_hours from sessions where token_hash = sha256(convert_to(${s.token}, 'UTF8'))`.execute(env.db);
    // 168h max age, 167h already used: about one hour left, not the 12h idle window.
    expect(Number(row.rows[0]!.left_hours)).toBeLessThan(1.1);
    expect(Number(row.rows[0]!.left_hours)).toBeGreaterThan(0.9);
  });

  it('the hourly sweep deletes expired sessions only', async () => {
    const live = await freshSession();
    const dead = await freshSession();
    await sql`update sessions set expires_at = now() - interval '1 second' where token_hash = sha256(convert_to(${dead.token}, 'UTF8'))`.execute(env.db);
    expect(await purgeExpiredSessions(env.db)).toBeGreaterThanOrEqual(1);
    expect((await live.call('GET', '/api/auth/me')).statusCode).toBe(200);
  });

  it('a made-up or empty token finds nothing', async () => {
    expect(await findSession(env.db, env.config, 'not-a-real-token')).toBeNull();
    expect(await findSession(env.db, env.config, '')).toBeNull();
  });
});

describe('changing a password', () => {
  it('needs the current password, and signs out every other session', async () => {
    const { call: admin, email } = await signInAdmin(env, root, 'Pia Password');
    const other = await freshSession(email, 'admin-password-123');

    expect((await admin('POST', '/api/auth/password', { currentPassword: 'wrong-one', newPassword: 'brand-new-pass-1' })).statusCode).toBe(400);
    expect((await admin('POST', '/api/auth/password', { currentPassword: 'admin-password-123', newPassword: 'short' })).statusCode).toBe(400);
    expect((await admin('POST', '/api/auth/password', { currentPassword: 'admin-password-123', newPassword: 'brand-new-pass-1' })).statusCode).toBe(204);

    expect((await admin('GET', '/api/auth/me')).statusCode).toBe(200);
    expect((await other.call('GET', '/api/auth/me')).statusCode).toBe(401);
    expect((await client(env.app)('POST', '/api/auth/sign-in', { email, password: 'admin-password-123' })).statusCode).toBe(401);
    expect((await client(env.app)('POST', '/api/auth/sign-in', { email, password: 'brand-new-pass-1' })).statusCode).toBe(200);
  });
});

describe('command-line account tools', () => {
  it('seed-root creates a Root once, then promotes an existing account and resets its password', async () => {
    const before = await countRoots(env.db);
    expect(await upsertRoot(env.db, { email: 'Second.Root@Nexus.test', name: 'Sec Root', employeeId: 'R002', password: 'second-root-pass' })).toBe('created');
    expect(await countRoots(env.db)).toBe(before + 1);

    const { email } = await signInAdmin(env, root, 'Pro Moted');
    const adminSession = await freshSession(email, 'admin-password-123');
    expect(await upsertRoot(env.db, { email, name: 'ignored', employeeId: 'ignored', password: 'promoted-pass-123' })).toBe('promoted');
    expect((await adminSession.call('GET', '/api/auth/me')).statusCode).toBe(401);
    const me = await (await freshSession(email, 'promoted-pass-123')).call('GET', '/api/auth/me');
    expect(me.json().user.role).toBe('ROOT');
  });

  it('reset-password sets a new password and ends existing sessions; an unknown email changes nothing', async () => {
    const { email } = await signInAdmin(env, root, 'Res Et');
    const s = await freshSession(email, 'admin-password-123');
    expect(await setPassword(env.db, email.toUpperCase(), 'reset-pass-12345')).toBe(true);
    expect((await s.call('GET', '/api/auth/me')).statusCode).toBe(401);
    expect((await freshSession(email, 'reset-pass-12345')).cookie).toBeTruthy();
    expect(await setPassword(env.db, 'nobody@nexus.test', 'reset-pass-12345')).toBe(false);
  });
});
