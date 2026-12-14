import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addAsset, setup, signInAdmin, signInRoot, submitRequest, type Call, type TestEnv } from './helpers';

/**
 * Two people acting on the same loan at once. Each pair must end with one
 * clean answer each (200 or 409), never a server error, and the unit and the
 * loan must agree afterwards.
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

async function openLoan() {
  const unit = await addAsset(root);
  const r = await submitRequest(env);
  expect((await root('POST', `/api/requests/${r.id}/approve`)).statusCode).toBe(200);
  expect((await admin('POST', `/api/requests/${r.id}/assign`, { assetId: unit.id })).statusCode).toBe(200);
  return { unit, requestId: r.id };
}

describe('custody under contention', () => {
  it('a return and a scrap of the same unit at the same moment both finish cleanly', async () => {
    for (let round = 0; round < 25; round++) {
      const { unit, requestId } = await openLoan();
      const [ret, scrap] = await Promise.all([
        admin('POST', `/api/requests/${requestId}/return`, {}),
        root('POST', `/api/assets/${unit.id}/scrap`, { reason: 'Broken screen' }),
      ]);
      expect([200, 409]).toContain(ret.statusCode);
      expect(scrap.statusCode).toBe(200);
      const asset = (await root('GET', `/api/assets/${unit.id}`)).json().asset;
      const req = (await root('GET', `/api/reports/requests/${requestId}`)).json().request;
      expect(asset.status).toBe('SCRAP');
      expect(req.status).toBe('RETURNED');
    }
  });

  it('a replacement and a return of the old unit at the same moment both finish cleanly', async () => {
    for (let round = 0; round < 25; round++) {
      const { unit: old, requestId: oldLoan } = await openLoan();
      const fresh = await addAsset(root);
      const r = await submitRequest(env, { type: 'REPLACEMENT', replacementServiceId: old.service_id });
      expect((await root('POST', `/api/requests/${r.id}/approve`)).statusCode).toBe(200);
      const [assign, ret] = await Promise.all([
        admin('POST', `/api/requests/${r.id}/assign`, { assetId: fresh.id }),
        admin('POST', `/api/requests/${oldLoan}/return`, {}),
      ]);
      expect(assign.statusCode).toBe(200);
      expect([200, 409]).toContain(ret.statusCode);
      const oldReq = (await root('GET', `/api/reports/requests/${oldLoan}`)).json().request;
      expect(oldReq.status).toBe('RETURNED');
    }
  });
});
