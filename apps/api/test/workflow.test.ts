import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addAsset, client, setup, signInAdmin, signInRoot, submitRequest, type Call, type TestEnv } from './helpers';

let env: TestEnv;
let root: Call;
let admin: Call;

beforeAll(async () => {
  env = await setup();
  root = await signInRoot(env);
  admin = (await signInAdmin(env, root)).call;
});
afterAll(() => env.close());

const requestById = async (id: string) => (await root('GET', `/api/reports/requests/${id}`)).json().request as Record<string, unknown>;
const assetById = async (id: string) => (await root('GET', `/api/assets/${id}`)).json().asset as Record<string, unknown>;

async function approvedRequest(body: Record<string, unknown> = {}) {
  const r = await submitRequest(env, body);
  expect((await root('POST', `/api/requests/${r.id}/approve`)).statusCode).toBe(200);
  return r;
}

describe('H2 and H8: the public request form', () => {
  it('numbers requests in order and always starts them as Pending', async () => {
    const a = await submitRequest(env, { status: 'ASSIGNED' });
    const b = await submitRequest(env);
    expect(a.id).toMatch(/^REQ-\d{6}$/);
    expect(Number(b.id.slice(4))).toBe(Number(a.id.slice(4)) + 1);
    expect((await requestById(a.id)).status).toBe('PENDING');
  });

  it('limits open requests per employee', async () => {
    for (let i = 0; i < 3; i++) await submitRequest(env, { employeeId: 'SPAM1', email: `s${i}@corp.test` });
    const res = await client(env.app)('POST', '/api/public/requests', {
      employeeId: 'spam1',
      name: 'S',
      email: 's9@corp.test',
      type: 'PERMANENT',
      category: 'Laptop',
      reason: 'Another one please',
    });
    expect(res.statusCode).toBe(429);
  });

  it('holds the per-employee limit when submissions arrive at the same moment', async () => {
    const call = client(env.app);
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        call('POST', '/api/public/requests', {
          employeeId: 'RACE1',
          name: 'R',
          email: `race${i}@corp.test`,
          type: 'PERMANENT',
          category: 'Laptop',
          reason: 'Parallel submission',
        }),
      ),
    );
    const codes = results.map((r) => r.statusCode).sort();
    expect(codes.filter((c) => c === 201)).toHaveLength(3);
    expect(codes.filter((c) => c === 429)).toHaveLength(9);
  });

  it('holds the per-email daily limit when submissions arrive at the same moment', async () => {
    const call = client(env.app);
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        call('POST', '/api/public/requests', {
          employeeId: `RACEMAIL${i}`,
          name: 'R',
          email: 'same.person@corp.test',
          type: 'PERMANENT',
          category: 'Laptop',
          reason: 'Parallel submission',
        }),
      ),
    );
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(5);
  });

  it('refuses a temporary request without a return date, or with one in the past', async () => {
    const base = { employeeId: 'T1', name: 'T', email: 't@corp.test', type: 'TEMPORARY', category: 'Laptop', reason: 'Trip next week' };
    expect((await client(env.app)('POST', '/api/public/requests', base)).statusCode).toBe(400);
    expect((await client(env.app)('POST', '/api/public/requests', { ...base, returnDate: '2020-01-01' })).statusCode).toBe(400);
  });

  it('tracking needs the request ID and the employee ID, and shows only the basics', async () => {
    const r = await submitRequest(env, { employeeId: 'TRACK1', name: 'Tara Tracker' });
    const ok = await client(env.app)('POST', '/api/public/track', { requestId: r.id.toLowerCase(), employeeId: 'track1' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().request).toEqual({
      id: r.id,
      status: 'PENDING',
      type: 'PERMANENT',
      category: 'Laptop',
      requested_at: expect.any(String),
      return_date: null,
      first_name: 'Tara',
    });
    const wrongEmployee = await client(env.app)('POST', '/api/public/track', { requestId: r.id, employeeId: 'SOMEONE' });
    const wrongId = await client(env.app)('POST', '/api/public/track', { requestId: 'REQ-999999', employeeId: 'TRACK1' });
    expect(wrongEmployee.statusCode).toBe(404);
    expect(wrongId.json()).toEqual(wrongEmployee.json());
  });
});

