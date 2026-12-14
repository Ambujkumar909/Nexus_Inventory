import fc from 'fast-check';
import { ASSET_CATEGORIES, IMPORT_HEADERS } from '@nexus/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { client, setup, signInAdmin, signInRoot, type Call, type TestEnv } from './helpers';

/**
 * Generated input thrown at the real API and database. The rule for every
 * case: the API answers with a clear 2xx or 4xx, never a 500.
 */
let env: TestEnv;
let root: Call;
let admin: Call;

beforeAll(async () => {
  env = await setup();
  root = await signInRoot(env);
  admin = (await signInAdmin(env, root)).call;
});
afterAll(() => env.close());

const hostileString = fc.oneof(
  fc.string({ maxLength: 40 }),
  fc.string({ unit: 'binary', maxLength: 40 }),
  fc.constantFrom("' OR 1=1 --", '"', '\\', '%', '_', '\u0000', '﻿', '\r\n', '=cmd', '😀', 'a'.repeat(3000), '', ' ', 'null', 'undefined', '[object Object]'),
);
const json = fc.oneof(
  fc.anything({ maxDepth: 2, withNullPrototype: false }),
  fc.dictionary(fc.constantFrom('employeeId', 'name', 'email', 'type', 'category', 'reason', 'returnDate', 'replacementServiceId', 'role', 'approved', 'assetId', 'note', 'reason', 'toRepair', 'csv', 'brand', 'model', 'serialNumber', 'serviceId', 'purchaseDate', 'specs', 'password', 'currentPassword', 'newPassword', 'requestId'), fc.oneof(hostileString, fc.integer(), fc.boolean(), fc.constant(null))),
);
const ids = fc.oneof(fc.uuid(), fc.constantFrom('REQ-000001', 'REQ-1', 'x', '%27', '..', '00000000-0000-0000-0000-000000000000'), fc.string({ minLength: 1, maxLength: 20 }).map(encodeURIComponent));
const queryString = fc
  .dictionary(fc.constantFrom('q', 'page', 'pageSize', 'sort', 'status', 'category', 'brand', 'ram', 'storage', 'cpu', 'screen', 'view', 'from', 'to', 'tz', 'type', 'includeRejected', 'purchasedFrom', 'purchasedTo'), hostileString, { maxKeys: 4 })
  .map((d) => new URLSearchParams(d as Record<string, string>).toString());

describe('fuzzing every endpoint', () => {
  it('any body, any id, any query: never a 500', async () => {
    const routes = env.app.routeAccess().filter((r) => r.url !== '/api/events' && r.url !== '/api/auth/sign-out' && !r.url.endsWith('/role') && !r.url.endsWith('/approval') && r.method !== 'DELETE');
    const failures: string[] = [];
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...routes), ids, json, queryString, fc.boolean(), async (route, id, body, qs, asRoot) => {
        const url = route.url.replace(/:id/g, id) + (route.method === 'GET' ? `?${qs}` : '');
        const res = await (asRoot ? root : admin)(route.method as 'GET', url, route.method === 'GET' ? undefined : body);
        if (res.statusCode >= 500) failures.push(`${route.method} ${url} ${JSON.stringify(body)?.slice(0, 200)} -> ${res.statusCode} ${res.body.slice(0, 200)}`);
        return res.statusCode < 500;
      }),
      { numRuns: 3000 },
    );
    expect(failures).toEqual([]);
  });

  it('the public form under random input: 201 or a 4xx, and anything saved is pending', async () => {
    await fc.assert(
      fc.asyncProperty(json, async (body) => {
        const res = await client(env.app)('POST', '/api/public/requests', body);
        expect([201, 400, 415, 429], res.body).toContain(res.statusCode);
        if (res.statusCode === 201) expect(res.json().status).toBe('PENDING');
      }),
      { numRuns: 1000 },
    );
  });
});

describe('fuzzing the CSV import', () => {
  const goodCategory = fc.constantFrom(...ASSET_CATEGORIES, ...ASSET_CATEGORIES.map((c) => c.toUpperCase()));
  const cell = fc.oneof({ weight: 5, arbitrary: fc.stringMatching(/^[A-Za-z0-9 .\-/]{1,20}$/) }, { weight: 1, arbitrary: hostileString });
  const date = fc.oneof(
    fc.date({ min: new Date('2000-01-01'), max: new Date('2030-12-31'), noInvalidDate: true }).map((d) => d.toISOString().slice(0, 10)),
    fc.constantFrom('31-12-2023', '30/02/2024', '2024.01.05', '', 'soon', '99-99-9999'),
  );
  const row = fc.tuple(cell, cell, fc.oneof(goodCategory, cell), cell, cell, cell, date).map((r) => r as string[]);
  const shortRow = fc.array(cell, { maxLength: 6 });
  const quote = (s: string) => `"${s.replace(/"/g, '""')}"`;
  let counter = 0;

  it('every data row is either saved or rejected with a reason, and saved rows really exist', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.oneof({ weight: 6, arbitrary: row }, { weight: 1, arbitrary: shortRow }), { minLength: 1, maxLength: 40 }), fc.boolean(), async (rows, crlf) => {
        counter += 1;
        // Make serials mostly unique per run, with some deliberate repeats.
        const data = rows.map((r, i) => (r.length === 7 && i % 5 !== 4 ? [r[0]!, r[1]!, r[2]!, r[3]!, `${r[4]}-${counter}-${i}`, `${r[5]}-${counter}-${i}`, r[6]!] : r));
        const csv = [IMPORT_HEADERS.join(','), ...data.map((r) => r.map(quote).join(','))].join(crlf ? '\r\n' : '\n');
        const res = await root('POST', '/api/assets/import', { csv });
        expect([200, 400], res.body.slice(0, 300)).toContain(res.statusCode);
        if (res.statusCode !== 200) return;
        const report = res.json().report as { total: number; successCount: number; rejected: { reason: string }[]; successful: { tag: string }[] };
        expect(report.successCount + report.rejected.length).toBe(report.total);
        for (const r of report.rejected) expect(r.reason.length).toBeGreaterThan(0);
        for (const s of report.successful.slice(0, 3)) {
          const found = await root('GET', `/api/assets?q=${encodeURIComponent(s.tag)}`);
          expect(found.json().items.length).toBeGreaterThan(0);
        }
        // Importing the same file again adds nothing.
        const again = (await root('POST', '/api/assets/import', { csv })).json().report;
        expect(again.successCount).toBe(0);
      }),
      { numRuns: 150 },
    );
  });

  it('arbitrary bytes as a file: a 200 report or a 400, never a 500', async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ unit: 'binary', maxLength: 2000 }), async (csv) => {
        const res = await root('POST', '/api/assets/import', { csv: `${IMPORT_HEADERS.join(',')}\n${csv}` });
        expect([200, 400], res.body.slice(0, 300)).toContain(res.statusCode);
      }),
      { numRuns: 300 },
    );
  });
});
