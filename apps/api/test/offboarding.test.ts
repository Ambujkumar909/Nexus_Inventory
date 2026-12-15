import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addAsset, client, setup, signInAdmin, signInEmployee, signInRoot, submitRequest, type Call, type TestEnv } from './helpers';

let env: TestEnv;
let root: Call;
let admin: Call;

beforeAll(async () => {
  env = await setup();
  root = await signInRoot(env);
  admin = (await signInAdmin(env, root, 'Omar Offboard')).call;
});
afterAll(() => env.close());

const requestRow = (id: string) => env.db.selectFrom('asset_requests').select(['status', 'employee_id', 'assigned_asset_id']).where('id', '=', id).executeTakeFirstOrThrow();

async function personWithLaptop(extra: Record<string, unknown> = {}) {
  const r = await submitRequest(env, extra);
  await root('POST', `/api/requests/${r.id}/approve`);
  const laptop = await addAsset(root, 'Laptop');
  const out = await admin('POST', `/api/requests/${r.id}/assign`, { assetId: laptop.id });
  if (out.statusCode !== 200) throw new Error(out.body);
  const { employee_id } = await requestRow(r.id);
  return { requestId: r.id, laptop, employeeId: employee_id };
}

const start = (employeeId: string, extra: Record<string, unknown> = {}) => root('POST', '/api/offboardings', { employeeId, name: 'Esha Employee', ...extra });

