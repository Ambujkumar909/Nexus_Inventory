import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addAsset, signInAdmin, signInRoot, submitRequest, setup, type Call, type TestEnv } from './helpers';

/**
 * Lists are filtered and paged in Postgres. Each filter is checked against a
 * small fleet whose right answer is known, including the edge cases.
 */
let env: TestEnv;
let root: Call;
let admin: Call;
const ids: Record<string, string> = {};

const list = async (url: string) => {
  const res = await root('GET', url);
  if (res.statusCode !== 200) throw new Error(`${url}: ${res.statusCode} ${res.body}`);
  return res.json() as { items: Record<string, unknown>[]; total: number; page: number; pageSize: number };
};
const serials = async (url: string) => (await list(url)).items.map((a) => a.serial_number).sort();

beforeAll(async () => {
  env = await setup();
  root = await signInRoot(env);
  admin = (await signInAdmin(env, root)).call;
  const fleet: [string, string, Record<string, unknown>][] = [
    ['mac1', 'Laptop', { brand: 'Apple', model: 'MacBook Pro', serialNumber: 'MAC-001', serviceId: 'T-MAC-1', specs: 'M1 Pro, 16 GB, 512GB, 14 inch', purchaseDate: '2022-01-10' }],
    ['mac2', 'Laptop', { brand: 'apple', model: 'MacBook Air', serialNumber: 'MAC-002', serviceId: 'T-MAC-2', specs: 'M2, 8GB, 256GB, 13 inch', purchaseDate: '2023-06-30' }],
    ['dell', 'Laptop', { brand: 'Dell', model: 'Latitude', serialNumber: 'DEL-001', serviceId: 'T-DEL-1', specs: 'i7, 16GB, 1TB', purchaseDate: '2024-12-31' }],
    ['dell16', 'Laptop', { brand: 'Dell', model: 'XPS', serialNumber: 'DEL-002', serviceId: 'T-DEL-2', specs: 'i5, 160GB, 1TB', purchaseDate: '2021-01-01' }],
    ['pct', 'Mouse', { brand: 'Logi', model: '50%_off', serialNumber: 'LOG-001', serviceId: 'T-LOG-1', specs: '', purchaseDate: '2025-02-01' }],
    ['scrap', 'Monitor', { brand: 'LG', model: 'UltraFine', serialNumber: 'LG-001', serviceId: 'T-LG-1', specs: '27 inch', purchaseDate: '2020-05-05' }],
  ];
  for (const [key, category, extra] of fleet) ids[key] = (await addAsset(root, category, extra)).id;
  // A unit with no purchase date, as old imported data can have.
  await env.db.updateTable('assets').set({ purchase_date: null }).where('id', '=', ids.dell16).execute();
  await root('POST', `/api/assets/${ids.scrap}/scrap`, { reason: 'Dead panel' });
});
afterAll(() => env.close());

