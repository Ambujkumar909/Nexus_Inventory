import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addAsset,
  brokenRules,
  client,
  deliverEmails,
  linkToken,
  sessionCookie,
  setup,
  signInAdmin,
  signInEmployee,
  signInRoot,
  submitRequest,
  type Call,
  type TestEnv,
} from './helpers';

/**
 * Attacks aimed at the new features: emailed sign-in and reset links,
 * employees reaching other people's requests or staff pages, the audit log,
 * and role bypass on every new endpoint.
 */
let env: TestEnv;
let root: Call;
let admin: Call;

beforeAll(async () => {
  env = await setup();
  root = await signInRoot(env);
  admin = (await signInAdmin(env, root, 'Sami Secure')).call;
});
afterAll(() => env.close());

const UUID = '00000000-0000-4000-8000-000000000000';
const fill = (url: string) => url.replace(/:id/g, UUID).replace(/:accessoryId/g, UUID).replace(/:requestId/g, 'REQ-000001');
const anon = () => client(env.app);
const laptop = { type: 'PERMANENT', category: 'Laptop', reason: 'My laptop is too slow to build on' };

describe('employee pages and staff pages stay apart', () => {
  it('an employee session gets 401 on every staff and Root endpoint', async () => {
    const e = await signInEmployee(env, root);
    const staff = env.app.routeAccess().filter((r) => r.access === 'user' || r.access === 'root');
    expect(staff.length).toBeGreaterThan(40);
    for (const r of staff) {
      if (r.url === '/api/events') continue; // a stream; its guard is checked in events.test.ts
      const res = await e.call(r.method as 'GET', fill(r.url), r.method === 'GET' ? undefined : {});
      expect(res.statusCode, `${r.method} ${r.url}`).toBe(401);
    }
  });

  it('an Admin or Root session gets 401 on every employee endpoint', async () => {
    const mine = env.app.routeAccess().filter((r) => r.access === 'employee');
    expect(mine.length).toBeGreaterThanOrEqual(4);
    for (const who of [admin, root]) {
      for (const r of mine) {
        const res = await who(r.method as 'GET', fill(r.url), r.method === 'GET' ? undefined : laptop);
        expect(res.statusCode, `${r.method} ${r.url}`).toBe(401);
      }
    }
  });

  it('an employee cookie value sent as the staff cookie, or the other way round, opens nothing', async () => {
    const e = await signInEmployee(env, root);
    const value = e.cookie.split('=')[1]!;
    expect((await client(env.app, `nexus_session=${value}`)('GET', '/api/auth/me')).statusCode).toBe(401);
    const staff = await client(env.app)('POST', '/api/auth/sign-in', { email: 'root@nexus.test', password: 'root-password-123' });
    const staffValue = sessionCookie(staff).split('=')[1]!;
    expect((await client(env.app, `nexus_employee=${staffValue}`)('GET', '/api/employee/me')).statusCode).toBe(401);
  });

  it('every employee write is refused without the CSRF header', async () => {
    const e = await signInEmployee(env, root);
    const cookie = e.cookie;
    for (const r of env.app.routeAccess().filter((x) => x.access === 'employee' && x.method !== 'GET')) {
      const res = await env.app.inject({ method: r.method as 'POST', url: fill(r.url), headers: { cookie, 'content-type': 'application/json' }, payload: JSON.stringify(laptop) });
      expect(res.statusCode, `${r.method} ${r.url}`).toBe(403);
    }
  });
});

describe('an employee only ever reaches their own requests', () => {
  it('walking every request ID: someone else’s request reads exactly like one that does not exist', async () => {
    const mallory = await signInEmployee(env, root, { name: 'Mallory Mal' });
    const victim = await signInEmployee(env, root, { name: 'Victor Vic' });
    const theirs = (await victim.call('POST', '/api/employee/requests', laptop)).json().id as string;
    await submitRequest(env); // and one from the public form
    const max = Number(theirs.slice(4)) + 3;
    const missing = await mallory.call('POST', '/api/employee/requests/REQ-999999/cancel');
    for (let n = 1; n <= max; n++) {
      const id = `REQ-${String(n).padStart(6, '0')}`;
      const cancel = await mallory.call('POST', `/api/employee/requests/${id}/cancel`);
      const edit = await mallory.call('PATCH', `/api/employee/requests/${id}`, laptop);
      expect(cancel.statusCode, id).toBe(404);
      expect(cancel.body).toBe(missing.body);
      expect(edit.statusCode, id).toBe(404);
    }
    expect((await mallory.call('GET', '/api/employee/me')).json().requests).toEqual([]);
    const still = await env.db.selectFrom('asset_requests').select(['status', 'reason']).where('id', '=', theirs).executeTakeFirstOrThrow();
    expect(still).toMatchObject({ status: 'PENDING', reason: laptop.reason });
  });

  it('a signed-in request ignores any name, email, employee ID, status or verified flag in the body', async () => {
    const e = await signInEmployee(env, root, { name: 'Nora Normal' });
    const res = await e.call('POST', '/api/employee/requests', {
      ...laptop,
      employeeId: 'ROOT-1',
      name: 'Someone Else',
      email: 'attacker@evil.test',
      status: 'APPROVED',
      verified: false,
      assigned_asset_id: UUID,
    });
    expect(res.statusCode).toBe(201);
    const row = await env.db.selectFrom('asset_requests').selectAll().where('id', '=', res.json().id).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ employee_id: e.employeeId, employee_name: 'Nora Normal', employee_email: e.email, status: 'PENDING', verified: true, assigned_asset_id: null });
  });
});

