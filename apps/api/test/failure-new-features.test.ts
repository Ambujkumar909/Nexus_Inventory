import { createServer, type Server, type Socket } from 'node:net';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { drainOutbox, enqueueEmail, memoryMailer, smtpMailer, type Mailer } from '../src/modules/notifications';
import { addAsset, brokenRules, deliverEmails, setup, signInRoot, submitRequest, type Call, type TestEnv } from './helpers';

/**
 * Things going wrong in the middle of the new features: the database dropping
 * connections half way through a bulk action, a row held by someone else, a
 * mail server that stops answering, and a worker that dies after sending.
 */
let env: TestEnv;
let root: Call;

beforeAll(async () => {
  env = await setup({ DB_STATEMENT_TIMEOUT_MS: '1500' });
  root = await signInRoot(env);
});
afterAll(() => env.close());

async function approvedRequests(n: number) {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = await submitRequest(env);
    await root('POST', `/api/requests/${r.id}/approve`);
    ids.push(r.id);
  }
  return ids;
}

const killApiConnections = (admin: pg.Client) =>
  admin.query(`select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'nexus-api' and datname = current_database() and pid <> pg_backend_pid()`);

describe('bulk actions under failure', () => {
  it('a row held by someone else fails that one item as busy; the rest of the bulk action still runs', async () => {
    const ids = await approvedRequests(5);
    const units = await Promise.all(ids.map(() => addAsset(root, 'Laptop')));
    const holder = new pg.Client({ connectionString: env.url });
    await holder.connect();
    await holder.query('begin');
    await holder.query('select 1 from asset_requests where id = $1 for update', [ids[2]]);
    try {
      const res = await root('POST', '/api/bulk/assign', { items: ids.map((id, i) => ({ requestId: id, assetId: units[i]!.id })) });
      expect(res.statusCode, res.body).toBe(200);
      const body = res.json();
      expect(body.done).toBe(4);
      expect(body.results[2]).toMatchObject({ id: ids[2], ok: false });
      expect(body.results[2].message).toMatch(/try it again/i);
    } finally {
      await holder.query('rollback');
      await holder.end();
    }
    // Once the row is free, the same item goes through.
    const again = await root('POST', '/api/bulk/assign', { items: [{ requestId: ids[2], assetId: units[2]!.id }] });
    expect(again.json().done).toBe(1);
    expect(await brokenRules(env)).toEqual([]);
  });

  it('connections dropped again and again in the middle of a 100-row bulk hand-over: every item is either fully done or not done, and a re-run finishes the rest', async () => {
    const ids = await approvedRequests(100);
    const units: { id: string }[] = [];
    for (let i = 0; i < 100; i++) units.push(await addAsset(root, 'Laptop'));
    const items = ids.map((id, i) => ({ requestId: id, assetId: units[i]!.id }));
    const admin = new pg.Client({ connectionString: env.url });
    await admin.connect();
    let killing = true;
    const killer = (async () => {
      while (killing) {
        await killApiConnections(admin);
        await new Promise((r) => setTimeout(r, 15));
      }
    })();
    const first = await root('POST', '/api/bulk/assign', { items });
    killing = false;
    await killer;
    await admin.end();
    expect([200, 503]).toContain(first.statusCode);

    // Half-done items are impossible: a request is handed over exactly when its unit is out with that person.
    const reqs = await env.db.selectFrom('asset_requests').select(['id', 'status', 'assigned_asset_id', 'employee_id']).where('id', 'in', ids).execute();
    const unitRows = await env.db.selectFrom('assets').select(['id', 'status', 'last_assigned_to']).where('id', 'in', units.map((u) => u.id)).execute();
    const unitById = new Map(unitRows.map((u) => [u.id, u]));
    for (const [i, r] of reqs.entries()) {
      const u = unitById.get(items.find((x) => x.requestId === r.id)!.assetId)!;
      if (r.status === 'ASSIGNED') expect(u, `item ${i}`).toMatchObject({ status: 'ASSIGNED', last_assigned_to: r.employee_id });
      else expect([r.status, u.status], `item ${i}`).toEqual(['APPROVED', 'AVAILABLE']);
    }
    expect(await brokenRules(env)).toEqual([]);

    // A re-run does the rest; the ones already done are reported, not done twice.
    let pass = 0;
    let done = 0;
    while (done < 100 && pass < 5) {
      pass += 1;
      const res = await root('POST', '/api/bulk/assign', { items });
      expect(res.statusCode).toBe(200);
      done = (await env.db.selectFrom('asset_requests').select('id').where('id', 'in', ids).where('status', '=', 'ASSIGNED').execute()).length;
    }
    expect(done).toBe(100);
    const out = await env.db.selectFrom('assets').select(['id', 'status']).where('id', 'in', units.map((u) => u.id)).execute();
    expect(out.every((u) => u.status === 'ASSIGNED')).toBe(true);
    expect(await brokenRules(env)).toEqual([]);
  }, 120_000);
});

