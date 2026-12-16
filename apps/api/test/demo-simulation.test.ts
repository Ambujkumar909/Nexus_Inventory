// Walks every request type through every path on the 100-unit demo data, as
// every role, and checks all data rules after each step.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_LOGINS, DEMO_PASSWORD, seedDemo, type DemoSummary } from '../src/demo/seed';
import { queueDueReminders } from '../src/modules/requests';
import { sealAuditEvents, verifyAuditChain } from '../src/modules/audit/chain';
import { brokenRules, client, deliverEmails, employeeCookie, linkToken, sessionCookie, setup, type Call, type TestEnv } from './helpers';

let env: TestEnv;
let summary: DemoSummary;
let root: Call;
let admin: Call;
const anon = () => client(env.app);

async function signIn(email: string, password = DEMO_PASSWORD) {
  return anon()('POST', '/api/auth/sign-in', { email, password });
}
async function unitByTag(tag: string): Promise<{ id: string; status: string; parent_asset_id: string | null }> {
  const { rows } = await env.owner.query('select id, status, parent_asset_id from assets where service_id = $1', [tag]);
  if (!rows[0]) throw new Error(`No unit ${tag}`);
  return rows[0];
}
async function request(id: string): Promise<{ status: string; assigned_asset_id: string | null; return_date: string | null }> {
  const { rows } = await env.owner.query('select status, assigned_asset_id, return_date::text from asset_requests where id = $1', [id]);
  return rows[0];
}
// Someone active with room for another open request (the limit is 3 each).
async function freePerson(): Promise<{ employeeId: string; name: string; email: string }> {
  const { rows } = await env.owner.query(`
    select e.employee_id as "employeeId", e.name, e.email from employees e
    where e.status = 'ACTIVE'
      and not exists (select 1 from offboardings o where o.employee_id = e.employee_id and o.status = 'OPEN')
      and (select count(*) from asset_requests r where r.employee_id = e.employee_id and r.status in ('PENDING','APPROVED')) < 3
      and (select count(*) from asset_requests r where lower(r.employee_email) = e.email and r.requested_at > now() - interval '1 day') < $1
    order by (select count(*) from asset_requests r where lower(r.employee_email) = e.email and r.requested_at > now() - interval '1 day'), e.employee_id
    limit 1`, [env.config.PUBLIC_MAX_PER_EMAIL_PER_DAY]);
  if (!rows[0]) throw new Error('No one left with room for another request');
  return rows[0];
}
async function newRequest(body: Record<string, unknown>) {
  const who = body.employeeId ? {} : await freePerson();
  const res = await anon()('POST', '/api/public/requests', { type: 'PERMANENT', reason: 'Simulation request', ...who, ...body });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}
const aarav = { employeeId: 'KS-2001', name: 'Aarav Sharma', email: 'aarav.sharma@kestrel.test' };
const myra = { employeeId: 'KS-2008', name: 'Myra Joshi', email: 'myra.joshi@kestrel.test' };
const zara = { employeeId: 'KS-2018', name: 'Zara Khan', email: 'zara.khan@kestrel.test' };

beforeAll(async () => {
  env = await setup();
  summary = await seedDemo(env.app, env.db, env.config);
  await deliverEmails(env);
  root = client(env.app, sessionCookie(await signIn(DEMO_LOGINS.root.email)));
  admin = client(env.app, sessionCookie(await signIn(DEMO_LOGINS.admins[0].email)));
}, 180_000);
afterAll(() => env.close());

// Every step ends with every data rule holding.
const step = (name: string, fn: () => Promise<void>) =>
  it(name, async () => {
    await fn();
    expect(await brokenRules(env)).toEqual([]);
  });