describe('asset registry filters', () => {
  it('search ignores case and treats % and _ as plain text', async () => {
    expect(await serials('/api/assets?q=macbook')).toEqual(['MAC-001', 'MAC-002']);
    expect(await serials('/api/assets?q=t-del-2')).toEqual(['DEL-002']);
    expect(await serials('/api/assets?q=50%25_')).toEqual(['LOG-001']);
    expect(await serials('/api/assets?q=%25')).toEqual(['LOG-001']);
    expect(await serials('/api/assets?q=_')).toEqual(['LOG-001']);
  });

  it('brand matches whole names, ignoring case', async () => {
    expect(await serials('/api/assets?brand=APPLE')).toEqual(['MAC-001', 'MAC-002']);
    expect(await serials('/api/assets?brand=App')).toEqual([]);
  });

  it('RAM and storage match a whole spec item; CPU and screen match part of one', async () => {
    expect(await serials('/api/assets?ram=16GB')).toEqual(['DEL-001', 'MAC-001']); // not 160GB
    expect(await serials('/api/assets?ram=16%20GB')).toEqual(['DEL-001', 'MAC-001']);
    expect(await serials('/api/assets?storage=1TB')).toEqual(['DEL-001', 'DEL-002']);
    expect(await serials('/api/assets?cpu=M1%20Pro')).toEqual(['MAC-001']);
    expect(await serials('/api/assets?cpu=M1')).toEqual(['MAC-001']);
    expect(await serials('/api/assets?screen=14')).toEqual(['MAC-001']);
    expect(await serials('/api/assets?ram=16GB&storage=512GB&category=Laptop')).toEqual(['MAC-001']);
  });

  it('status, in-service and "ALL" filters', async () => {
    expect(await serials('/api/assets?status=SCRAP')).toEqual(['LG-001']);
    expect((await serials('/api/assets?status=IN_SERVICE')).includes('LG-001')).toBe(false);
    expect((await list('/api/assets?status=ALL&category=ALL')).total).toBe(6);
  });

  it('purchase dates are inclusive and units with no date drop out of a date filter', async () => {
    expect(await serials('/api/assets?purchasedFrom=2023-06-30&purchasedTo=2024-12-31')).toEqual(['DEL-001', 'MAC-002']);
    expect((await serials('/api/assets?purchasedFrom=2000-01-01')).includes('DEL-002')).toBe(false);
  });

  it('scrapped dates use the browser time zone', async () => {
    await env.db.updateTable('assets').set({ scrapped_at: '2026-03-31T20:00:00Z' }).where('id', '=', ids.scrap).execute();
    // 20:00 UTC on 31 March is 1 April in India.
    expect(await serials('/api/assets?scrappedFrom=2026-04-01&scrappedTo=2026-04-01&tz=Asia/Kolkata')).toEqual(['LG-001']);
    expect(await serials('/api/assets?scrappedFrom=2026-04-01&scrappedTo=2026-04-01&tz=UTC')).toEqual([]);
    expect(await serials('/api/assets?scrappedFrom=2026-03-31&scrappedTo=2026-03-31&tz=UTC')).toEqual(['LG-001']);
  });

  it('sorts are stable and page boundaries are exact', async () => {
    const all = (await list('/api/assets?sort=purchase_asc&pageSize=200')).items.map((a) => a.serial_number);
    expect(all).toEqual(['LG-001', 'MAC-001', 'MAC-002', 'DEL-001', 'LOG-001', 'DEL-002']);
    const p1 = await list('/api/assets?sort=purchase_asc&pageSize=4&page=1');
    const p2 = await list('/api/assets?sort=purchase_asc&pageSize=4&page=2');
    expect([...p1.items, ...p2.items].map((a) => a.serial_number)).toEqual(all);
    expect(p2.items).toHaveLength(2);
    expect((await list('/api/assets?pageSize=4&page=9')).items).toEqual([]);
  });

  it('refuses bad filters with a 400 instead of guessing', async () => {
    for (const url of [
      '/api/assets?pageSize=201',
      '/api/assets?page=0',
      '/api/assets?purchasedFrom=2024-02-30',
      '/api/assets?purchasedFrom=2025-01-02&purchasedTo=2025-01-01',
      '/api/assets?status=LOST',
      '/api/assets?category=Toaster',
      '/api/assets?tz=Mars/Base',
      '/api/assets?sort=random',
    ]) {
      expect((await root('GET', url)).statusCode, url).toBe(400);
    }
  });

  it('facets count units per category and brand', async () => {
    const facets = (await root('GET', '/api/assets/facets')).json().facets;
    expect(facets).toContainEqual({ category: 'Laptop', brand: 'Dell', count: 2 });
    expect(facets).toContainEqual({ category: 'Monitor', brand: 'LG', count: 1 });
  });
});

