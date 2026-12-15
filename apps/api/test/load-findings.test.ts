import { sql } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { enqueueEmail, memoryMailer, drainOutbox } from '../src/modules/notifications';
import { addAsset, setup, signInRoot, submitRequest, type Call, type TestEnv } from './helpers';

/** Problems the stress test of the new features found on a large dataset. */
describe('unit timeline on a large audit log', () => {
  let env: TestEnv;
  let root: Call;
  beforeAll(async () => {
    // A short statement limit: the old query walked the whole log and went past it.
    env = await setup({ DB_STATEMENT_TIMEOUT_MS: '150' });
    root = await signInRoot(env);
  });
  afterAll(() => env.close());

  it('answers from the index instead of walking the whole log', async () => {
    const unit = await addAsset(root);
    const req = await submitRequest(env);
    await root('POST', `/api/requests/${req.id}/approve`);
    expect((await root('POST', `/api/requests/${req.id}/assign`, { assetId: unit.id })).statusCode).toBe(200);
    expect((await root('POST', `/api/requests/${req.id}/return`, {})).statusCode).toBe(200);
    // Two million events about other units and requests, all newer than this unit's.
    // Written on a connection of its own, without the API's time limit.
    const filler = new pg.Client({ connectionString: env.url });
    await filler.connect();
    await filler.query(`insert into audit_events (actor_type, action, entity_type, entity_id, after)
                        select 'system', 'update', (array['assets', 'asset_requests', 'asset_requests'])[1 + g % 3], gen_random_uuid()::text, '{"status":"AVAILABLE"}'::jsonb
                        from generate_series(1, 2000000) g`);
    await filler.query('analyze audit_events');
    await filler.end();

    const res = await root('GET', `/api/reports/assets/${unit.id}/timeline`);
    // The old query read the whole log to find a handful, and went past the time limit (503).
    expect(res.statusCode).toBe(200);
    const events = res.json().events as { id: string; entity_type: string }[];
    // The unit's own events and its request's, newest first.
    expect(events.some((e) => e.entity_type === 'assets')).toBe(true);
    expect(events.some((e) => e.entity_type === 'asset_requests')).toBe(true);
    const ids = events.map((e) => BigInt(e.id));
    expect(ids).toEqual([...ids].sort((a, b) => (b > a ? 1 : b < a ? -1 : 0)));
  }, 120_000);

  it('still keeps only the newest 500', async () => {
    const unit = await addAsset(root);
    await env.owner.query(
      `insert into audit_events (actor_type, action, entity_type, entity_id, after)
       select 'system', 'update', 'assets', $1, jsonb_build_object('n', g) from generate_series(1, 700) g`,
      [unit.id],
    );
    const events = (await root('GET', `/api/reports/assets/${unit.id}/timeline`)).json().events as { after: { n?: number } }[];
    expect(events).toHaveLength(500);
    expect(events[0]!.after.n).toBe(700);
  });
});

describe('time limit on database statements', () => {
  it('still applies on the connection that ran the migrations', async () => {
    const env = await setup({ DB_STATEMENT_TIMEOUT_MS: '300', DB_POOL_MAX: '1' });
    try {
      // With one connection, this is the one the migrations used.
      const r = await sql<{ statement_timeout: string }>`show statement_timeout`.execute(env.db);
      expect(r.rows[0]!.statement_timeout).toBe('300ms');
      await expect(sql`select pg_sleep(2)`.execute(env.db)).rejects.toThrow(/statement timeout/);
    } finally {
      await env.close();
    }
  });
});

describe('email outbox with a backlog', () => {
  let env: TestEnv;
  beforeAll(async () => {
    env = await setup();
  });
  afterAll(() => env.close());

  it('sends a sign-in link before older status emails, so it arrives while it still works', async () => {
    for (let i = 0; i < 60; i++) await enqueueEmail(env.db, { kind: 'request.approved', to: `p${i}@corp.test`, subject: 'Approved', body: 'Your request is approved.' });
    await enqueueEmail(env.db, {
      kind: 'employee.sign_in',
      to: 'late@corp.test',
      subject: 'Your sign-in link',
      body: 'link',
      sensitive: true,
      expiresAt: new Date(Date.now() + 15 * 60_000),
    });
    const box = memoryMailer();
    await drainOutbox(env.db, box, 5);
    expect(box.sent.map((m) => m.to)).toContain('late@corp.test');
    expect(box.sent).toHaveLength(5);
    // The rest still go out, oldest first.
    await drainOutbox(env.db, box, 100);
    expect(box.sent).toHaveLength(61);
    expect(box.sent[5]!.to).toBe('p4@corp.test');
  });
});
