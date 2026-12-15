import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_LOGINS, DEMO_PASSWORD, seedDemo, type DemoSummary } from '../src/demo/seed';
import { queueDueReminders } from '../src/modules/requests';
import { brokenRules, client, sessionCookie, setup, type Call, type TestEnv } from './helpers';

describe('demo data', () => {
  let env: TestEnv;
  let summary: DemoSummary;
  let root: Call;
  beforeAll(async () => {
    env = await setup();
    summary = await seedDemo(env.app, env.db, env.config);
    const res = await client(env.app)('POST', '/api/auth/sign-in', { email: DEMO_LOGINS.root.email, password: DEMO_PASSWORD });
    root = client(env.app, sessionCookie(res));
  }, 120_000);
  afterAll(() => env.close());

  it('has about 100 units in every state and requests of every type at every step', async () => {
    expect(summary.units).toBe(100);
    const dash = (await root('GET', '/api/reports/dashboard')).json();
    expect(JSON.stringify(dash)).not.toBe('{}');
    const states = await env.owner.query<{ status: string; n: number }>('select status, count(*)::int n from assets group by 1');
    expect(states.rows.map((r) => r.status).sort()).toEqual(['ASSIGNED', 'AVAILABLE', 'MAINTENANCE', 'SCRAP']);
    const cats = await env.owner.query<{ n: number }>('select count(distinct category)::int n from assets');
    expect(cats.rows[0].n).toBe(10);
    const linked = await env.owner.query<{ n: number }>('select count(*)::int n from assets where parent_asset_id is not null');
    expect(linked.rows[0].n).toBeGreaterThanOrEqual(25);
    const req = await env.owner.query<{ status: string; type: string }>('select distinct status, type from asset_requests');
    const statuses = new Set(req.rows.map((r) => r.status));
    for (const st of ['PENDING', 'APPROVED', 'REJECTED', 'ASSIGNED', 'RETURNED', 'CANCELLED']) expect(statuses).toContain(st);
    const types = new Set(req.rows.map((r) => r.type));
    for (const t of ['PERMANENT', 'TEMPORARY', 'REPLACEMENT']) expect(types).toContain(t);
    const overdue = await env.owner.query<{ n: number }>(`select count(*)::int n from asset_requests where status = 'ASSIGNED' and return_date < current_date`);
    expect(overdue.rows[0].n).toBe(1);
    const verified = await env.owner.query<{ n: number }>(`select count(*)::int n from asset_requests where verified`);
    expect(verified.rows[0].n).toBe(2);
    const revisions = await env.owner.query<{ status: string }>('select distinct status from asset_revisions');
    expect(revisions.rows.map((r) => r.status).sort()).toEqual(['APPROVED', 'PENDING']);
    const obs = await env.owner.query<{ status: string }>('select status from offboardings order by status');
    expect(obs.rows.map((r) => r.status)).toEqual(['COMPLETED', 'OPEN']);
    const left = await env.owner.query<{ n: number }>(`select count(*)::int n from employees where status = 'LEFT'`);
    expect(left.rows[0].n).toBe(1);
    const audit = (await root('GET', '/api/audit')).json();
    expect(audit.items.length).toBeGreaterThan(0);
  });

  it('every staff login works, and one sign-up waits for approval', async () => {
    for (const a of DEMO_LOGINS.admins) {
      const res = await client(env.app)('POST', '/api/auth/sign-in', { email: a.email, password: DEMO_PASSWORD });
      expect(res.statusCode).toBe(200);
    }
    const users = (await root('GET', '/api/users')).json().users as { email: string; is_approved: boolean }[];
    expect(users.find((x) => x.email === DEMO_LOGINS.pending.email)?.is_approved).toBe(false);
  });

  it('has an offboarding in progress with a laptop and its charger still out', async () => {
    const ob = (await root('GET', `/api/offboardings/${summary.offboarding}`)).json();
    const text = JSON.stringify(ob);
    expect(text).toContain('OPEN');
    expect(text).toContain('Laptop');
    expect(text).toContain('Charger');
  });

  it('has a loan due in two days that gets a reminder email', async () => {
    await queueDueReminders(env.db, env.config);
    const { rows } = await env.owner.query(`select count(*)::int n from email_outbox where kind = 'request.due_soon' and (body ilike $1 or subject ilike $1)`, [`%${summary.dueSoon}%`]);
    expect(rows[0].n).toBeGreaterThan(0);
  });

  it('breaks none of the data rules', async () => {
    const broken = await brokenRules(env);
    expect(broken).toEqual([]);
  });

  it('refuses to run on a database that already has data', async () => {
    await expect(seedDemo(env.app, env.db, env.config)).rejects.toMatchObject({ alreadySeeded: true });
  });
});
