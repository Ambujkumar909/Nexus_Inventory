/**
 * The audit log can't be quietly edited (migration 0015).
 *
 * The API signs in as nexus_app, which can read the log but can't write,
 * change, delete or switch off anything about it. Every event is also sealed
 * into a hash chain, so an edit made by someone with the owner's rights
 * (who can switch the guards off) shows up when the chain is checked.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chainHead, sealAuditEvents, verifyAuditChain } from '../src/modules/audit';
import { addAsset, appUrl, setup, signInRoot, submitRequest, type Call, type TestEnv } from './helpers';

const run = promisify(execFile);

describe('what the API’s own database login can do to the log', () => {
  let env: TestEnv;
  beforeAll(async () => {
    env = await setup();
    await signInRoot(env);
    await submitRequest(env);
  });
  afterAll(() => env.close());

  it('runs as nexus_app, not as the owner', async () => {
    expect((await env.pool.query('select current_user as u')).rows[0].u).toBe('nexus_app');
  });

  it('can read the log', async () => {
    expect(Number((await env.pool.query('select count(*) from audit_events')).rows[0].count)).toBeGreaterThan(0);
  });

  it.each([
    ['change an event', "update audit_events set actor_name = 'nobody'"],
    ['delete events', 'delete from audit_events'],
    ['empty the log', 'truncate audit_events'],
    ['add a made-up event', "insert into audit_events (actor_type, action, entity_type, entity_id) values ('system', 'delete', 'assets', 'x')"],
    ['switch the guards off', 'alter table audit_events disable trigger user'],
    ['drop a guard', 'drop trigger audit_events_no_change on audit_events'],
    ['skip every trigger for its session', "set session_replication_role = 'replica'"],
    ['change the chain', 'update audit_chain set hash = hash'],
    ['delete from the chain', 'delete from audit_chain'],
    ['add a link', "insert into audit_chain (seq, event_id, hash) values (999999, 999999, decode(repeat('00', 32), 'hex'))"],
    ['drop events from the sealing queue', 'delete from audit_unsealed'],
    ['give itself the owner’s rights', 'set role nexus'],
  ])('cannot %s', async (_what, statement) => {
    await expect(env.pool.query(statement)).rejects.toThrow(/permission denied|must be owner|must be superuser|not permitted/);
  });

  it('still writes the log through its normal work, and the sealed chain checks out', async () => {
    const root = await signInRoot(env);
    const unit = await addAsset(root);
    const r = await submitRequest(env);
    await root('POST', `/api/requests/${r.id}/approve`);
    await root('POST', `/api/requests/${r.id}/assign`, { assetId: unit.id });
    expect(await sealAuditEvents(env.db)).toBeGreaterThan(0);
    expect(await verifyAuditChain(env.db)).toEqual([]);
    const sealed = await env.pool.query('select count(*)::int as n from audit_chain');
    const events = await env.pool.query('select count(*)::int as n from audit_events');
    expect(sealed.rows[0].n).toBe(events.rows[0].n);
  });
});

describe('edits made with the owner’s rights are caught', () => {
  let env: TestEnv;
  let root: Call;
  beforeAll(async () => {
    env = await setup();
    root = await signInRoot(env);
    for (let i = 0; i < 5; i++) await addAsset(root);
    await sealAuditEvents(env.db);
    expect(await verifyAuditChain(env.db)).toEqual([]);
  });
  afterAll(() => env.close());

  /** Runs statements as the owner with the log's guards switched off, as an insider could. */
  async function behindTheGuards(...statements: string[]) {
    const c = await env.owner.connect();
    try {
      await c.query('begin');
      await c.query('alter table audit_events disable trigger user');
      await c.query('alter table audit_chain disable trigger user');
      for (const s of statements) await c.query(s);
      await c.query('alter table audit_events enable trigger user');
      await c.query('alter table audit_chain enable trigger user');
      await c.query('commit');
    } catch (err) {
      await c.query('rollback');
      throw err;
    } finally {
      c.release();
    }
  }

  const someEvent = async (offset: number) =>
    (await env.owner.query<{ id: string }>('select id::text from audit_events order by id offset $1 limit 1', [offset])).rows[0]!.id;

  it('a changed event', async () => {
    const id = await someEvent(2);
    await behindTheGuards(`update audit_events set after = after || '{"status":"RETIRED"}' where id = ${id}`);
    const problems = await verifyAuditChain(env.db);
    expect(problems).toContainEqual(expect.objectContaining({ problem: 'event or link was changed', event_id: id }));
    // Put it back so the next check starts clean.
    await behindTheGuards(`update audit_events set after = after - 'status' || '{"status":"AVAILABLE"}' where id = ${id}`);
  });

  it('a changed time or person', async () => {
    const id = await someEvent(1);
    const before = (await env.owner.query('select at::text as at, actor_name from audit_events where id = $1', [id])).rows[0];
    await behindTheGuards(`update audit_events set at = at - interval '1 microsecond' where id = ${id}`);
    expect(await verifyAuditChain(env.db)).toContainEqual(expect.objectContaining({ problem: 'event or link was changed', event_id: id }));
    await behindTheGuards(`update audit_events set at = '${before.at}' where id = ${id}`);
    await behindTheGuards(`update audit_events set actor_name = 'Someone Else' where id = ${id}`);
    expect(await verifyAuditChain(env.db)).toContainEqual(expect.objectContaining({ problem: 'event or link was changed', event_id: id }));
    await behindTheGuards(`update audit_events set actor_name = ${before.actor_name === null ? 'null' : `'${before.actor_name}'`} where id = ${id}`);
    expect(await verifyAuditChain(env.db)).toEqual([]);
  });

  it('a deleted event', async () => {
    const id = await someEvent(3);
    await behindTheGuards(`delete from audit_events where id = ${id}`);
    expect(await verifyAuditChain(env.db)).toContainEqual(expect.objectContaining({ problem: 'sealed event was removed', event_id: id }));
  });

  it('an event slipped in with the guards off', async () => {
    await behindTheGuards("insert into audit_events (actor_type, action, entity_type, entity_id) values ('system', 'delete', 'assets', 'forged')");
    await sealAuditEvents(env.db);
    const problems = await verifyAuditChain(env.db);
    expect(problems.filter((p) => p.problem === 'event was never sealed or queued')).toHaveLength(1);
  });

  it('a removed link in the middle of the chain', async () => {
    await behindTheGuards('delete from audit_chain where seq = 2');
    expect(await verifyAuditChain(env.db)).toContainEqual(expect.objectContaining({ problem: 'links 2 to 2 are missing' }));
  });
});