describe('who can do what', () => {
  step('anonymous callers get 401 on every staff screen', async () => {
    for (const url of ['/api/assets', '/api/reports/requests', '/api/users', '/api/audit', '/api/employees', '/api/offboardings', '/api/emails', '/api/reports/dashboard']) {
      expect((await anon()('GET', url)).statusCode, url).toBe(401);
    }
  });

  step('an admin gets 403 on Root-only actions', async () => {
    const pending = await newRequest({ category: 'Mouse' });
    const free = await unitByTag('TAG-0027');
    const checks: [string, string, unknown][] = [
      ['POST', `/api/assets/${free.id}/scrap`, {}],
      ['POST', '/api/assets', { brand: 'X', model: 'Y', category: 'Laptop', serialNumber: 'S-1', serviceId: 'T-1', purchaseDate: '2024-01-01' }],
      ['GET', '/api/users', undefined],
      ['GET', '/api/audit', undefined],
      ['PATCH', `/api/employees/${(await root('GET', '/api/employees?q=KS-2001')).json().items[0].id}`, { employeeId: 'KS-2001', name: 'X Y', email: 'x@kestrel.test' }],
      ['POST', '/api/offboardings', { employeeId: 'KS-2001' }],
      ['POST', '/api/bulk/scrap', { assetIds: [free.id] }],
    ];
    for (const [m, url, body] of checks) expect((await admin(m as 'GET', url, body)).statusCode, `${m} ${url}`).toBe(403);
    expect((await request(pending)).status).toBe('PENDING');
    expect((await unitByTag('TAG-0027')).status).toBe('AVAILABLE');
  });

  step('an admin approves and rejects requests, alone and in bulk', async () => {
    const one = await newRequest({ category: 'Mouse' });
    expect((await admin('POST', `/api/requests/${one}/approve`, {})).statusCode).toBe(200);
    expect((await request(one)).status).toBe('APPROVED');
    const two = await newRequest({ category: 'Keyboard' });
    expect((await admin('POST', `/api/requests/${two}/reject`, { reason: 'Not needed' })).statusCode).toBe(200);
    expect((await request(two)).status).toBe('REJECTED');
    const three = await newRequest({ category: 'Headset' });
    const four = await newRequest({ category: 'Monitor' });
    const bulk = await admin('POST', '/api/bulk/approve', { requestIds: [three, four] });
    expect(bulk.json()).toMatchObject({ done: 2 });
  });

  step('the Super Admin signs in with every power and stays out of what Root sees', async () => {
    const res = await signIn(DEMO_LOGINS.superAdmin.email);
    expect(res.statusCode).toBe(200);
    const owner = client(env.app, sessionCookie(res));
    const id = (await owner('GET', '/api/auth/me')).json().user.id as string;
    expect((await owner('GET', '/api/users')).json().users.some((u: { id: string }) => u.id === id)).toBe(true);
    const pendingId = await newRequest({ category: 'Mouse' });
    expect((await owner('POST', `/api/requests/${pendingId}/approve`, {})).statusCode).toBe(200);
    const users = (await root('GET', '/api/users')).json().users as { id: string; role: string }[];
    expect(users.some((u) => u.id === id || u.role === 'SUPER_ADMIN')).toBe(false);
    const audit = (await root('GET', '/api/audit?pageSize=200')).json().items as { actor_id: string | null; entity_id: string }[];
    expect(audit.some((e) => e.actor_id === id || e.entity_id === id)).toBe(false);
    expect((await root('PATCH', `/api/users/${id}/approval`, { approved: false })).statusCode).toBe(404);
  });

  step('a sign-up waiting for approval cannot sign in, and can once approved', async () => {
    expect((await signIn(DEMO_LOGINS.pending.email)).statusCode).not.toBe(200);
    const users = (await root('GET', '/api/users')).json().users as { id: string; email: string }[];
    const vikram = users.find((u) => u.email === DEMO_LOGINS.pending.email)!;
    expect((await root('PATCH', `/api/users/${vikram.id}/approval`, { approved: true })).statusCode).toBe(200);
    const res = await signIn(DEMO_LOGINS.pending.email);
    expect(res.statusCode).toBe(200);
    // Suspending signs them out at once.
    const call = client(env.app, sessionCookie(res));
    expect((await root('PATCH', `/api/users/${vikram.id}/approval`, { approved: false })).statusCode).toBe(200);
    expect((await call('GET', '/api/assets')).statusCode).toBe(401);
  });

  step('a wrong password is refused with a plain message', async () => {
    const res = await signIn(DEMO_LOGINS.root.email, 'not-the-password-123');
    expect(res.statusCode).toBe(401);
    expect(res.json().message).toBeTruthy();
  });
});