describe('a dropped connection never crashes the API', () => {
  it('a connection killed while a transaction holds it between two queries is reported, not thrown as an uncaught error', async () => {
    const admin = new pg.Client({ connectionString: env.url });
    await admin.connect();
    const { sql } = await import('kysely');
    await expect(
      env.db.transaction().execute(async (trx) => {
        await sql`select 1`.execute(trx);
        await killApiConnections(admin);
        // The connection dies while nobody is waiting on a query: pg emits 'error'
        // on the client. Without a listener, Node treats that as a crash.
        await new Promise((r) => setTimeout(r, 300));
        await sql`select 1`.execute(trx);
      }),
    ).rejects.toThrow();
    await admin.end();
    // And the API carries on.
    expect((await root('GET', '/api/auth/me')).statusCode).toBe(200);
  });
});

describe('email under failure', () => {
  it('a slow mail server: an email whose lease ran out while it waited in the batch is not sent twice by a second worker', async () => {
    await deliverEmails(env);
    for (let i = 0; i < 6; i++) await enqueueEmail(env.db, { kind: 'test', to: `slow${i}@corp.test`, subject: 's', body: 'b' });
    const sent: string[] = [];
    const slow: Mailer = {
      name: 'slow',
      async send(email) {
        await new Promise((r) => setTimeout(r, 120));
        sent.push(email.to);
      },
    };
    // Leases of 200 ms: by the third email of the first worker's batch, the lease it took has run out.
    const first = drainOutbox(env.db, slow, 6, 200);
    await new Promise((r) => setTimeout(r, 350));
    const second = drainOutbox(env.db, slow, 6, 200);
    await Promise.all([first, second]);
    await drainOutbox(env.db, slow, 6, 200);
    const mine = sent.filter((t) => t.startsWith('slow'));
    expect(new Set(mine).size).toBe(6);
    expect(mine).toHaveLength(6);
  });

  it('a mail server that accepts the connection and then says nothing is given up on quickly, not waited on for minutes', async () => {
    const sockets: Socket[] = [];
    const server: Server = createServer((s) => sockets.push(s));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    try {
      const mailer = smtpMailer(`smtp://127.0.0.1:${port}`, 'Nexus <no-reply@example.test>', { timeoutMs: 400 });
      const t0 = Date.now();
      await expect(mailer.send({ to: 'x@corp.test', subject: 's', text: 't' })).rejects.toThrow();
      expect(Date.now() - t0).toBeLessThan(3000);
    } finally {
      sockets.forEach((s) => s.destroy());
      server.close();
    }
  });

  it('the database going away just after an email was handed to the mail server: the email is kept, retried once its lease ends, and its secret is still wiped', async () => {
    await deliverEmails(env);
    await enqueueEmail(env.db, { kind: 'employee.sign_in', to: 'crash@corp.test', subject: 's', body: 'secret link', sensitive: true });
    const admin = new pg.Client({ connectionString: env.url });
    await admin.connect();
    const box = memoryMailer();
    const crashing: Mailer = {
      name: 'crashing',
      async send(email) {
        await box.send(email);
        await killApiConnections(admin);
      },
    };
    await drainOutbox(env.db, crashing, 10, 300).catch(() => undefined);
    await admin.end();
    // Still marked as being sent, under its lease; nothing is lost.
    const row = () => env.db.selectFrom('email_outbox').select(['status', 'body']).where('to_address', '=', 'crash@corp.test').executeTakeFirstOrThrow();
    expect(['SENDING', 'SENT']).toContain((await row()).status);
    await new Promise((r) => setTimeout(r, 400));
    await drainOutbox(env.db, box, 10, 300);
    expect(await row()).toEqual({ status: 'SENT', body: '' });
    // At most one extra copy: the mail server got it, then the database lost the note that it did.
    const copies = box.sent.filter((m) => m.to === 'crash@corp.test').length;
    expect(copies).toBeGreaterThanOrEqual(1);
    expect(copies).toBeLessThanOrEqual(2);
    expect(await brokenRules(env)).toEqual([]);
  });
});