describe('request lists', () => {
  const req: Record<string, string> = {};

  beforeAll(async () => {
    req.pending = (await submitRequest(env, { name: 'Pending Person', employeeId: 'P-1' })).id;
    req.rejected = (await submitRequest(env, { name: 'Rejected Person', employeeId: 'P-2' })).id;
    await root('POST', `/api/requests/${req.rejected}/reject`, { reason: 'No budget' });
    req.loan = (await submitRequest(env, { name: 'Loan Person', employeeId: 'P-3', type: 'TEMPORARY', returnDate: tomorrow() })).id;
    await root('POST', `/api/requests/${req.loan}/approve`);
    await admin('POST', `/api/requests/${req.loan}/assign`, { assetId: ids.mac1 });
    req.returned = (await submitRequest(env, { name: 'Returned Person', employeeId: 'P-4' })).id;
    await root('POST', `/api/requests/${req.returned}/approve`);
    await admin('POST', `/api/requests/${req.returned}/assign`, { assetId: ids.dell });
    await admin('POST', `/api/requests/${req.returned}/return`, {});
  });

  const idsOf = async (url: string) => (await list(url)).items.map((r) => r.id as string).sort();

  it('the queue hides returned and, unless asked, rejected requests', async () => {
    const queue = await idsOf('/api/reports/requests?view=queue');
    expect(queue).toContain(req.pending);
    expect(queue).toContain(req.loan);
    expect(queue).not.toContain(req.rejected);
    expect(queue).not.toContain(req.returned);
    expect(await idsOf('/api/reports/requests?view=queue&status=REJECTED')).toEqual([req.rejected]);
    expect(await idsOf('/api/reports/requests?view=queue&includeRejected=true')).toContain(req.rejected);
  });

  it('loans and history', async () => {
    expect(await idsOf('/api/reports/requests?view=loans')).toEqual([req.loan]);
    expect(await idsOf('/api/reports/requests?view=history')).toEqual([req.loan, req.returned].sort());
    const loan = (await list('/api/reports/requests?view=loans')).items[0];
    expect(loan.asset).toMatchObject({ id: ids.mac1, serial_number: 'MAC-001', brand: 'Apple' });
  });

  it('search finds a request by employee, request ID or the unit given', async () => {
    expect(await idsOf('/api/reports/requests?view=all&q=pending%20person')).toEqual([req.pending]);
    expect(await idsOf(`/api/reports/requests?view=all&q=${req.returned.toLowerCase()}`)).toEqual([req.returned]);
    expect(await idsOf('/api/reports/requests?view=history&q=MAC-001')).toEqual([req.loan]);
    expect(await idsOf('/api/reports/requests?view=history&brand=dell')).toEqual([req.returned]);
  });

  it('history date range matches the hand-over or the return day', async () => {
    const today = new Date().toISOString().slice(0, 10);
    expect((await idsOf(`/api/reports/requests?view=history&from=${today}&to=${today}&tz=UTC`)).length).toBe(2);
    expect(await idsOf('/api/reports/requests?view=history&from=2000-01-01&to=2000-01-02')).toEqual([]);
  });

  it('dashboard counts match the fleet', async () => {
    const d = (await root('GET', '/api/reports/dashboard?tz=Asia/Kolkata')).json();
    expect(d.cards).toMatchObject({ totalAssets: 5, assignedAssets: 1, scrappedAssets: 1, maintenanceAssets: 0, availableAssets: 4 });
    expect(d.cards.pendingRequests).toBe(1);
    expect(d.dueLoans.map((r: { id: string }) => r.id)).toEqual([req.loan]);
    const laptops = d.byCategoryStatus.filter((r: { category: string }) => r.category === 'Laptop');
    expect(laptops.reduce((n: number, r: { count: number }) => n + r.count, 0)).toBe(4);
    expect(d.purchases).toContainEqual({ month: '2022-01', category: 'Laptop', brand: 'Apple', count: 1 });
  });

  it('a unit profile lists its loans', async () => {
    const p = (await root('GET', `/api/reports/assets/${ids.dell}`)).json();
    expect(p.asset.serial_number).toBe('DEL-001');
    expect(p.loans.map((l: { id: string }) => l.id)).toEqual([req.returned]);
  });

  it('exports the same rows the list shows', async () => {
    const listed = await idsOf('/api/reports/requests?view=history&pageSize=200');
    const exported = (await root('GET', '/api/reports/requests/export?view=history')).json();
    expect(exported.items.map((r: { id: string }) => r.id).sort()).toEqual(listed);
  });
});

describe('revision lists', () => {
  it('pending and history views', async () => {
    const asset = (await root('GET', `/api/assets/${ids.mac2}`)).json().asset;
    const body = {
      brand: asset.brand,
      model: 'MacBook Air M2',
      category: asset.category,
      serial_number: asset.serial_number,
      service_id: asset.service_id,
      specs: asset.specs,
      purchase_date: asset.purchase_date,
    };
    const rev = (await admin('POST', `/api/assets/${ids.mac2}/revisions`, body)).json().revision;
    const pending = await list('/api/reports/revisions?view=pending');
    expect(pending.items.map((r) => r.id)).toEqual([rev.id]);
    expect(pending.items[0].asset).toMatchObject({ serial_number: 'MAC-002' });
    await root('POST', `/api/revisions/${rev.id}/approve`);
    expect((await list('/api/reports/revisions?view=pending')).total).toBe(0);
    expect((await list('/api/reports/revisions?view=history&q=mac-002')).items[0]).toMatchObject({ id: rev.id, status: 'APPROVED' });
  });
});

function tomorrow() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return d.toISOString().slice(0, 10);
}