describe('permanent request: create, approve, assign with accessories, return', () => {
  let rid: string;
  step('anyone sends it and can track it with their employee ID only', async () => {
    rid = await newRequest({ ...myra, category: 'Laptop', reason: 'Second laptop for audits' });
    expect((await anon()('POST', '/api/public/track', { requestId: rid, employeeId: myra.employeeId })).statusCode).toBe(200);
    expect((await anon()('POST', '/api/public/track', { requestId: rid, employeeId: 'KS-2002' })).statusCode).toBe(404);
  });
  step('an admin cannot assign before Root approves', async () => {
    const laptop = await unitByTag('TAG-0020');
    expect((await admin('POST', `/api/requests/${rid}/assign`, { assetId: laptop.id })).statusCode).toBe(409);
  });
  step('Root approves; approving twice is refused', async () => {
    expect((await root('POST', `/api/requests/${rid}/approve`, {})).statusCode).toBe(200);
    expect((await root('POST', `/api/requests/${rid}/approve`, {})).statusCode).toBe(409);
  });
  step('an admin hands over laptop 20, and its charger goes with it', async () => {
    const laptop = await unitByTag('TAG-0020');
    expect((await admin('POST', `/api/requests/${rid}/assign`, { assetId: laptop.id })).statusCode).toBe(200);
    expect((await unitByTag('TAG-0020')).status).toBe('ASSIGNED');
    expect((await unitByTag('TAG-0050')).status).toBe('ASSIGNED'); // charger 20
  });
  step('the same unit cannot go to a second request, and a linked charger cannot go out alone', async () => {
    const other = await newRequest({ category: 'Laptop' });
    await root('POST', `/api/requests/${other}/approve`, {});
    expect((await admin('POST', `/api/requests/${other}/assign`, { assetId: (await unitByTag('TAG-0020')).id })).statusCode).toBe(409);
    const charger = await unitByTag('TAG-0049'); // charger 19, linked to laptop 19 on the shelf
    expect((await admin('POST', `/api/requests/${other}/assign`, { assetId: charger.id })).statusCode).toBeGreaterThanOrEqual(400);
    expect((await request(other)).status).toBe('APPROVED');
  });
  step('the return brings the laptop and its charger back', async () => {
    expect((await admin('POST', `/api/requests/${rid}/return`, {})).statusCode).toBe(200);
    expect((await request(rid)).status).toBe('RETURNED');
    expect((await unitByTag('TAG-0020')).status).toBe('AVAILABLE');
    expect((await unitByTag('TAG-0050')).status).toBe('AVAILABLE');
    expect((await admin('POST', `/api/requests/${rid}/return`, {})).statusCode).toBe(409);
  });
  step('the employee got an email at each step', async () => {
    const mails = (await deliverEmails(env)).filter((m) => m.to === myra.email);
    expect(mails.length).toBeGreaterThanOrEqual(3);
  });
});

describe('temporary request: due soon, overdue, returned into repair, repaired', () => {
  let rid: string;
  step('the loan due in two days and the overdue loan get reminder emails', async () => {
    await queueDueReminders(env.db, env.config);
    const kinds = await env.owner.query<{ kind: string; n: number }>(`select kind, count(*)::int n from email_outbox where kind in ('request.due_soon','request.overdue') group by 1`);
    const by = Object.fromEntries(kinds.rows.map((r) => [r.kind, r.n]));
    expect(by['request.due_soon']).toBeGreaterThanOrEqual(1);
    expect(by['request.overdue']).toBeGreaterThanOrEqual(1);
    // A second run does not send them again.
    const again = await queueDueReminders(env.db, env.config);
    expect(again.queued).toBe(0);
  });
  step('a return date in the past is refused', async () => {
    const res = await anon()('POST', '/api/public/requests', { ...zara, type: 'TEMPORARY', category: 'Laptop', reason: 'Trip', returnDate: '2020-01-01' });
    expect(res.statusCode).toBe(400);
  });
  step('the overdue loan comes back into repair, then the repair is finished', async () => {
    rid = summary.overdue;
    const unitId = (await request(rid)).assigned_asset_id!;
    expect((await admin('POST', `/api/requests/${rid}/return`, { toRepair: true, note: 'Hinge loose' })).statusCode).toBe(200);
    const { rows } = await env.owner.query('select status from assets where id = $1', [unitId]);
    expect(rows[0].status).toBe('MAINTENANCE');
    expect((await admin('POST', `/api/assets/${unitId}/maintenance/complete`, {})).statusCode).toBe(200);
    const after = await env.owner.query('select status from assets where id = $1', [unitId]);
    expect(after.rows[0].status).toBe('AVAILABLE');
  });
});

