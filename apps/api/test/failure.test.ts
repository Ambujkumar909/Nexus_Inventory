import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { loadConfig } from '../src/config';
import { createDb, createPool } from '../src/db/database';
import { client, setup, type TestEnv } from './helpers';

/** What the API does when the database misbehaves. None of these may crash the process or hang. */
const envs: TestEnv[] = [];
afterAll(async () => {
  for (const e of envs) await e.close();
});
async function env(overrides: Record<string, string> = {}) {
  const e = await setup(overrides);
  envs.push(e);
  return e;
}

describe('database failures', () => {
  it('an idle pooled connection killed by a database restart does not crash the API', async () => {
    const e = await env();
    // Without a listener, Node turns the pool's 'error' event into a crash.
    expect(e.pool.listenerCount('error')).toBe(1);
    const seen: Error[] = [];
    e.pool.on('error', (err) => seen.push(err));
    // Warm the pool, then kill every connection it holds while they sit idle.
    await Promise.all([1, 2, 3].map(() => e.pool.query('select 1')));
    const admin = createPool(e.url, { max: 1 });
    const killed = await admin.query(`select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'nexus-api' and usename = 'nexus_app' and datname = current_database() and pid <> pg_backend_pid()`);
    await admin.end();
    expect(killed.rowCount).toBeGreaterThan(0);
    await expect.poll(() => seen.length, { timeout: 3_000 }).toBe(killed.rowCount);
    // The next request gets a fresh connection.
    expect((await client(e.app)('GET', '/api/health')).statusCode).toBe(200);
  });

  it('a query stuck behind a lock is stopped and answered with 503, not left hanging', async () => {
    const e = await env({ DB_STATEMENT_TIMEOUT_MS: '400' });
    const root = await (await import('./helpers')).signInRoot(e);
    const blocker = createPool(e.url, { max: 1 });
    const c = await blocker.connect();
    await c.query('begin');
    await c.query('lock table assets in access exclusive mode');
    const started = Date.now();
    const res = await root('GET', '/api/assets');
    expect(res.statusCode).toBe(503);
    expect(res.json().error).toBe('TIMEOUT');
    expect(Date.now() - started).toBeLessThan(3_000);
    await c.query('rollback');
    c.release();
    await blocker.end();
    expect((await root('GET', '/api/assets')).statusCode).toBe(200);
  });

  it('when every connection is busy, a request waits briefly then gets 503 instead of hanging', async () => {
    const e = await env({ DB_POOL_MAX: '2', DB_CONNECT_TIMEOUT_MS: '300' });
    const held = await Promise.all([e.pool.connect(), e.pool.connect()]);
    const started = Date.now();
    const res = await client(e.app)('GET', '/api/health');
    expect(res.statusCode).toBe(503);
    expect(res.json().error).toBe('UNAVAILABLE');
    expect(Date.now() - started).toBeLessThan(2_000);
    for (const h of held) h.release();
    expect((await client(e.app)('GET', '/api/health')).statusCode).toBe(200);
  });

  it('an unreachable database gives 503 with a clear message', async () => {
    const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: 'postgres://x:y@127.0.0.1:1/none', LOG_LEVEL: 'silent', DB_CONNECT_TIMEOUT_MS: '500' });
    const pool = createPool(config.DATABASE_URL, { connectTimeoutMs: 500, onIdleError: () => {} });
    const db = createDb(pool);
    const app = await buildApp({ config, db, logger: false });
    await app.ready();
    const res = await client(app)('GET', '/api/health');
    expect(res.statusCode).toBe(503);
    expect(res.headers['retry-after']).toBe('5');
    const signIn = await client(app)('POST', '/api/auth/sign-in', { email: 'a@b.test', password: 'whatever-123' });
    expect(signIn.statusCode).toBe(503);
    await app.close();
    await db.destroy();
  });
});
