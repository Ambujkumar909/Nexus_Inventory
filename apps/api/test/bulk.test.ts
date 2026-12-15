import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addAsset, client, setup, signInAdmin, signInEmployee, signInRoot, submitRequest, type Call, type TestEnv } from './helpers';

let env: TestEnv;
let root: Call;
let admin: Call;

beforeAll(async () => {
  env = await setup();
  root = await signInRoot(env);
  admin = (await signInAdmin(env, root, 'Bea Bulk')).call;
});
afterAll(() => env.close());

const status = async (id: string) => (await env.db.selectFrom('asset_requests').select('status').where('id', '=', id).executeTakeFirstOrThrow()).status;
const unitStatus = async (id: string) => (await env.db.selectFrom('assets').select('status').where('id', '=', id).executeTakeFirstOrThrow()).status;

async function pending(n: number) {
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push((await submitRequest(env)).id);
  return out;
}

describe('bulk actions', () => {
  it('approves many at once and says what happened to each', async () => {
    const ids = await pending(3);
    await root('POST', `/api/requests/${ids[1]}/reject`, { reason: 'Not needed now' });
    const res = await root('POST', '/api/bulk/approve', { requestIds: [...ids, ids[0]] });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.done).toBe(2);
    expect(body.failed).toBe(1);
    expect(body.results).toHaveLength(3); // the repeated id counts once
    expect(body.results.find((r: { id: string }) => r.id === ids[1])).toMatchObject({ ok: false });
    expect(await status(ids[0]!)).toBe('APPROVED');
    expect(await status(ids[2]!)).toBe('APPROVED');
  });

  it('hands out several units and refuses the same unit twice in one go', async () => {
    const ids = await pending(2);
    await root('POST', '/api/bulk/approve', { requestIds: ids });
    const a = await addAsset(root, 'Laptop');
    const b = await addAsset(root, 'Laptop');
    const dup = await admin('POST', '/api/bulk/assign', { items: [{ requestId: ids[0], assetId: a.id }, { requestId: ids[1], assetId: a.id }] });
    expect(dup.statusCode).toBe(400);
    expect(dup.json().message).toBe('The same device is picked for two requests. Pick a different device for each.');
    expect(await unitStatus(a.id)).toBe('AVAILABLE');
    const res = await admin('POST', '/api/bulk/assign', { items: [{ requestId: ids[0], assetId: a.id }, { requestId: ids[1], assetId: b.id }] });
    expect(res.json()).toMatchObject({ done: 2, failed: 0 });
    expect(await unitStatus(b.id)).toBe('ASSIGNED');

    const back = await admin('POST', '/api/bulk/return', { requestIds: [...ids, ids[0]], toRepair: true, note: 'Batch check' });
    expect(back.json()).toMatchObject({ done: 2, failed: 0 });
    // Each request once, named in the answer.
    expect(back.json().results.map((r: { id: string }) => r.id)).toEqual(ids);
    expect(await unitStatus(a.id)).toBe('MAINTENANCE');
    expect(await status(ids[0]!)).toBe('RETURNED');
  });

  it('scraps many units; one already out is reported, not scrapped', async () => {
    const spare = await addAsset(root, 'Mouse');
    const old = await addAsset(root, 'Keyboard');
    const [reqId] = await pending(1);
    await root('POST', `/api/requests/${reqId}/approve`);
    const outUnit = await addAsset(root, 'Laptop');
    await admin('POST', `/api/requests/${reqId}/assign`, { assetId: outUnit.id });
    const res = await root('POST', '/api/bulk/scrap', { assetIds: [spare.id, old.id, outUnit.id], reason: 'Year-end clear out' });
    const body = res.json();
    expect(body.done).toBe(2);
    expect(body.results.find((r: { id: string }) => r.id === outUnit.id)).toMatchObject({ ok: false, message: expect.stringMatching(/out with someone/) });
    expect(await unitStatus(spare.id)).toBe('SCRAP');
    expect(await unitStatus(outUnit.id)).toBe('ASSIGNED');
    expect(await status(reqId!)).toBe('ASSIGNED');
  });

  it('caps a single call at 100 items and checks the ids', async () => {
    const many = Array.from({ length: 101 }, () => '00000000-0000-4000-8000-000000000000');
    expect((await root('POST', '/api/bulk/approve', { requestIds: many })).statusCode).toBe(400);
    expect((await root('POST', '/api/bulk/approve', { requestIds: [] })).statusCode).toBe(400);
    const odd = await root('POST', '/api/bulk/approve', { requestIds: ["1' OR '1'='1"] });
    expect(odd.json()).toMatchObject({ done: 0, failed: 1 });
    expect((await root('POST', '/api/bulk/scrap', { assetIds: ['not-a-uuid'] })).statusCode).toBe(400);
    const missing = await root('POST', '/api/bulk/approve', { requestIds: ['00000000-0000-4000-8000-000000000000'] });
    expect(missing.json()).toMatchObject({ done: 0, failed: 1 });
  });

  it('roles: scrap is Root only; approve, assign and return need staff; employees and strangers are refused', async () => {
    const person = await signInEmployee(env, root);
    const anon = client(env.app);
    const cases: [string, unknown][] = [['/api/bulk/scrap', { assetIds: ['00000000-0000-4000-8000-000000000000'] }]];
    for (const [url, body] of cases) {
      expect((await admin('POST', url, body)).statusCode).toBe(403);
      expect((await anon('POST', url, body)).statusCode).toBe(401);
      expect((await person.call('POST', url, body)).statusCode).toBe(401);
    }
    const approved = await pending(2);
    const res = await admin('POST', '/api/bulk/approve', { requestIds: approved });
    expect(res.statusCode).toBe(200);
    expect(res.json().done).toBe(2);
    for (const [url, body] of [
      ['/api/bulk/approve', { requestIds: ['00000000-0000-4000-8000-000000000000'] }],
      ['/api/bulk/assign', { items: [{ requestId: '00000000-0000-4000-8000-000000000000', assetId: '00000000-0000-4000-8000-000000000001' }] }],
      ['/api/bulk/return', { requestIds: ['00000000-0000-4000-8000-000000000000'] }],
    ] as [string, unknown][]) {
      expect((await anon('POST', url, body)).statusCode).toBe(401);
      expect((await person.call('POST', url, body)).statusCode).toBe(401);
    }
  });

  it('race: two bulk hand-overs fighting over the same units never hand one unit out twice', async () => {
    const ids = await pending(6);
    await root('POST', '/api/bulk/approve', { requestIds: ids });
    const units = [await addAsset(root, 'Laptop'), await addAsset(root, 'Laptop'), await addAsset(root, 'Laptop')];
    const first = ids.slice(0, 3).map((requestId, i) => ({ requestId, assetId: units[i]!.id }));
    const second = ids.slice(3).map((requestId, i) => ({ requestId, assetId: units[2 - i]!.id }));
    const [a, b] = await Promise.all([admin('POST', '/api/bulk/assign', { items: first }), root('POST', '/api/bulk/assign', { items: second })]);
    expect(a.statusCode).toBe(200);
    expect(b.statusCode).toBe(200);
    expect(a.json().done + b.json().done).toBe(3);
    const held = await env.db
      .selectFrom('asset_requests')
      .select(['assigned_asset_id'])
      .where('status', '=', 'ASSIGNED')
      .where('assigned_asset_id', 'in', units.map((u) => u.id))
      .execute();
    expect(new Set(held.map((h) => h.assigned_asset_id)).size).toBe(3);
    expect(held).toHaveLength(3);
  });

  it('a bulk approval skips someone being offboarded and goes on with the rest', async () => {
    const ids = await pending(2);
    const leaving = (await env.db.selectFrom('asset_requests').select('employee_id').where('id', '=', ids[0]!).executeTakeFirstOrThrow()).employee_id;
    await env.db.insertInto('offboardings').values({ employee_id: leaving, employee_name: 'Esha Employee' }).execute();
    const res = (await root('POST', '/api/bulk/approve', { requestIds: ids })).json();
    expect(res.done).toBe(1);
    expect(res.results[0]).toMatchObject({ ok: false, message: expect.stringMatching(/offboard/i) });
  });
});