describe('emailed links cannot be guessed, replayed or swapped', () => {
  it('2,000 guessed sign-in links and 2,000 guessed reset links: none works, and every answer is the same', async () => {
    const bodies = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      const token = randomBytes(32).toString('base64url');
      const s = await anon()('POST', '/api/public/employee/session', { token });
      expect(s.statusCode).toBe(400);
      bodies.add(s.body);
      const r = await anon()('POST', '/api/auth/password-reset/confirm', { token, newPassword: 'Brave-Otter-7319' });
      expect(r.statusCode).toBe(400);
      bodies.add(r.body);
    }
    expect(bodies.size).toBe(2);
    expect(await env.db.selectFrom('employee_sessions').select('id').where('ip', '=', '0.0.0.0').execute()).toEqual([]);
  });

  it('malformed, huge and odd tokens are refused cleanly', async () => {
    for (const token of ['', ' ', 'a', 'x'.repeat(5000), '../../etc/passwd', "' OR 1=1 --", '\u0000abc', '😀'.repeat(20), 42, null, ['a'], { $ne: '' }]) {
      for (const url of ['/api/public/employee/session', '/api/auth/password-reset/confirm']) {
        const res = await anon()('POST', url, { token, newPassword: 'Brave-Otter-7319' });
        expect(res.statusCode, `${url} ${JSON.stringify(token)?.slice(0, 30)}`).toBe(400);
      }
    }
  });

  it('a password reset link does not sign an employee in, and a sign-in link does not reset a password', async () => {
    const e = await signInEmployee(env, root);
    const { email } = await signInAdmin(env, root, 'Cross Over');
    await deliverEmails(env);
    await anon()('POST', '/api/public/employee/sign-in-link', { email: e.email });
    await anon()('POST', '/api/auth/password-reset/request', { email });
    const mail = await deliverEmails(env);
    const signIn = linkToken(mail.find((m) => m.to === e.email)!.text);
    const reset = linkToken(mail.find((m) => m.to === email)!.text);
    expect((await anon()('POST', '/api/public/employee/session', { token: reset })).statusCode).toBe(400);
    expect((await anon()('POST', '/api/auth/password-reset/confirm', { token: signIn, newPassword: 'Brave-Otter-7319' })).statusCode).toBe(400);
    // Both still work for what they are for: a wrong-place use does not burn them.
    expect((await anon()('POST', '/api/public/employee/session', { token: signIn })).statusCode).toBe(204);
    expect((await anon()('POST', '/api/auth/password-reset/confirm', { token: reset, newPassword: 'Brave-Otter-7319' })).statusCode).toBe(204);
  });

  it('a sign-in link for someone marked as left after it was sent does not work', async () => {
    const e = await signInEmployee(env, root);
    await deliverEmails(env);
    await anon()('POST', '/api/public/employee/sign-in-link', { email: e.email });
    const token = linkToken((await deliverEmails(env)).find((m) => m.to === e.email)!.text);
    await root('POST', `/api/employees/${e.id}/status`, { status: 'LEFT' });
    expect((await anon()('POST', '/api/public/employee/session', { token })).statusCode).toBe(400);
    expect((await e.call('GET', '/api/employee/me')).statusCode).toBe(401);
  });

  it('a reset link for an account removed after it was sent does not work', async () => {
    const a = await signInAdmin(env, root, 'Gone Soon');
    await deliverEmails(env);
    await anon()('POST', '/api/auth/password-reset/request', { email: a.email });
    const token = linkToken((await deliverEmails(env)).find((m) => m.to === a.email)!.text);
    expect((await root('DELETE', `/api/users/${a.id}`)).statusCode).toBeLessThan(300);
    expect((await anon()('POST', '/api/auth/password-reset/confirm', { token, newPassword: 'Brave-Otter-7319' })).statusCode).toBe(400);
  });

  it('an employee session that has run out, or was signed out, is refused even with the cookie kept', async () => {
    const e = await signInEmployee(env, root);
    await env.db.updateTable('employee_sessions').set({ expires_at: new Date(Date.now() - 1000).toISOString() }).execute();
    expect((await e.call('GET', '/api/employee/me')).statusCode).toBe(401);
    const f = await signInEmployee(env, root);
    expect((await f.call('POST', '/api/employee/sign-out')).statusCode).toBe(204);
    expect((await f.call('GET', '/api/employee/me')).statusCode).toBe(401);
  });

  it('only five employee sessions live at once; the oldest is dropped', async () => {
    const e = await signInEmployee(env, root);
    const calls: Call[] = [e.call];
    for (let i = 0; i < 6; i++) {
      await deliverEmails(env);
      await anon()('POST', '/api/public/employee/sign-in-link', { email: e.email });
      const token = linkToken((await deliverEmails(env)).find((m) => m.to === e.email)!.text);
      const res = await anon()('POST', '/api/public/employee/session', { token });
      const c = res.cookies.find((x) => x.name === 'nexus_employee')!;
      calls.push(client(env.app, `nexus_employee=${c.value}`));
      // The sign-in email limit is three per 15 minutes; clear it for this test.
      await env.db.deleteFrom('rate_limit_buckets' as never).execute();
    }
    const ok = await Promise.all(calls.map(async (c) => (await c('GET', '/api/employee/me')).statusCode));
    expect(ok.filter((s) => s === 200)).toHaveLength(5);
    expect(ok.slice(-5)).toEqual([200, 200, 200, 200, 200]);
  });
});