describe('offboarding', () => {
  it('starting it closes open requests and lists what the person holds', async () => {
    const held = await personWithLaptop();
    const pending = await submitRequest(env, { employeeId: held.employeeId, category: 'Mouse', reason: 'Need a mouse please' });
    const res = await start(held.employeeId, { lastDay: '2026-12-31', note: 'Moving abroad' });
    expect(res.statusCode).toBe(201);
    expect(res.json().rejected).toEqual([pending.id]);
    expect((await requestRow(pending.id)).status).toBe('REJECTED');

    const detail = (await admin('GET', `/api/offboardings/${res.json().offboarding.id}`)).json();
    expect(detail.items).toHaveLength(1);
    expect(detail.items[0]).toMatchObject({ request_id: held.requestId, state: 'OUT' });
    const list = (await admin('GET', '/api/offboardings?status=OPEN')).json();
    expect(list.items.find((o: { id: string }) => o.id === res.json().offboarding.id).open_items).toBe(1);
  });

  it('while it is open, the database refuses new requests, approvals and hand-overs for that person', async () => {
    const held = await personWithLaptop();
    const approved = await submitRequest(env, { employeeId: held.employeeId, category: 'Monitor', reason: 'Second screen please' });
    // Start in the database directly with the approved request still open, as if the two met in a race.
    await env.db.insertInto('offboardings').values({ employee_id: held.employeeId, employee_name: 'Esha Employee' }).execute();

    const submit = await client(env.app)('POST', '/api/public/requests', {
      employeeId: held.employeeId.toUpperCase(), name: 'Esha Employee', email: 'other@corp.test', type: 'PERMANENT', category: 'Laptop', reason: 'Another laptop please',
    });
    expect(submit.statusCode).toBe(409);
    expect(submit.json().error).toBe('OFFBOARDING');
    const approve = await root('POST', `/api/requests/${approved.id}/approve`);
    expect(approve.statusCode).toBe(409);
    expect(approve.json().error).toBe('OFFBOARDING');
    // Returns still work.
    expect((await admin('POST', `/api/requests/${held.requestId}/return`, {})).statusCode).toBe(200);
  });

  it('a signed-in employee who is being offboarded cannot ask for anything new', async () => {
    const person = await signInEmployee(env, root);
    await start(person.employeeId);
    const res = await person.call('POST', '/api/employee/requests', { type: 'PERMANENT', category: 'Laptop', reason: 'Need one before I go' });
    expect(res.statusCode).toBe(409);
  });

  it('a lost unit is closed on the checklist, scrapped, and noted', async () => {
    const held = await personWithLaptop();
    const o = (await start(held.employeeId)).json().offboarding;
    const lost = await root('POST', `/api/offboardings/${o.id}/items/${held.requestId}/lost`, { note: 'Stolen from car, police report filed' });
    expect(lost.statusCode).toBe(200);
    const item = (await admin('GET', `/api/offboardings/${o.id}`)).json().items[0];
    expect(item.state).toBe('LOST');
    expect(item.unit.status).toBe('SCRAP');
    // A second try says it's already back.
    expect((await root('POST', `/api/offboardings/${o.id}/items/${held.requestId}/lost`, { note: 'again' })).statusCode).toBe(409);
  });

  it('a loan that is not this person’s cannot be marked lost on their checklist', async () => {
    const a = await personWithLaptop();
    const b = await personWithLaptop();
    const o = (await start(a.employeeId)).json().offboarding;
    expect((await root('POST', `/api/offboardings/${o.id}/items/${b.requestId}/lost`, { note: 'nope' })).statusCode).toBe(404);
    expect((await requestRow(b.requestId)).status).toBe('ASSIGNED');
  });

  it('completing is refused while anything is out, then marks the person as left and signs them out', async () => {
    const person = await signInEmployee(env, root);
    const r = await person.call('POST', '/api/employee/requests', { type: 'PERMANENT', category: 'Laptop', reason: 'Need a laptop to work' });
    expect(r.statusCode).toBe(201);
    await root('POST', `/api/requests/${r.json().id}/approve`);
    const laptop = await addAsset(root, 'Laptop');
    await admin('POST', `/api/requests/${r.json().id}/assign`, { assetId: laptop.id });

    const o = (await start(person.employeeId)).json().offboarding;
    const early = await root('POST', `/api/offboardings/${o.id}/complete`);
    expect(early.statusCode).toBe(409);
    expect(early.json().message).toMatch(/1 device is still out/);

    await admin('POST', `/api/requests/${r.json().id}/return`, {});
    const done = await root('POST', `/api/offboardings/${o.id}/complete`);
    expect(done.statusCode).toBe(200);
    expect(done.json().markedLeft).toBe(true);
    const dir = await env.db.selectFrom('employees').select('status').where('id', '=', person.id).executeTakeFirstOrThrow();
    expect(dir.status).toBe('LEFT');
    expect((await person.call('GET', '/api/employee/me')).statusCode).toBe(401);
    // Closed means closed.
    expect((await root('POST', `/api/offboardings/${o.id}/cancel`)).statusCode).toBe(409);
    // The checklist still shows what came back.
    expect((await admin('GET', `/api/offboardings/${o.id}`)).json().items[0].state).toBe('RETURNED');
  });

  it('cancelling reopens the gate; only one open offboarding per person', async () => {
    const held = await personWithLaptop();
    const o = (await start(held.employeeId)).json().offboarding;
    const twice = await start(held.employeeId.toLowerCase());
    expect(twice.statusCode).toBe(409);
    expect((await root('POST', `/api/offboardings/${o.id}/cancel`)).statusCode).toBe(200);
    expect((await submitRequest(env, { employeeId: held.employeeId, category: 'Mouse', reason: 'Need a mouse please' })).status).toBe('PENDING');
  });

  it('the person’s employee ID can’t be changed while their offboarding is open, so nothing new goes out under a new ID', async () => {
    const person = await signInEmployee(env, root);
    await start(person.employeeId);
    const edit = (employeeId: string) => root('PATCH', `/api/employees/${person.id}`, { employeeId, name: person.name, email: person.email });
    const res = await edit(`${person.employeeId}-NEW`);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'OFFBOARDING', message: expect.stringMatching(/finish or cancel/i) });
    const ask = await person.call('POST', '/api/employee/requests', { type: 'PERMANENT', category: 'Laptop', reason: 'Need one before I go' });
    expect(ask.statusCode).toBe(409);
    expect((await env.db.selectFrom('employees').select('employee_id').where('id', '=', person.id).executeTakeFirstOrThrow()).employee_id).toBe(person.employeeId);
    // A change of letter case is the same ID, and other details can still be fixed.
    expect((await edit(person.employeeId.toLowerCase())).statusCode).toBe(200);
    expect((await root('PATCH', `/api/employees/${person.id}`, { employeeId: person.employeeId, name: 'Esha E. Employee', email: person.email })).statusCode).toBe(200);
  });

  it('once the offboarding is cancelled the employee ID can change again', async () => {
    const person = await signInEmployee(env, root);
    const o = (await start(person.employeeId)).json().offboarding;
    expect((await root('POST', `/api/offboardings/${o.id}/cancel`)).statusCode).toBe(200);
    expect((await root('PATCH', `/api/employees/${person.id}`, { employeeId: `${person.employeeId}-2`, name: person.name, email: person.email })).statusCode).toBe(200);
  });

  it('race: a start that waits behind an ID change still being saved is refused, not left on the old ID', async () => {
    const person = await signInEmployee(env, root);
    const c = await env.pool.connect();
    await c.query('begin');
    await c.query('update employees set employee_id = $1 where id = $2', [`${person.employeeId}-R`, person.id]);
    const begun = start(person.employeeId);
    await new Promise((r) => setTimeout(r, 200)); // the start is now waiting for the person's lock
    await c.query('commit');
    c.release();
    const res = await begun;
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'CONFLICT', message: 'This person’s employee ID was just changed. Please check it and start again.' });
    expect(await env.db.selectFrom('offboardings').select('id').where('employee_id', '=', person.employeeId).execute()).toEqual([]);
  });

  it('race: an ID change that waits behind a start still being saved is refused', async () => {
    const person = await signInEmployee(env, root);
    const c = await env.pool.connect();
    await c.query('begin');
    await c.query('select pg_advisory_xact_lock(1001, hashtext(lower($1)))', [person.employeeId]);
    await c.query(`insert into offboardings (employee_id, employee_name) values ($1, 'Esha Employee')`, [person.employeeId]);
    const change = root('PATCH', `/api/employees/${person.id}`, { employeeId: `${person.employeeId}-R`, name: person.name, email: person.email });
    await new Promise((r) => setTimeout(r, 200));
    await c.query('commit');
    c.release();
    const res = await change;
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('OFFBOARDING');
    const ask = await person.call('POST', '/api/employee/requests', { type: 'PERMANENT', category: 'Laptop', reason: 'Need one before I go' });
    expect(ask.statusCode).toBe(409);
  });

  it('needs a name when the person is not in the directory', async () => {
    const res = await root('POST', '/api/offboardings', { employeeId: 'NOT-IN-DIR-1' });
    expect(res.statusCode).toBe(400);
  });

  it('roles: Admins can read, only Root can start, mark lost, complete or cancel; employees and strangers get nothing', async () => {
    const held = await personWithLaptop();
    expect((await admin('POST', '/api/offboardings', { employeeId: held.employeeId, name: 'X' })).statusCode).toBe(403);
    const o = (await start(held.employeeId)).json().offboarding;
    for (const url of [`/api/offboardings/${o.id}/complete`, `/api/offboardings/${o.id}/cancel`]) {
      expect((await admin('POST', url)).statusCode).toBe(403);
      expect((await client(env.app)('POST', url)).statusCode).toBe(401);
    }
    expect((await admin('POST', `/api/offboardings/${o.id}/items/${held.requestId}/lost`, { note: 'x' })).statusCode).toBe(403);
    expect((await client(env.app)('GET', '/api/offboardings')).statusCode).toBe(401);
    const person = await signInEmployee(env, root);
    expect((await person.call('GET', '/api/offboardings')).statusCode).toBe(401);
  });

  it('race: starting an offboarding while an approval and a hand-over run never leaves a new loan unseen', async () => {
    for (let round = 0; round < 10; round++) {
      const pendingReq = await submitRequest(env);
      const { employee_id } = await requestRow(pendingReq.id);
      const second = await submitRequest(env, { employeeId: employee_id, category: 'Monitor', reason: 'Second screen please' });
      await root('POST', `/api/requests/${second.id}/approve`);
      const monitor = await addAsset(root, 'Monitor');
      const [startRes] = await Promise.all([
        start(employee_id),
        root('POST', `/api/requests/${pendingReq.id}/approve`),
        admin('POST', `/api/requests/${second.id}/assign`, { assetId: monitor.id }),
      ]);
      expect(startRes.statusCode, `round ${round}`).toBe(201);
      const after = await requestRow(pendingReq.id);
      // Approved first and then closed by the start, or refused by the gate: never left open.
      expect(after.status, `round ${round} pending`).toBe('REJECTED');
      // The monitor is either out (and on the checklist) or the request was closed; never out on a closed request.
      const s = await requestRow(second.id);
      const detail = (await root('GET', `/api/offboardings/${startRes.json().offboarding.id}`)).json();
      if (s.status === 'ASSIGNED') expect(detail.items.map((i: { request_id: string }) => i.request_id)).toContain(second.id);
      else expect(s.status).toBe('REJECTED');
    }
  });

  it('every step is in the audit log with who did it', async () => {
    const rows = await env.db.selectFrom('audit_events').select(['action', 'actor_type']).where('entity_type', '=', 'offboardings').execute();
    expect(rows.some((r) => r.action === 'create')).toBe(true);
    expect(rows.some((r) => r.action === 'update')).toBe(true);
    expect(rows.filter((r) => r.actor_type === 'user').length).toBeGreaterThan(5);
  });
});