describe('H1 and M1: assigning and returning', () => {
  it('an Admin can approve, reject, assign and take the return', async () => {
    const r = await submitRequest(env);
    expect((await admin('POST', `/api/requests/${r.id}/approve`)).statusCode).toBe(200);
    expect(await requestById(r.id)).toMatchObject({ status: 'APPROVED', approved_by_name: 'Adam Admin' });
    const other = await submitRequest(env);
    expect((await admin('POST', `/api/requests/${other.id}/reject`, { reason: 'Not needed' })).statusCode).toBe(200);
    expect(await requestById(other.id)).toMatchObject({ status: 'REJECTED', rejected_by_name: 'Adam Admin' });
    const unit = await addAsset(root);
    expect((await admin('POST', `/api/requests/${r.id}/assign`, { assetId: unit.id })).statusCode).toBe(200);
    expect(await requestById(r.id)).toMatchObject({ status: 'ASSIGNED', assigned_asset_id: unit.id, assigned_by_name: 'Adam Admin' });
    expect(await assetById(unit.id)).toMatchObject({ status: 'ASSIGNED', last_assigned_to: expect.any(String) });

    expect((await admin('POST', `/api/requests/${r.id}/return`, {})).statusCode).toBe(200);
    expect(await requestById(r.id)).toMatchObject({ status: 'RETURNED', return_approved_by_name: 'Adam Admin' });
    expect(await assetById(unit.id)).toMatchObject({ status: 'AVAILABLE', last_assigned_to: null });
  });

  it('two admins assigning the same unit at the same moment: exactly one wins', async () => {
    const unit = await addAsset(root);
    const r1 = await approvedRequest();
    const r2 = await approvedRequest();
    const results = await Promise.all([
      admin('POST', `/api/requests/${r1.id}/assign`, { assetId: unit.id }),
      root('POST', `/api/requests/${r2.id}/assign`, { assetId: unit.id }),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const statuses = [(await requestById(r1.id)).status, (await requestById(r2.id)).status].sort();
    expect(statuses).toEqual(['APPROVED', 'ASSIGNED']);
  });

  it('refuses a pending request, and a unit of the wrong type (M2)', async () => {
    const pending = await submitRequest(env);
    const laptop = await addAsset(root);
    expect((await admin('POST', `/api/requests/${pending.id}/assign`, { assetId: laptop.id })).statusCode).toBe(409);
    const r = await approvedRequest({ category: 'Monitor' });
    const res = await admin('POST', `/api/requests/${r.id}/assign`, { assetId: laptop.id });
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/Monitor/);
  });

  it('a return can send the unit for repair', async () => {
    const unit = await addAsset(root);
    const r = await approvedRequest();
    await admin('POST', `/api/requests/${r.id}/assign`, { assetId: unit.id });
    await admin('POST', `/api/requests/${r.id}/return`, { toRepair: true, note: 'Cracked screen' });
    expect(await assetById(unit.id)).toMatchObject({ status: 'MAINTENANCE', maintenance_note: 'Cracked screen' });
  });
});

describe('M3: replacements and scraps close the loose ends', () => {
  it('a replacement takes back the old unit and closes its loan', async () => {
    const oldUnit = await addAsset(root);
    const first = await approvedRequest({ employeeId: 'REPL1' });
    await admin('POST', `/api/requests/${first.id}/assign`, { assetId: oldUnit.id });

    const newUnit = await addAsset(root);
    const repl = await approvedRequest({ employeeId: 'REPL1', type: 'REPLACEMENT', replacementServiceId: oldUnit.service_id.toLowerCase() });
    const res = await admin('POST', `/api/requests/${repl.id}/assign`, { assetId: newUnit.id });
    expect(res.statusCode).toBe(200);
    expect(res.json().notes[0]).toMatch(/taken back/);
    expect(await requestById(first.id)).toMatchObject({ status: 'RETURNED', return_note: `Replaced by ${repl.id}` });
    expect(await assetById(oldUnit.id)).toMatchObject({ status: 'MAINTENANCE', last_assigned_to: null });
    expect(await assetById(newUnit.id)).toMatchObject({ status: 'ASSIGNED' });
  });

  it('scrapping a unit on loan closes the loan; only Root can scrap', async () => {
    const unit = await addAsset(root);
    const r = await approvedRequest();
    await admin('POST', `/api/requests/${r.id}/assign`, { assetId: unit.id });
    expect((await admin('POST', `/api/assets/${unit.id}/scrap`, {})).statusCode).toBe(403);
    expect((await root('POST', `/api/assets/${unit.id}/scrap`, { reason: 'Water damage' })).statusCode).toBe(200);
    expect(await assetById(unit.id)).toMatchObject({ status: 'SCRAP', scrapped_by_name: 'Rita Root', last_assigned_to: null });
    expect(await requestById(r.id)).toMatchObject({ status: 'RETURNED' });
    expect((await root('POST', `/api/assets/${unit.id}/scrap`, {})).statusCode).toBe(409);
  });
});

describe('M10: repair', () => {
  it('sends a unit for repair and brings it back', async () => {
    const unit = await addAsset(root);
    expect((await admin('POST', `/api/assets/${unit.id}/maintenance`, { note: 'Fan noise' })).statusCode).toBe(200);
    expect(await assetById(unit.id)).toMatchObject({ status: 'MAINTENANCE', maintenance_by_name: 'Adam Admin' });
    const r = await approvedRequest();
    expect((await admin('POST', `/api/requests/${r.id}/assign`, { assetId: unit.id })).statusCode).toBe(409);
    expect((await admin('POST', `/api/assets/${unit.id}/maintenance/complete`)).statusCode).toBe(200);
    expect(await assetById(unit.id)).toMatchObject({ status: 'AVAILABLE', maintenance_note: null });
  });
});

describe('H3: duplicates are refused with a reason', () => {
  it('serials and service IDs are unique regardless of case', async () => {
    const unit = await addAsset(root);
    const res = await root('POST', '/api/assets', {
      brand: 'HP',
      model: 'X',
      category: 'Laptop',
      serialNumber: unit.serial_number.toLowerCase(),
      serviceId: 'NEW-TAG-1',
      specs: '',
      purchaseDate: '2024-01-01',
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/serial number/);
  });

  it('refuses a purchase date in the future', async () => {
    const res = await root('POST', '/api/assets', {
      brand: 'HP',
      model: 'X',
      category: 'Laptop',
      serialNumber: 'FUT-1',
      serviceId: 'FUT-1',
      purchaseDate: '2999-01-01',
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('M4: edits', () => {
  const edit = (unit: { serial_number: string; service_id: string }, changes: Record<string, unknown>) => ({
    brand: 'Dell',
    model: 'Latitude 5440',
    category: 'Laptop',
    serial_number: unit.serial_number,
    service_id: unit.service_id,
    specs: 'i5 / 16GB',
    purchase_date: '2024-03-31',
    ...changes,
  });

  it('an older edit cannot overwrite a newer approved one', async () => {
    const unit = await addAsset(root);
    const a = (await admin('POST', `/api/assets/${unit.id}/revisions`, edit(unit, { specs: 'i7 / 32GB' }))).json().revision;
    const b = (await admin('POST', `/api/assets/${unit.id}/revisions`, edit(unit, { specs: 'i5 / 8GB', purchase_date: '2023-01-15' }))).json().revision;
    expect(a.old_values).toEqual({ specs: 'i5 / 16GB' });
    expect(b.new_values).toEqual({ specs: 'i5 / 8GB', purchase_date: '2023-01-15' });

    expect((await root('POST', `/api/revisions/${b.id}/approve`)).statusCode).toBe(200);
    expect(await assetById(unit.id)).toMatchObject({ specs: 'i5 / 8GB', purchase_date: '2023-01-15' });

    const stale = await root('POST', `/api/revisions/${a.id}/approve`);
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toBe('STALE_REVISION');
    expect(await assetById(unit.id)).toMatchObject({ specs: 'i5 / 8GB' });
    const revs = (await root('GET', '/api/reports/revisions?view=history')).json().items;
    expect(revs.find((r: { id: string }) => r.id === a.id).status).toBe('STALE');
  });

  it('an edit cannot create a duplicate serial, and nothing-changed is refused', async () => {
    const one = await addAsset(root);
    const two = await addAsset(root);
    expect((await admin('POST', `/api/assets/${two.id}/revisions`, edit(two, {}))).statusCode).toBe(400);
    const rev = (await admin('POST', `/api/assets/${two.id}/revisions`, edit(two, { serial_number: one.serial_number.toUpperCase() }))).json().revision;
    const res = await root('POST', `/api/revisions/${rev.id}/approve`);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('DUPLICATE');
  });

  it('only Root reviews, and a rejection needs a reason', async () => {
    const unit = await addAsset(root);
    const rev = (await admin('POST', `/api/assets/${unit.id}/revisions`, edit(unit, { model: 'Latitude 7440' }))).json().revision;
    expect((await admin('POST', `/api/revisions/${rev.id}/approve`)).statusCode).toBe(403);
    expect((await root('POST', `/api/revisions/${rev.id}/reject`, {})).statusCode).toBe(400);
    expect((await root('POST', `/api/revisions/${rev.id}/reject`, { reason: 'Wrong model' })).statusCode).toBe(200);
  });
});

describe('H4: lists are complete', () => {
  it('pages through more than 1,000 units with no gaps or repeats', async () => {
    const rows = Array.from({ length: 1_100 }, (_, i) => ({
      brand: 'Bulk',
      model: 'M',
      category: 'Mouse' as const,
      serial_number: `BULK-${i}`,
      service_id: `BULKTAG-${i}`,
    }));
    await env.db.insertInto('assets').values(rows).execute();
    const first = (await admin('GET', '/api/assets?pageSize=200')).json();
    expect(first.total).toBeGreaterThan(1_100);
    const seen = new Set<string>();
    for (let page = 1; page <= Math.ceil(first.total / 200); page++) {
      const res = (await admin('GET', `/api/assets?pageSize=200&page=${page}`)).json();
      for (const a of res.items as { id: string }[]) seen.add(a.id);
    }
    expect(seen.size).toBe(first.total);
    const exported = (await admin('GET', '/api/assets/export')).json();
    expect(exported.items).toHaveLength(first.total);
    expect(exported.truncated).toBe(false);
  });
});
