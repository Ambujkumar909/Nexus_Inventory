import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addAsset,
  brokenRules,
  client,
  deliverEmails,
  linkToken,
  setup,
  signInAdmin,
  signInEmployee,
  signInRoot,
  submitRequest,
  type Call,
  type TestEnv,
} from './helpers';

/**
 * Second round of hardening for the new features: each test here pins a bug
 * found by the harder round (or a race the first round did not try), and the
 * data rules in load/invariants.sql are checked after each one.
 */
let env: TestEnv;
let root: Call;
let admin: Call;

beforeAll(async () => {
  env = await setup();
  root = await signInRoot(env);
  admin = (await signInAdmin(env, root, 'Hana Harden')).call;
});
afterAll(() => env.close());

const requestRow = (id: string) =>
  env.db.selectFrom('asset_requests').select(['status', 'employee_id', 'assigned_asset_id']).where('id', '=', id).executeTakeFirstOrThrow();
const assetRow = (id: string) =>
  env.db.selectFrom('assets').select(['status', 'parent_asset_id', 'last_assigned_to']).where('id', '=', id).executeTakeFirstOrThrow();

async function approved(extra: Record<string, unknown> = {}) {
  const r = await submitRequest(env, extra);
  const res = await root('POST', `/api/requests/${r.id}/approve`);
  if (res.statusCode !== 200) throw new Error(res.body);
  return r.id;
}

/** A laptop with a charger linked, out on loan. */
async function laptopOutWithCharger() {
  const laptop = await addAsset(root, 'Laptop');
  const charger = await addAsset(root, 'Charger');
  expect((await admin('POST', `/api/assets/${laptop.id}/accessories`, { accessoryId: charger.id })).statusCode).toBe(200);
  const requestId = await approved();
  const out = await admin('POST', `/api/requests/${requestId}/assign`, { assetId: laptop.id });
  expect(out.statusCode, out.body).toBe(200);
  expect((await assetRow(charger.id)).status).toBe('ASSIGNED');
  return { laptop, charger, requestId };
}

