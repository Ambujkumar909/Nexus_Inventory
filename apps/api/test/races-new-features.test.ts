import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addAsset, brokenRules, setup, signInAdmin, signInEmployee, signInRoot, submitRequest, type Call, type TestEnv } from './helpers';

/**
 * Many callers at once on the new features: 100-row bulk actions racing each
 * other and racing single hand-overs and returns, accessories linked while
 * their unit goes out, and offboardings closing while returns come in. After
 * each race the data rules in load/invariants.sql must all hold.
 */
let env: TestEnv;
let root: Call;
let admins: Call[];

beforeAll(async () => {
  env = await setup({ DB_POOL_MAX: '20' });
  root = await signInRoot(env);
  admins = [];
  for (let i = 0; i < 3; i++) admins.push((await signInAdmin(env, root, `Racer ${i}`)).call);
});
afterAll(() => env.close());

async function approvedRequests(n: number, extra: Record<string, unknown> = {}) {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) ids.push((await submitRequest(env, extra)).id);
  const res = await root('POST', '/api/bulk/approve', { requestIds: ids });
  expect(res.json().done).toBe(n);
  return ids;
}
async function units(n: number, category = 'Laptop') {
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push((await addAsset(root, category)).id);
  return out;
}
const statusOf = async (ids: string[]) =>
  new Map((await env.db.selectFrom('asset_requests').select(['id', 'status', 'assigned_asset_id']).where('id', 'in', ids).execute()).map((r) => [r.id, r]));

describe('bulk actions racing each other', () => {
  it('two 100-row bulk hand-overs with crossed pairs, plus single hand-overs of the same units: no unit goes out twice', async () => {
    const reqs = await approvedRequests(100);
    const laptops = await units(100);
    const a = reqs.map((r, i) => ({ requestId: r, assetId: laptops[i]! }));
    const b = reqs.map((r, i) => ({ requestId: r, assetId: laptops[(i + 50) % 100]! }));
    const singles = reqs.slice(0, 30).map((r, i) => admins[2]!('POST', `/api/requests/${r}/assign`, { assetId: laptops[(i + 7) % 100]! }));
    const [ra, rb, ...rs] = await Promise.all([admins[0]!('POST', '/api/bulk/assign', { items: a }), admins[1]!('POST', '/api/bulk/assign', { items: b }), ...singles]);
    expect(ra.statusCode).toBe(200);
    expect(rb.statusCode).toBe(200);
    rs.forEach((r) => expect([200, 409]).toContain(r.statusCode));
    const doneTotal = ra.json().done + rb.json().done + rs.filter((r) => r.statusCode === 200).length;
    // Every request got exactly one unit, and every unit went to exactly one request.
    const rows = [...(await statusOf(reqs)).values()];
    expect(rows.filter((r) => r.status === 'ASSIGNED')).toHaveLength(doneTotal);
    expect(new Set(rows.map((r) => r.assigned_asset_id).filter(Boolean)).size).toBe(doneTotal);
    expect(doneTotal).toBeGreaterThan(50);
    expect(await brokenRules(env)).toEqual([]);
  }, 60_000);

  it('a 100-row bulk return racing single returns and a bulk scrap of the same units: each loan closes once, nothing out is scrapped', async () => {
    const reqs = await approvedRequests(100);
    const laptops = await units(100);
    const out = await admins[0]!('POST', '/api/bulk/assign', { items: reqs.map((r, i) => ({ requestId: r, assetId: laptops[i]! })) });
    expect(out.json().done).toBe(100);
    const [bulkReturn, scrapRes, ...singles] = await Promise.all([
      admins[0]!('POST', '/api/bulk/return', { requestIds: reqs, toRepair: false }),
      root('POST', '/api/bulk/scrap', { assetIds: laptops, reason: 'Old stock' }),
      ...reqs.filter((_, i) => i % 3 === 0).map((r) => admins[1]!('POST', `/api/requests/${r}/return`, { toRepair: true, note: 'Sticky keys' })),
    ]);
    expect(bulkReturn.statusCode).toBe(200);
    expect(scrapRes.statusCode).toBe(200);
    singles.forEach((r) => expect([200, 409]).toContain(r.statusCode));
    const returnsOk = bulkReturn.json().done + singles.filter((r) => r.statusCode === 200).length;
    expect(returnsOk).toBe(100);
    // A unit scrapped by the bulk scrap was back on the shelf when it was scrapped: its loan was closed by a return, not by the scrap.
    const closedByScrap = await env.db.selectFrom('asset_requests').select('id').where('id', 'in', reqs).where('return_note', 'like', 'Device scrapped%').execute();
    expect(closedByScrap).toEqual([]);
    expect(await brokenRules(env)).toEqual([]);
  }, 60_000);

  it('a bulk approval racing the same bulk approval and single rejections: each request ends up approved or rejected, once', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 100; i++) ids.push((await submitRequest(env)).id);
    const [a, b, ...rej] = await Promise.all([
      root('POST', '/api/bulk/approve', { requestIds: ids }),
      root('POST', '/api/bulk/approve', { requestIds: [...ids].reverse() }),
      ...ids.filter((_, i) => i % 4 === 0).map((id) => root('POST', `/api/requests/${id}/reject`, { reason: 'Not this quarter' })),
    ]);
    expect(a.statusCode).toBe(200);
    expect(b.statusCode).toBe(200);
    // Each request was approved by exactly one of the two bulk calls (or rejected first).
    const approvedOnce = new Set([...a.json().results, ...b.json().results].filter((r: { ok: boolean }) => r.ok).map((r: { id: string }) => r.id));
    expect(a.json().done + b.json().done).toBe(approvedOnce.size);
    rej.forEach((r) => expect([200, 409]).toContain(r.statusCode));
    const rows = [...(await statusOf(ids)).values()];
    expect(rows.every((r) => r.status === 'APPROVED' || r.status === 'REJECTED')).toBe(true);
    // One approval email per approved request, never two.
    const mails = await env.db.selectFrom('email_outbox').select('dedupe_key').where('kind', '=', 'request.approved').where('dedupe_key', 'in', ids.map((id) => `request:${id}:approved`)).execute();
    expect(mails).toHaveLength(approvedOnce.size);
    expect(await brokenRules(env)).toEqual([]);
  }, 60_000);
});