describe('replacement request', () => {
  step('needs the tag of the device being replaced, then goes through', async () => {
    const bad = await anon()('POST', '/api/public/requests', { ...zara, type: 'REPLACEMENT', category: 'Mobiles', reason: 'Phone broke' });
    expect(bad.statusCode).toBe(400);
    const rid = await newRequest({ ...zara, type: 'REPLACEMENT', category: 'Mobiles', reason: 'Phone screen broke', replacementServiceId: 'TAG-0088' });
    expect((await root('POST', `/api/requests/${rid}/approve`, {})).statusCode).toBe(200);
    expect((await admin('POST', `/api/requests/${rid}/assign`, { assetId: (await unitByTag('TAG-0093')).id })).statusCode).toBe(200);
    expect((await request(rid)).status).toBe('ASSIGNED');
  });
});

describe('rejection', () => {
  step('works with or without a reason, and a rejected request cannot then be approved or assigned', async () => {
    const plain = await newRequest({ category: 'Mouse' });
    expect((await root('POST', `/api/requests/${plain}/reject`, {})).statusCode).toBe(200);
    const rid = await newRequest({ category: 'iMac', reason: 'Bigger screen please' });
    expect((await root('POST', `/api/requests/${rid}/reject`, { reason: 'Laptops only for engineering' })).statusCode).toBe(200);
    expect((await root('POST', `/api/requests/${rid}/reject`, { reason: 'Again' })).statusCode).toBe(409);
    expect((await root('POST', `/api/requests/${rid}/approve`, {})).statusCode).toBe(409);
    expect((await admin('POST', `/api/requests/${rid}/assign`, { assetId: (await unitByTag('TAG-0100')).id })).statusCode).toBe(409);
  });
});

describe('employee sign-in by emailed link', () => {
  let me: Call;
  let mine: string;
  step('only people in the directory get a link, and it works once', async () => {
    expect((await anon()('POST', '/api/public/employee/sign-in-link', { email: 'stranger@example.test' })).statusCode).toBe(202);
    expect((await anon()('POST', '/api/public/employee/sign-in-link', { email: aarav.email })).statusCode).toBe(202);
    const mails = await deliverEmails(env);
    expect(mails.some((m) => m.to === 'stranger@example.test')).toBe(false);
    const token = linkToken(mails.find((m) => m.to === aarav.email)!.text);
    const res = await anon()('POST', '/api/public/employee/session', { token });
    me = client(env.app, employeeCookie(res));
    expect((await anon()('POST', '/api/public/employee/session', { token })).statusCode).toBe(400);
  });
  step('sees only their own requests, sends one, edits it and cancels it', async () => {
    const own = (await me('GET', '/api/employee/me')).json();
    expect(JSON.stringify(own)).toContain(aarav.employeeId);
    expect(JSON.stringify(own)).not.toContain('KS-2008');
    const res = await me('POST', '/api/employee/requests', { type: 'PERMANENT', category: 'Keyboard', reason: 'Ergonomic keyboard' });
    expect(res.statusCode).toBe(201);
    mine = (res.json().request?.id ?? res.json().id) as string;
    expect((await me('PATCH', `/api/employee/requests/${mine}`, { type: 'PERMANENT', category: 'Keyboard', reason: 'Split ergonomic keyboard' })).statusCode).toBe(200);
    expect((await me('POST', `/api/employee/requests/${mine}/cancel`, {})).statusCode).toBe(200);
    expect((await request(mine)).status).toBe('CANCELLED');
  });
  step('cannot cancel or edit a request that was handed over, or someone else’s', async () => {
    const { rows } = await env.owner.query(`select id from asset_requests where employee_id = 'KS-2001' and status = 'ASSIGNED' limit 1`);
    expect((await me('POST', `/api/employee/requests/${rows[0].id}/cancel`, {})).statusCode).toBeGreaterThanOrEqual(400);
    const other = await env.owner.query(`select id from asset_requests where employee_id = 'KS-2008' and status = 'PENDING' limit 1`);
    const target = other.rows[0]?.id ?? (await newRequest({ category: 'Mouse' }));
    expect((await me('POST', `/api/employee/requests/${target}/cancel`, {})).statusCode).toBeGreaterThanOrEqual(400);
    expect((await request(target)).status).toBe('PENDING');
  });
});