describe('bugs found in the second round', () => {
  it('a bulk scrap does not scrap a charger that is out with its laptop', async () => {
    const { charger, laptop } = await laptopOutWithCharger();
    const res = await root('POST', '/api/bulk/scrap', { assetIds: [charger.id], reason: 'Clearing old stock' });
    expect(res.statusCode).toBe(200);
    expect(res.json().results[0]).toMatchObject({ id: charger.id, ok: false });
    expect(await assetRow(charger.id)).toMatchObject({ status: 'ASSIGNED', parent_asset_id: laptop.id });
    expect(await brokenRules(env)).toEqual([]);
  });

  it('a laptop marked lost on an offboarding takes its charger with it, instead of putting the charger back on the shelf', async () => {
    const { laptop, charger, requestId } = await laptopOutWithCharger();
    const { employee_id } = await requestRow(requestId);
    const started = await root('POST', '/api/offboardings', { employeeId: employee_id, name: 'Esha Employee' });
    expect(started.statusCode).toBe(201);
    const id = started.json().offboarding.id;
    const lost = await root('POST', `/api/offboardings/${id}/items/${requestId}/lost`, { note: 'Left on a train' });
    expect(lost.statusCode, lost.body).toBe(200);
    expect((await assetRow(laptop.id)).status).toBe('SCRAP');
    // The charger was in the same bag: it is lost too, not counted as on the shelf.
    expect(await assetRow(charger.id)).toMatchObject({ status: 'SCRAP', parent_asset_id: null });
    expect(lost.json().notes.join(' ')).toMatch(/charger/i);
    expect(await brokenRules(env)).toEqual([]);
  });

  it('a charger repaired while its laptop is out stays linked and on the shelf, and the data rules accept that', async () => {
    const laptop = await addAsset(root, 'Laptop');
    const charger = await addAsset(root, 'Charger');
    await admin('POST', `/api/assets/${laptop.id}/accessories`, { accessoryId: charger.id });
    expect((await admin('POST', `/api/assets/${charger.id}/maintenance`, { note: 'Frayed cable' })).statusCode).toBe(200);
    const requestId = await approved();
    const out = await admin('POST', `/api/requests/${requestId}/assign`, { assetId: laptop.id });
    expect(out.json().notes.join(' ')).toMatch(/did not go out/);
    expect((await admin('POST', `/api/assets/${charger.id}/maintenance/complete`)).statusCode).toBe(200);
    expect(await assetRow(charger.id)).toMatchObject({ status: 'AVAILABLE', parent_asset_id: laptop.id });
    expect(await brokenRules(env)).toEqual([]);
    // When the laptop comes back, nothing odd happens to the charger.
    expect((await admin('POST', `/api/requests/${requestId}/return`, {})).statusCode).toBe(200);
    expect((await assetRow(charger.id)).status).toBe('AVAILABLE');
  });

  it('race: a request sent at the moment an offboarding starts is never left open', async () => {
    const leaks: string[] = [];
    for (let round = 0; round < 25; round++) {
      const first = await submitRequest(env);
      const { employee_id } = await requestRow(first.id);
      const person = { employeeId: employee_id, name: 'Esha Employee', type: 'PERMANENT', category: 'Monitor', reason: 'A monitor for home please' };
      const [startRes, ...subs] = await Promise.all([
        root('POST', '/api/offboardings', { employeeId: employee_id, name: 'Esha Employee' }),
        client(env.app)('POST', '/api/public/requests', { ...person, email: `race${round}a@corp.test` }),
        client(env.app)('POST', '/api/public/requests', { ...person, email: `race${round}b@corp.test`, category: 'Mouse' }),
      ]);
      expect(startRes.statusCode).toBe(201);
      for (const s of subs) {
        expect([201, 409]).toContain(s.statusCode);
        if (s.statusCode === 201 && (await requestRow(s.json().id)).status === 'PENDING') leaks.push(`round ${round}: ${s.json().id}`);
      }
    }
    expect(leaks).toEqual([]);
    expect(await brokenRules(env)).toEqual([]);
  });

  it('race: a signed-in employee sending a request as their offboarding starts is refused or the request is closed', async () => {
    for (let round = 0; round < 15; round++) {
      const person = await signInEmployee(env, root);
      const [startRes, sub] = await Promise.all([
        root('POST', '/api/offboardings', { employeeId: person.employeeId }),
        person.call('POST', '/api/employee/requests', { type: 'PERMANENT', category: 'Laptop', reason: 'Laptop for my last week' }),
      ]);
      expect(startRes.statusCode).toBe(201);
      if (sub.statusCode === 201) expect((await requestRow(sub.json().id)).status, `round ${round}`).toBe('REJECTED');
      else expect(sub.statusCode).toBe(409);
    }
    expect(await brokenRules(env)).toEqual([]);
  });

  it('race: asking for several sign-in links at once still leaves only the newest one working', async () => {
    const person = await signInEmployee(env, root);
    await deliverEmails(env);
    await Promise.all(Array.from({ length: 3 }, () => client(env.app)('POST', '/api/public/employee/sign-in-link', { email: person.email })));
    const live = await env.db
      .selectFrom('employee_sign_in_tokens')
      .select('token_hash')
      .where('employee_id', '=', person.id)
      .where('used_at', 'is', null)
      .execute();
    expect(live).toHaveLength(1);
    const mails = (await deliverEmails(env)).filter((m) => m.to === person.email);
    const results = await Promise.all(mails.map((m) => client(env.app)('POST', '/api/public/employee/session', { token: linkToken(m.text) })));
    expect(results.filter((r) => r.statusCode === 204)).toHaveLength(1);
  });

  it('race: asking for several password reset links at once still leaves only the newest one working', async () => {
    const { email } = await signInAdmin(env, root, 'Rhea Reset');
    await deliverEmails(env);
    await Promise.all(Array.from({ length: 3 }, () => client(env.app)('POST', '/api/auth/password-reset/request', { email })));
    const user = await env.db.selectFrom('users').select('id').where('email', '=', email).executeTakeFirstOrThrow();
    const live = await env.db.selectFrom('password_reset_tokens').select('token_hash').where('user_id', '=', user.id).where('used_at', 'is', null).execute();
    expect(live).toHaveLength(1);
  });
});