describe('cutting the newest events off the end', () => {
  it('reports the newest link as the latest, also past link 9, 99 and so on', async () => {
    const env = await setup();
    try {
      const root = await signInRoot(env);
      for (let i = 0; i < 12; i++) await addAsset(root);
      await sealAuditEvents(env.db);
      const { rows } = await env.owner.query<{ seq: string; hash: string }>(
        `select seq::text as seq, encode(hash, 'hex') as hash from audit_chain order by audit_chain.seq desc limit 1`,
      );
      expect(Number(rows[0].seq)).toBeGreaterThanOrEqual(10);
      expect(await chainHead(env.db)).toEqual({ seq: rows[0].seq, hash: rows[0].hash });
    } finally {
      await env.close();
    }
  });

  it('is caught by checking against a latest link saved earlier', async () => {
    const env = await setup();
    try {
      const root = await signInRoot(env);
      for (let i = 0; i < 3; i++) await addAsset(root);
      await sealAuditEvents(env.db);
      const saved = (await chainHead(env.db))!;
      expect(saved.hash).toMatch(/^[0-9a-f]{64}$/);
      expect(await verifyAuditChain(env.db, saved)).toEqual([]);

      // Remove the newest event and its link: the rest of the chain is still whole.
      const c = await env.owner.connect();
      await c.query('alter table audit_events disable trigger user');
      await c.query('alter table audit_chain disable trigger user');
      await c.query(`delete from audit_events where id = (select event_id from audit_chain where seq = ${saved.seq})`);
      await c.query(`delete from audit_chain where seq = ${saved.seq}`);
      await c.query('alter table audit_events enable trigger user');
      await c.query('alter table audit_chain enable trigger user');
      c.release();

      expect(await verifyAuditChain(env.db)).toEqual([]);
      expect(await verifyAuditChain(env.db, saved)).toEqual([expect.objectContaining({ problem: 'the saved latest link no longer matches' })]);
    } finally {
      await env.close();
    }
  });
});

describe('sealing', () => {
  let env: TestEnv;
  beforeAll(async () => {
    env = await setup({ DB_POOL_MAX: '12' });
    await signInRoot(env);
  });
  afterAll(() => env.close());

  it('seals an event whose transaction commits after newer ones were sealed', async () => {
    const slow = await env.pool.connect();
    await slow.query('begin');
    await slow.query(`insert into asset_requests (id, employee_id, employee_name, type, reason) values ('REQ-LATE01', 'LATE', 'Late', 'PERMANENT', 'slow')`);
    // Newer events commit and are sealed while the slow one is still open.
    for (let i = 0; i < 3; i++) await submitRequest(env);
    await sealAuditEvents(env.db);
    await slow.query('commit');
    slow.release();
    await sealAuditEvents(env.db);
    const late = await env.pool.query(
      `select c.seq from audit_chain c join audit_events e on e.id = c.event_id where e.entity_id = 'REQ-LATE01'`,
    );
    expect(late.rowCount).toBe(1);
    expect(await verifyAuditChain(env.db)).toEqual([]);
  });

  it('never seals an event twice when several sealers run at once', async () => {
    for (let i = 0; i < 60; i++) await submitRequest(env);
    await Promise.all(Array.from({ length: 6 }, () => sealAuditEvents(env.db, 7, 100)));
    const { rows } = await env.owner.query(`select
      (select count(*)::int from audit_events) as events,
      (select count(*)::int from audit_chain) as links,
      (select count(distinct event_id)::int from audit_chain) as distinct_events,
      (select count(*)::int from audit_unsealed) as queued`);
    expect(rows[0].events).toBeGreaterThan(60);
    expect(rows[0]).toEqual({ events: rows[0].events, links: rows[0].events, distinct_events: rows[0].events, queued: 0 });
    expect(await verifyAuditChain(env.db)).toEqual([]);
  });

  it('the audit-verify command says the log is intact and prints the latest link, and fails on a bad one', async () => {
    const cli = (args: string[]) =>
      run(process.execPath, ['--import', 'tsx', 'src/cli/audit-verify.ts', ...args], {
        env: { ...process.env, DATABASE_URL: appUrl(env.url) },
      });
    const ok = await cli([]);
    expect(ok.stdout).toContain('The audit log is intact.');
    const link = /Latest link: (\d+:[0-9a-f]{64})/.exec(ok.stdout)![1]!;
    expect((await cli([link])).stdout).toContain('The audit log is intact.');
    const wrong = `${link.split(':')[0]}:${'0'.repeat(64)}`;
    const bad = await cli([wrong]).then(
      () => null,
      (err: { code: number; stderr: string }) => err,
    );
    expect(bad?.code).toBe(1);
    expect(bad?.stderr).toContain('the saved latest link no longer matches');
  }, 60_000);
});