describe('bulk actions', () => {
  step('bulk approve: new requests go through, the rest say why', async () => {
    const a = await newRequest({ category: 'Headset' });
    const b = await newRequest({ category: 'Headset' });
    const { rows } = await env.owner.query(`select id from asset_requests where status = 'REJECTED' limit 1`);
    const res = await root('POST', '/api/bulk/approve', { requestIds: [a, b, rows[0].id, 'REQ-999999'] });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ done: 2, failed: 2 });
  });
  step('bulk assign refuses the same unit twice, then hands out two different units', async () => {
    const reqs = (await env.owner.query(`select id from asset_requests where status = 'APPROVED' and category = 'Headset' order by id limit 2`)).rows.map((r) => r.id);
    const h3 = await unitByTag('TAG-0084');
    const h4 = await unitByTag('TAG-0085');
    const crossed = await admin('POST', '/api/bulk/assign', { items: [{ requestId: reqs[0], assetId: h3.id }, { requestId: reqs[1], assetId: h3.id }] });
    expect(crossed.statusCode).toBe(400);
    for (const r of reqs) expect((await request(r)).status).toBe('APPROVED');
    const res = await admin('POST', '/api/bulk/assign', { items: [{ requestId: reqs[0], assetId: h3.id }, { requestId: reqs[1], assetId: h4.id }] });
    expect(res.json()).toMatchObject({ done: 2, failed: 0 });
  });
  step('bulk return into repair, and bulk scrap skips a unit that is out', async () => {
    const out = (await env.owner.query(`select id, assigned_asset_id from asset_requests where status = 'ASSIGNED' and category = 'Headset' limit 2`)).rows;
    const ret = await admin('POST', '/api/bulk/return', { requestIds: out.map((r) => r.id), toRepair: true, note: 'Ear cushions worn' });
    expect(ret.json().done).toBe(out.length);
    const stillOut = (await env.owner.query(`select assigned_asset_id from asset_requests where status = 'ASSIGNED' limit 1`)).rows[0].assigned_asset_id;
    const shelf = await unitByTag('TAG-0076'); // mouse 6 is already scrapped
    const spare = await unitByTag('TAG-0070'); // monitor 12
    const res = await root('POST', '/api/bulk/scrap', { assetIds: [stillOut, shelf.id, spare.id], reason: 'Simulation' });
    expect(res.json()).toMatchObject({ done: 1, failed: 2 });
    const { rows } = await env.owner.query('select status from assets where id = $1', [stillOut]);
    expect(rows[0].status).toBe('ASSIGNED');
  });
  step('more than 100 items is refused', async () => {
    const ids = Array.from({ length: 101 }, (_, i) => `REQ-${String(i).padStart(6, '0')}`);
    expect((await root('POST', '/api/bulk/approve', { requestIds: ids })).statusCode).toBe(400);
  });
});

