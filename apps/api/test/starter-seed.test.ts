import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedStarter, STARTER_PEOPLE, STARTER_TEAM } from '../src/demo/starter';
import { brokenRules, client, sessionCookie, setup, type TestEnv } from './helpers';

const PASSWORD = 'Granite-Orchard-Lamp-71';

describe('starter data', () => {
  let env: TestEnv;
  beforeAll(async () => {
    env = await setup();
    await seedStarter(env.app, env.db, env.config, PASSWORD);
  }, 120_000);
  afterAll(() => env.close());

  it('has three sign-ins (Root, Admin, Employee) and eight people in the directory', async () => {
    const users = await env.owner.query<{ email: string; role: string }>('select email, role from users order by role');
    expect(users.rows).toEqual([
      { email: STARTER_PEOPLE.admin.email, role: 'ADMIN' },
      { email: STARTER_PEOPLE.root.email, role: 'ROOT' },
    ]);
    const dir = await env.owner.query<{ email: string }>('select email from employees order by email');
    expect(dir.rows.map((r) => r.email).sort()).toEqual([...Object.values(STARTER_PEOPLE), ...STARTER_TEAM].map((p) => p.email).sort());
  });

  it('Root and Admin sign in with the password', async () => {
    for (const p of [STARTER_PEOPLE.root, STARTER_PEOPLE.admin]) {
      const res = await client(env.app)('POST', '/api/auth/sign-in', { email: p.email, password: PASSWORD });
      expect(res.statusCode).toBe(200);
      expect(sessionCookie(res)).toBeTruthy();
    }
  });

  it('all three sign in to My requests with a password; the employee also has the starter one', async () => {
    for (const p of [...Object.values(STARTER_PEOPLE), ...STARTER_TEAM]) {
      const res = await client(env.app)('POST', '/api/public/employee/sign-in', { email: p.email, password: PASSWORD });
      expect(res.statusCode, p.email).toBe(204);
    }
    const list = await env.owner.query<{ email: string; has: boolean }>('select email, password_hash is not null as has from employees order by email');
    expect(list.rows.filter((r) => r.has).map((r) => r.email).sort()).toEqual([STARTER_PEOPLE.employee, ...STARTER_TEAM].map((p) => p.email).sort());
  });

  it('has 10 to 15 units in every category, unique tags, and units in every state', async () => {
    const cats = await env.owner.query<{ category: string; n: number }>('select category, count(*)::int n from assets group by 1');
    expect(cats.rows).toHaveLength(10);
    for (const c of cats.rows) expect(c.n, c.category).toBeGreaterThanOrEqual(10);
    for (const c of cats.rows) expect(c.n, c.category).toBeLessThanOrEqual(15);
    const states = await env.owner.query<{ status: string }>('select distinct status from assets');
    expect(states.rows.map((r) => r.status).sort()).toEqual(['ASSIGNED', 'AVAILABLE', 'MAINTENANCE', 'SCRAP']);
    const dupes = await env.owner.query('select serial_number from assets group by 1 having count(*) > 1');
    expect(dupes.rows).toEqual([]);
    expect(await brokenRules(env)).toEqual([]);
  });

  it('every request comes from one of the three', async () => {
    const who = await env.owner.query<{ employee_id: string }>('select distinct employee_id from asset_requests');
    const ids = Object.values(STARTER_PEOPLE).map((p) => p.employeeId);
    for (const r of who.rows) expect(ids).toContain(r.employee_id);
  });
});
