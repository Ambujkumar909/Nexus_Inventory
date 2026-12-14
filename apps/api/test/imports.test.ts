import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addAsset, setup, signInAdmin, signInRoot, type Call, type TestEnv } from './helpers';

let env: TestEnv;
let root: Call;

beforeAll(async () => {
  env = await setup();
  root = await signInRoot(env);
});
afterAll(() => env.close());

const HEADER = 'Brand,Model,Category,Specification,Serial Number,Service ID,Date of Purchase';

describe('H7: CSV import', () => {
  it('accepts common date formats, rejects only bad rows, and reports what was saved', async () => {
    const existing = await addAsset(root);
    const csv = [
      HEADER,
      'Dell,Latitude,Laptop,"i5, 16GB",CSV-1,CTAG-1,31-03-2024',
      'Dell,Latitude,laptop,i5,CSV-2,CTAG-2,31/03/2024',
      'HP,EliteBook,Laptop,i7,CSV-3,CTAG-3,2024-03-31',
      'HP,EliteBook,Laptop,i7,CSV-4,CTAG-4,',
      'HP,EliteBook,Laptop,i7,CSV-5,CTAG-5,31-02-2024',
      'HP,EliteBook,Toaster,i7,CSV-6,CTAG-6,2024-01-01',
      ',EliteBook,Laptop,i7,CSV-7,CTAG-7,2024-01-01',
      `HP,EliteBook,Laptop,i7,${existing.serial_number.toLowerCase()},CTAG-8,2024-01-01`,
      'HP,EliteBook,Laptop,i7,csv-1,CTAG-9,2024-01-01',
      'HP,EliteBook,Laptop,i7,CSV-10,ctag-2,2024-01-01',
      'HP,EliteBook,Laptop,i7,CSV-11,CTAG-11,2099-01-01',
      'Short,row',
    ].join('\r\n');
    const res = await root('POST', '/api/assets/import', { csv });
    expect(res.statusCode).toBe(200);
    const report = res.json().report;
    expect(report.total).toBe(12);
    expect(report.successCount).toBe(4);
    expect(report.successful.map((s: { serial: string }) => s.serial)).toEqual(['CSV-1', 'CSV-2', 'CSV-3', 'CSV-4']);
    const reasons = Object.fromEntries(report.rejected.map((r: { row: number; reason: string }) => [r.row, r.reason]));
    expect(reasons[6]).toMatch(/not a real date/);
    expect(reasons[7]).toMatch(/Unknown category/);
    expect(reasons[8]).toMatch(/Missing Brand/);
    expect(reasons[9]).toMatch(/already in inventory/);
    expect(reasons[10]).toMatch(/twice in this file/);
    expect(reasons[11]).toMatch(/twice in this file/);
    expect(reasons[12]).toMatch(/future/);
    expect(reasons[13]).toMatch(/columns/);

    const saved = await env.db.selectFrom('assets').select(['serial_number', 'purchase_date', 'specs', 'category']).where('serial_number', 'like', 'CSV-%').orderBy('serial_number').execute();
    expect(saved).toEqual([
      { serial_number: 'CSV-1', purchase_date: '2024-03-31', specs: 'i5, 16GB', category: 'Laptop' },
      { serial_number: 'CSV-2', purchase_date: '2024-03-31', specs: 'i5', category: 'Laptop' },
      { serial_number: 'CSV-3', purchase_date: '2024-03-31', specs: 'i7', category: 'Laptop' },
      { serial_number: 'CSV-4', purchase_date: null, specs: 'i7', category: 'Laptop' },
    ]);
  });

  it('refuses a file with the wrong header', async () => {
    const res = await root('POST', '/api/assets/import', { csv: 'brand,model\nDell,X' });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/header row/);
  });

  it('a unit stays findable when its text has letters JavaScript and Postgres case differently', async () => {
    // U+10570 is an upper-case letter from Unicode 14. JavaScript lower-cases it;
    // Postgres on Alpine (musl) keeps it. Found by the CSV import fuzz test.
    const tag = '\u{10570}TAG-UNI';
    const brand = '\u{10570}rand';
    const csv = [HEADER, `${brand},Model,Laptop,i5,UNI-SERIAL-1,${tag},2024-01-01`].join('\n');
    const first = (await root('POST', '/api/assets/import', { csv })).json().report;
    expect(first.successCount).toBe(1);
    const found = (await root('GET', `/api/assets?q=${encodeURIComponent(tag)}`)).json();
    expect(found.items.map((a: { service_id: string }) => a.service_id)).toEqual([tag]);
    const byBrand = (await root('GET', `/api/assets?brand=${encodeURIComponent(brand)}`)).json();
    expect(byBrand.items.length).toBe(1);
    const again = (await root('POST', '/api/assets/import', { csv })).json().report;
    expect(again.successCount).toBe(0);
    expect(again.rejected[0].reason).toBe('Serial number already in inventory');
  });

  it('is Root only', async () => {
    const { call: admin } = await signInAdmin(env, root);
    expect((await admin('POST', '/api/assets/import', { csv: `${HEADER}\n` })).statusCode).toBe(403);
  });
});