describe('units: repair, scrap, accessories and edits', () => {
  step('a unit in repair or scrapped cannot be handed out', async () => {
    const rid = await newRequest({ category: 'Laptop' });
    await root('POST', `/api/requests/${rid}/approve`, {});
    expect((await admin('POST', `/api/requests/${rid}/assign`, { assetId: (await unitByTag('TAG-0015')).id })).statusCode).toBe(409);
    expect((await admin('POST', `/api/requests/${rid}/assign`, { assetId: (await unitByTag('TAG-0016')).id })).statusCode).toBe(409);
    expect((await request(rid)).status).toBe('APPROVED');
  });
  step('scrapping a laptop with a charger unlinks the charger', async () => {
    const laptop = await unitByTag('TAG-0018');
    expect((await root('POST', `/api/assets/${laptop.id}/scrap`, { reason: 'Motherboard failure' })).statusCode).toBe(200);
    expect((await unitByTag('TAG-0048')).parent_asset_id).toBeNull();
  });
  step('an edit proposed by an admin is approved or rejected by Root', async () => {
    const unit = await unitByTag('TAG-0027');
    const res = await admin('POST', `/api/assets/${unit.id}/revisions`, { brand: 'Lenovo', model: 'ThinkPad X1 Carbon Gen 11', category: 'Laptop', serial_number: 'KSLA0027', service_id: 'TAG-0027', specs: 'i7, 32GB, 2TB SSD' });
    expect(res.statusCode).toBe(201);
    const id = (res.json().revision?.id ?? res.json().id) as string;
    expect((await admin('POST', `/api/revisions/${id}/approve`, {})).statusCode).toBe(403);
    expect((await root('POST', `/api/revisions/${id}/reject`, { reason: 'Specs not verified' })).statusCode).toBe(200);
  });
  step('CSV import adds good rows and reports bad ones', async () => {
    const csv = 'Brand,Model,Category,Specification,Serial Number,Service ID,Date of Purchase\nDell,Latitude 5450,Laptop,i5,KSIMP1,TAG-IMP1,2024-05-01\nDell,Latitude 5450,Spaceship,i5,KSIMP2,TAG-IMP2,2024-05-01\nDell,Latitude 5450,Laptop,i5,KSLA0001,TAG-0001,2024-05-01\n';
    const res = await root('POST', '/api/assets/import', { csv });
    expect(res.statusCode).toBeLessThan(500);
    const added = await env.owner.query(`select count(*)::int n from assets where service_id = 'TAG-IMP1'`);
    expect(added.rows[0].n).toBe(1);
    expect((await env.owner.query(`select count(*)::int n from assets where service_id = 'TAG-IMP2'`)).rows[0].n).toBe(0);
    expect((await root('GET', '/api/assets/export')).statusCode).toBe(200);
  });
});

describe('offboarding', () => {
  step('Arjun cannot get anything new while his offboarding is open', async () => {
    const res = await anon()('POST', '/api/public/requests', { employeeId: 'KS-2007', name: 'Arjun Nair', email: 'arjun.nair@kestrel.test', type: 'PERMANENT', category: 'Mouse', reason: 'Mouse please' });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect((await root('PATCH', `/api/employees/${(await env.owner.query(`select id from employees where employee_id='KS-2007'`)).rows[0].id}`, { employeeId: 'KS-2099', name: 'Arjun Nair', email: 'arjun.nair@kestrel.test' })).statusCode).toBe(409);
  });
  step('it cannot complete while his laptop is out', async () => {
    expect((await root('POST', `/api/offboardings/${summary.offboarding}/complete`, {})).statusCode).toBe(409);
  });
  step('the laptop comes back with its charger and dock, and the checklist completes', async () => {
    const ob = (await root('GET', `/api/offboardings/${summary.offboarding}`)).json();
    const out = (ob.items as { request_id: string; state: string }[]).filter((i) => i.state === 'OUT');
    expect(out.length).toBe(1);
    expect((await admin('POST', `/api/requests/${out[0].request_id}/return`, {})).statusCode).toBe(200);
    expect((await unitByTag('TAG-0007')).status).toBe('AVAILABLE');
    expect((await unitByTag('TAG-0037')).status).toBe('AVAILABLE'); // charger 7
    expect((await unitByTag('TAG-0057')).status).toBe('AVAILABLE'); // dock 7
    expect((await root('POST', `/api/offboardings/${summary.offboarding}/complete`, {})).statusCode).toBe(200);
    const { rows } = await env.owner.query(`select status from employees where employee_id = 'KS-2007'`);
    expect(rows[0].status).toBe('LEFT');
  });
  step('someone who left gets no sign-in link', async () => {
    await anon()('POST', '/api/public/employee/sign-in-link', { email: 'arjun.nair@kestrel.test' });
    expect((await deliverEmails(env)).some((m) => m.to === 'arjun.nair@kestrel.test' && /token=/.test(m.text))).toBe(false);
  });
  step('a unit marked lost is scrapped with the reason', async () => {
    const { rows } = await env.owner.query(`select a.status from asset_requests r join assets a on a.id = r.assigned_asset_id where r.employee_id = 'KS-2017' and r.category = 'Headset'`);
    expect(rows[0].status).toBe('SCRAP');
  });
});