describe('accessories under concurrency', () => {
  it('linking chargers while their laptop is handed out: each charger is either out with the laptop or on the shelf unlinked, never left behind linked', async () => {
    for (let round = 0; round < 20; round++) {
      const [laptop] = await units(1);
      const chargers = await units(3, 'Charger');
      const [req] = await approvedRequests(1);
      const results = await Promise.all([
        admins[0]!('POST', `/api/requests/${req}/assign`, { assetId: laptop }),
        ...chargers.map((c, i) => admins[(i + 1) % 3]!('POST', `/api/assets/${laptop}/accessories`, { accessoryId: c })),
      ]);
      expect(results[0]!.statusCode, `round ${round}`).toBe(200);
      const rows = await env.db.selectFrom('assets').select(['id', 'status', 'parent_asset_id']).where('id', 'in', chargers).execute();
      for (const c of rows) {
        if (c.parent_asset_id) expect(c.status, `round ${round}`).toBe('ASSIGNED');
        else expect(c.status, `round ${round}`).toBe('AVAILABLE');
      }
    }
    expect(await brokenRules(env)).toEqual([]);
  }, 60_000);

  it('returning a laptop while its charger is unlinked, scrapped and bulk-scrapped at once: the data stays whole', async () => {
    for (let round = 0; round < 20; round++) {
      const [laptop] = await units(1);
      const [charger] = await units(1, 'Charger');
      await admins[0]!('POST', `/api/assets/${laptop}/accessories`, { accessoryId: charger });
      const [req] = await approvedRequests(1);
      await admins[0]!('POST', `/api/requests/${req}/assign`, { assetId: laptop });
      const res = await Promise.all([
        admins[0]!('POST', `/api/requests/${req}/return`, {}),
        admins[1]!('DELETE', `/api/assets/${laptop}/accessories/${charger}`),
        root('POST', '/api/bulk/scrap', { assetIds: [charger!] }),
        root('POST', `/api/assets/${laptop}/scrap`, { reason: 'Cracked screen' }),
      ]);
      res.forEach((r) => expect(r.statusCode, `round ${round}: ${r.body}`).toBeLessThan(500));
    }
    expect(await brokenRules(env)).toEqual([]);
  }, 60_000);
});

describe('offboarding under concurrency', () => {
  it('closing an offboarding while returns, a lost mark and a new hand-over race it: it only ever closes with nothing out', async () => {
    for (let round = 0; round < 15; round++) {
      const first = await submitRequest(env);
      const emp = (await env.db.selectFrom('asset_requests').select('employee_id').where('id', '=', first.id).executeTakeFirstOrThrow()).employee_id;
      const reqs = [first.id, ...(await Promise.all([1, 2].map(async () => (await submitRequest(env, { employeeId: emp })).id)))];
      await root('POST', '/api/bulk/approve', { requestIds: reqs });
      const laptops = await units(3);
      await admins[0]!('POST', '/api/bulk/assign', { items: reqs.map((r, i) => ({ requestId: r, assetId: laptops[i]! })) });
      const extra = (await submitRequest(env, { employeeId: emp, category: 'Monitor', reason: 'Second screen please' })).id;
      await root('POST', `/api/requests/${extra}/approve`);
      const [monitor] = await units(1, 'Monitor');
      const started = await root('POST', '/api/offboardings', { employeeId: emp, name: 'Esha Employee' });
      expect(started.statusCode).toBe(201);
      const id = started.json().offboarding.id;
      const res = await Promise.all([
        admins[0]!('POST', '/api/bulk/return', { requestIds: reqs.slice(0, 2) }),
        root('POST', `/api/offboardings/${id}/items/${reqs[2]}/lost`, { note: 'Stolen from a car' }),
        root('POST', `/api/offboardings/${id}/complete`),
        root('POST', `/api/offboardings/${id}/complete`),
        admins[1]!('POST', `/api/requests/${extra}/assign`, { assetId: monitor }),
      ]);
      res.forEach((r) => expect(r.statusCode, `round ${round}: ${r.body}`).toBeLessThan(500));
      // The hand-over was refused: the request was closed when the offboarding started.
      expect(res[4]!.statusCode).toBe(409);
      const final = await root('POST', `/api/offboardings/${id}/complete`);
      expect([200, 409]).toContain(final.statusCode);
      const o = await env.db.selectFrom('offboardings').select('status').where('id', '=', id).executeTakeFirstOrThrow();
      expect(o.status, `round ${round}`).toBe('COMPLETED');
    }
    expect(await brokenRules(env)).toEqual([]);
  }, 120_000);

  it('two Roots starting an offboarding for the same person at once: one opens, the other is refused', async () => {
    for (let round = 0; round < 15; round++) {
      const person = await signInEmployee(env, root);
      const res = await Promise.all([1, 2, 3].map(() => root('POST', '/api/offboardings', { employeeId: person.employeeId })));
      expect(res.filter((r) => r.statusCode === 201), `round ${round}`).toHaveLength(1);
      res.filter((r) => r.statusCode !== 201).forEach((r) => expect(r.statusCode).toBe(409));
    }
    expect(await brokenRules(env)).toEqual([]);
  }, 60_000);
});