describe('the audit log', () => {
  it('a name built to look like JSON cannot change who the log says acted', async () => {
    const sneaky = await signInAdmin(env, root, 'Eve","t":"system","id":"x');
    await sneaky.call('POST', '/api/public/requests', laptop);
    const unit = await addAsset(root, 'Monitor');
    expect((await sneaky.call('POST', `/api/assets/${unit.id}/maintenance`, { note: 'Flicker' })).statusCode).toBe(200);
    const row = await env.db
      .selectFrom('audit_events')
      .select(['actor_type', 'actor_id', 'actor_name'])
      .where('entity_type', '=', 'assets')
      .where('entity_id', '=', unit.id)
      .where('action', '=', 'update')
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ actor_type: 'user', actor_id: sneaky.id, actor_name: 'Eve","t":"system","id":"x' });
  });

  it('no API input can write to the log, and the API’s own database login cannot change it', async () => {
    const before = Number((await env.pool.query('select count(*) from audit_events')).rows[0].count);
    for (const body of [{ actor_type: 'system' }, { audit: [{ action: 'delete' }] }, { 'nexus.actor': '{"t":"system"}' }]) {
      await admin('POST', '/api/public/requests', body);
      await root('POST', '/api/bulk/approve', body);
    }
    expect(Number((await env.pool.query('select count(*) from audit_events')).rows[0].count)).toBe(before);
    await expect(env.pool.query("update audit_events set actor_name = 'nobody'")).rejects.toThrow(/permission denied/);
    await expect(env.pool.query('delete from audit_events')).rejects.toThrow(/permission denied/);
    await expect(env.pool.query('truncate audit_events')).rejects.toThrow(/permission denied/);
  });

  it('a 100-row bulk action leaves exactly one log row per change, each with who did it', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 100; i++) ids.push((await submitRequest(env)).id);
    const mark = Number((await env.pool.query('select max(id) from audit_events')).rows[0].max);
    const res = await root('POST', '/api/bulk/approve', { requestIds: ids });
    expect(res.json().done).toBe(100);
    const rows = await env.db.selectFrom('audit_events').select(['entity_type', 'entity_id', 'actor_type', 'actor_name', 'after']).where('id', '>', String(mark)).execute();
    const approvals = rows.filter((r) => r.entity_type === 'asset_requests');
    expect(approvals).toHaveLength(100);
    expect(new Set(approvals.map((r) => r.entity_id))).toEqual(new Set(ids));
    expect(approvals.every((r) => r.actor_type === 'user' && r.actor_name === 'Rita Root' && (r.after as { status: string }).status === 'APPROVED')).toBe(true);
  });

  it('the log never holds a sign-in link, reset link, session token or password hash', async () => {
    const e = await signInEmployee(env, root);
    await anon()('POST', '/api/auth/password-reset/request', { email: 'root@nexus.test' });
    await e.call('POST', '/api/employee/requests', laptop);
    const { rows } = await env.pool.query<{ t: string }>('select coalesce(before::text, \'\') || coalesce(after::text, \'\') as t from audit_events');
    const all = rows.map((r) => r.t).join('\n');
    expect(all).not.toMatch(/token_hash|\\\\x[0-9a-f]{64}|\$argon2|\$2[aby]\$/);
    expect(await brokenRules(env)).toEqual([]);
  });
});