describe('offboarding with a lost unit, started live', () => {
  step('start, mark the one unit lost, complete', async () => {
    const { rows } = await env.owner.query(`
      select e.employee_id from employees e
      where e.status = 'ACTIVE'
        and not exists (select 1 from offboardings o where o.employee_id = e.employee_id and o.status = 'OPEN')
        and (select count(*) from asset_requests r where r.employee_id = e.employee_id and r.status = 'ASSIGNED') = 1
      order by e.employee_id limit 1`);
    const employeeId = rows[0].employee_id as string;
    const started = await root('POST', '/api/offboardings', { employeeId, note: 'Moving abroad' });
    expect(started.statusCode, started.body).toBe(201);
    const id = (started.json().offboarding?.id ?? started.json().id) as string;
    const ob = (await root('GET', `/api/offboardings/${id}`)).json();
    const item = (ob.items as { request_id: string; state: string }[]).find((i) => i.state === 'OUT')!;
    const unitId = (await request(item.request_id)).assigned_asset_id!;
    expect((await root('POST', `/api/offboardings/${id}/items/${item.request_id}/lost`, { note: 'Not handed back' })).statusCode).toBe(200);
    const unit = await env.owner.query('select status from assets where id = $1', [unitId]);
    expect(unit.rows[0].status).toBe('SCRAP');
    expect((await root('POST', `/api/offboardings/${id}/complete`, {})).statusCode).toBe(200);
    const after = await env.owner.query('select status from employees where employee_id = $1', [employeeId]);
    expect(after.rows[0].status).toBe('LEFT');
  });
});

describe('password reset', () => {
  step('the emailed link sets a new password once; the old one stops working', async () => {
    const email = DEMO_LOGINS.admins[1].email;
    expect((await anon()('POST', '/api/auth/password-reset/request', { email })).statusCode).toBe(202);
    const mail = (await deliverEmails(env)).find((m) => m.to === email)!;
    const token = linkToken(mail.text);
    expect((await anon()('POST', '/api/auth/password-reset/confirm', { token, newPassword: 'Copper-River-Stone-88' })).statusCode).toBe(204);
    expect((await anon()('POST', '/api/auth/password-reset/confirm', { token, newPassword: 'Copper-River-Stone-99' })).statusCode).toBe(400);
    expect((await signIn(email)).statusCode).toBe(401);
    expect((await signIn(email, 'Copper-River-Stone-88')).statusCode).toBe(200);
  });
});

describe('audit log', () => {
  step('records every step with who did it, and the sealed chain checks out', async () => {
    const res = (await root('GET', '/api/audit?pageSize=100')).json();
    expect(res.items.length).toBeGreaterThan(50);
    const actors = new Set((res.items as { actor_name?: string; actor?: { name?: string } }[]).map((i) => i.actor_name ?? i.actor?.name));
    expect(actors.size).toBeGreaterThan(1);
    const unit = await unitByTag('TAG-0020');
    const timeline = (await root('GET', `/api/reports/assets/${unit.id}/timeline`)).json();
    expect(JSON.stringify(timeline).length).toBeGreaterThan(100);
    await sealAuditEvents(env.db, 5000, 100);
    expect(await verifyAuditChain(env.db)).toEqual([]);
  });
});
