import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addAsset, client, deliverEmails, employeeCookie, linkToken, setup, signInAdmin, signInEmployee, signInRoot, submitRequest, type Call, type TestEnv } from './helpers';

let env: TestEnv;
let root: Call;
let admin: Call;

beforeAll(async () => {
  env = await setup();
  root = await signInRoot(env);
  admin = (await signInAdmin(env, root, 'Elle Admin')).call;
});
afterAll(() => env.close());

const anon = () => client(env.app);
const laptop = { type: 'PERMANENT', category: 'Laptop', reason: 'My laptop is too slow to build on' };

describe('employee sign-in with an emailed link', () => {
  it('signs in once with the link, and the link then stops working', async () => {
    await root('POST', '/api/employees', { employeeId: 'E-LINK', name: 'Lina Link', email: 'lina@corp.test' });
    await deliverEmails(env);
    expect((await anon()('POST', '/api/public/employee/sign-in-link', { email: 'Lina@Corp.test' })).statusCode).toBe(202);
    const [mail] = (await deliverEmails(env)).filter((m) => m.to === 'lina@corp.test');
    expect(mail!.subject).toBe('Your Nexus Inventory sign-in link');
    expect(mail!.text).toMatch(/http:\/\/localhost:8080\/#\/employee\?token=/);
    const token = linkToken(mail!.text);

    const first = await anon()('POST', '/api/public/employee/session', { token });
    expect(first.statusCode).toBe(204);
    const set = String(first.headers['set-cookie']);
    expect(set).toMatch(/HttpOnly/);
    expect(set).toMatch(/SameSite=Strict/);
    const me = await client(env.app, employeeCookie(first))('GET', '/api/employee/me');
    expect(me.json().employee).toEqual({ name: 'Lina Link', employeeId: 'E-LINK', email: 'lina@corp.test' });

    expect((await anon()('POST', '/api/public/employee/session', { token })).statusCode).toBe(400);
  });

  it('gives the same answer for an unknown email, and sends nothing', async () => {
    await deliverEmails(env);
    const res = await anon()('POST', '/api/public/employee/sign-in-link', { email: 'stranger@corp.test' });
    expect(res.statusCode).toBe(202);
    const known = await anon()('POST', '/api/public/employee/sign-in-link', { email: 'lina@corp.test' });
    expect(known.json()).toEqual(res.json());
    expect((await deliverEmails(env)).map((m) => m.to)).toEqual(['lina@corp.test']);
  });

  it('only the newest link works, and only within 15 minutes', async () => {
    await env.db.deleteFrom('rate_limit_buckets' as never).execute();
    await deliverEmails(env);
    await anon()('POST', '/api/public/employee/sign-in-link', { email: 'lina@corp.test' });
    await anon()('POST', '/api/public/employee/sign-in-link', { email: 'lina@corp.test' });
    const [older, newer] = (await deliverEmails(env)).map((m) => linkToken(m.text));
    expect((await anon()('POST', '/api/public/employee/session', { token: older })).statusCode).toBe(400);
    await env.db.updateTable('employee_sign_in_tokens').set({ expires_at: new Date(Date.now() - 1000).toISOString() }).execute();
    expect((await anon()('POST', '/api/public/employee/session', { token: newer })).statusCode).toBe(400);
  });

  it('limits sign-in emails per address, quietly', async () => {
    await env.db.deleteFrom('rate_limit_buckets' as never).execute();
    await deliverEmails(env);
    for (let i = 0; i < 6; i++) expect((await anon()('POST', '/api/public/employee/sign-in-link', { email: 'lina@corp.test' })).statusCode).toBe(202);
    expect(await deliverEmails(env)).toHaveLength(3);
  });

  it('two tabs using one link at once: only one gets in', async () => {
    const e = await signInEmployee(env, root);
    await deliverEmails(env);
    await env.db.deleteFrom('rate_limit_buckets' as never).execute();
    await anon()('POST', '/api/public/employee/sign-in-link', { email: e.email });
    const token = linkToken((await deliverEmails(env))[0]!.text);
    const results = await Promise.all(Array.from({ length: 8 }, () => anon()('POST', '/api/public/employee/session', { token })));
    expect(results.filter((r) => r.statusCode === 204)).toHaveLength(1);
  });

  it('keeps the link secret out of the database and the outbox once sent', async () => {
    const tokens = await env.db.selectFrom('employee_sign_in_tokens').select('token_hash').execute();
    expect(tokens.every((t) => Buffer.isBuffer(t.token_hash) && t.token_hash.length === 32)).toBe(true);
    const sent = await env.db.selectFrom('email_outbox').select(['body', 'status']).where('kind', '=', 'employee.sign_in').execute();
    expect(sent.filter((m) => m.status === 'SENT').every((m) => m.body === '')).toBe(true);
  });

  it('someone marked as left is signed out at once and gets no new links', async () => {
    const e = await signInEmployee(env, root);
    expect((await e.call('GET', '/api/employee/me')).statusCode).toBe(200);
    expect((await root('POST', `/api/employees/${e.id}/status`, { status: 'LEFT' })).statusCode).toBe(200);
    expect((await e.call('GET', '/api/employee/me')).statusCode).toBe(401);
    await deliverEmails(env);
    await anon()('POST', '/api/public/employee/sign-in-link', { email: e.email });
    expect(await deliverEmails(env)).toHaveLength(0);
  });

  it('an admin session does not open employee pages, and an employee session does not open admin pages', async () => {
    const e = await signInEmployee(env, root);
    expect((await admin('GET', '/api/employee/me')).statusCode).toBe(401);
    expect((await e.call('GET', '/api/reports/requests')).statusCode).toBe(401);
    expect((await e.call('GET', '/api/employees')).statusCode).toBe(401);
    expect((await e.call('GET', '/api/auth/me')).statusCode).toBe(401);
  });

  it('signing out ends the employee session', async () => {
    const e = await signInEmployee(env, root);
    expect((await e.call('POST', '/api/employee/sign-out')).statusCode).toBe(204);
    expect((await e.call('GET', '/api/employee/me')).statusCode).toBe(401);
  });
});

describe('employee requests', () => {
  it('a signed-in request takes name and email from the directory and is marked verified', async () => {
    const e = await signInEmployee(env, root, { name: 'Vera Verified' });
    const res = await e.call('POST', '/api/employee/requests', { ...laptop, name: 'Someone Else', employeeId: 'HACK', email: 'hack@evil.test' });
    expect(res.statusCode).toBe(201);
    const row = await env.db.selectFrom('asset_requests').selectAll().where('id', '=', res.json().id).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ employee_id: e.employeeId, employee_name: 'Vera Verified', employee_email: e.email, verified: true, status: 'PENDING' });
    const detail = (await admin('GET', `/api/reports/requests/${row.id}`)).json();
    expect(detail.request.verified).toBe(true);
  });

  it('shows the employee only their own requests', async () => {
    const a = await signInEmployee(env, root);
    const b = await signInEmployee(env, root);
    const mine = (await a.call('POST', '/api/employee/requests', laptop)).json().id;
    await b.call('POST', '/api/employee/requests', laptop);
    const seen = (await a.call('GET', '/api/employee/me')).json().requests.map((r: { id: string }) => r.id);
    expect(seen).toEqual([mine]);
  });

  it('edits a pending request, but not one already approved, and never someone else’s', async () => {
    const a = await signInEmployee(env, root);
    const b = await signInEmployee(env, root);
    const id = (await a.call('POST', '/api/employee/requests', laptop)).json().id;
    const edit = { type: 'PERMANENT', category: 'Monitor', reason: 'Actually I need a second screen' };
    expect((await b.call('PATCH', `/api/employee/requests/${id}`, edit)).statusCode).toBe(404);
    expect((await a.call('PATCH', `/api/employee/requests/${id}`, edit)).statusCode).toBe(200);
    expect((await env.db.selectFrom('asset_requests').select(['category', 'reason']).where('id', '=', id).executeTakeFirstOrThrow()).category).toBe('Monitor');
    await root('POST', `/api/requests/${id}/approve`);
    expect((await a.call('PATCH', `/api/employee/requests/${id}`, edit)).statusCode).toBe(409);
  });

  it('cancels a pending or approved request, but not one handed over', async () => {
    const a = await signInEmployee(env, root);
    const p = (await a.call('POST', '/api/employee/requests', laptop)).json().id;
    expect((await a.call('POST', `/api/employee/requests/${p}/cancel`)).json().request.status).toBe('CANCELLED');
    expect((await a.call('POST', `/api/employee/requests/${p}/cancel`)).statusCode).toBe(409);

    const q = (await a.call('POST', '/api/employee/requests', laptop)).json().id;
    await root('POST', `/api/requests/${q}/approve`);
    const unit = await addAsset(root);
    await admin('POST', `/api/requests/${q}/assign`, { assetId: unit.id });
    const res = await a.call('POST', `/api/employee/requests/${q}/cancel`);
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/already been handed over/);
  });

  it('a cancelled request can no longer be approved or assigned', async () => {
    const a = await signInEmployee(env, root);
    const id = (await a.call('POST', '/api/employee/requests', laptop)).json().id;
    await a.call('POST', `/api/employee/requests/${id}/cancel`);
    expect((await root('POST', `/api/requests/${id}/approve`)).statusCode).toBe(409);
    const unit = await addAsset(root);
    expect((await admin('POST', `/api/requests/${id}/assign`, { assetId: unit.id })).statusCode).toBe(409);
  });

  it('race: cancel and hand-over at the same moment, exactly one wins, every time', async () => {
    for (let round = 0; round < 10; round++) {
      // A new person each round: the per-person daily limit would stop one person at five.
      const a = await signInEmployee(env, root);
      const id = (await a.call('POST', '/api/employee/requests', laptop)).json().id;
      await root('POST', `/api/requests/${id}/approve`);
      const unit = await addAsset(root);
      const [cancel, assign] = await Promise.all([a.call('POST', `/api/employee/requests/${id}/cancel`), admin('POST', `/api/requests/${id}/assign`, { assetId: unit.id })]);
      const wins = [cancel.statusCode, assign.statusCode].filter((s) => s === 200);
      expect(wins, `round ${round}: ${cancel.body} | ${assign.body}`).toHaveLength(1);
      const r = await env.db.selectFrom('asset_requests').select('status').where('id', '=', id).executeTakeFirstOrThrow();
      const u = await env.db.selectFrom('assets').select('status').where('id', '=', unit.id).executeTakeFirstOrThrow();
      if (cancel.statusCode === 200) expect([r.status, u.status]).toEqual(['CANCELLED', 'AVAILABLE']);
      else expect([r.status, u.status]).toEqual(['ASSIGNED', 'ASSIGNED']);
    }
  });

  it('the same open-request limit applies whether you use the form or sign in', async () => {
    const a = await signInEmployee(env, root);
    await submitRequest(env, { employeeId: a.employeeId, email: 'other@corp.test' });
    await submitRequest(env, { employeeId: a.employeeId, email: 'other@corp.test' });
    expect((await a.call('POST', '/api/employee/requests', laptop)).statusCode).toBe(201);
    expect((await a.call('POST', '/api/employee/requests', laptop)).statusCode).toBe(429);
  });

  it('with REQUIRE_EMPLOYEE_SIGN_IN, the anonymous form is closed but signed-in requests work', async () => {
    const e2 = await setup({ REQUIRE_EMPLOYEE_SIGN_IN: 'true' });
    try {
      const r2 = await signInRoot(e2);
      const res = await client(e2.app)('POST', '/api/public/requests', { employeeId: 'X1', name: 'X', email: 'x@corp.test', ...laptop });
      expect(res.statusCode).toBe(403);
      const emp = await signInEmployee(e2, r2);
      const sent = await emp.call('POST', '/api/employee/requests', laptop);
      expect(sent.statusCode).toBe(201);
      // Tracking without signing in is closed too; the employee sees status in My requests.
      const track = await client(e2.app)('POST', '/api/public/track', { requestId: sent.json().id, employeeId: emp.employeeId });
      expect(track.statusCode).toBe(403);
      expect((await emp.call('GET', '/api/employee/me')).json().requests.map((r: { id: string }) => r.id)).toContain(sent.json().id);
    } finally {
      await e2.close();
    }
  });
});

describe('the employee directory', () => {
  it('Root adds and edits people; Admins can look them up but not change them', async () => {
    const add = await root('POST', '/api/employees', { employeeId: 'DIR-1', name: 'Dee Directory', email: 'DEE@corp.test', department: 'Design' });
    expect(add.statusCode).toBe(201);
    expect(add.json().employee.email).toBe('dee@corp.test');
    expect((await root('POST', '/api/employees', { employeeId: 'dir-1', name: 'Dup', email: 'dup@corp.test' })).statusCode).toBe(409);
    // Admins add people (and may give a first password); editing, import and leaving stay with Roots.
    expect((await admin('POST', '/api/employees', { employeeId: 'DIR-2', name: 'Also Added', email: 'also@corp.test' })).statusCode).toBe(201);
    const found = await admin('GET', '/api/employees?q=dee');
    expect(found.json().items.map((p: { employee_id: string }) => p.employee_id)).toContain('DIR-1');
    const id = add.json().employee.id;
    expect((await root('PATCH', `/api/employees/${id}`, { employeeId: 'DIR-1', name: 'Dee Renamed', email: 'dee@corp.test' })).json().employee.name).toBe('Dee Renamed');
  });

  it('imports a CSV, updating people it already has and skipping bad rows with a reason', async () => {
    const csv = [
      'Employee ID,Name,Email,Department',
      'IMP-1,Ana Import,ana@corp.test,Sales',
      'IMP-2,Ben Import,not-an-email,Sales',
      'DIR-1,Dee Updated,dee@corp.test,Ops',
      'IMP-1,Ana Twice,ana2@corp.test,Sales',
      'IMP-3,Cat Clash,lina@corp.test,Ops',
      ',No Id,noid@corp.test,',
    ].join('\n');
    const res = await root('POST', '/api/employees/import', { csv });
    expect(res.statusCode).toBe(200);
    const report = res.json().report;
    expect(report).toMatchObject({ added: 1, updated: 1 });
    expect(report.skipped.map((s: { line: number }) => s.line)).toEqual([3, 5, 6, 7]);
    expect((await admin('GET', '/api/employees?q=Dee%20Updated')).json().total).toBe(1);
  });

  it('records directory changes in the audit log with who made them', async () => {
    const events = await env.db.selectFrom('audit_events').selectAll().where('entity_type', '=', 'employees').execute();
    expect(events.length).toBeGreaterThan(5);
    expect(events.filter((e) => e.action === 'create').every((e) => e.actor_type === 'user')).toBe(true);
  });
});
