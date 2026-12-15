/**
 * Bulk actions run a few items at a time instead of one after another, and
 * still answer item by item, in the order sent.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../src/platform/errors';
import { eachItem } from '../src/modules/bulk/routes';
import { addAsset, brokenRules, setup, signInRoot, submitRequest, type Call, type TestEnv } from './helpers';

const SLOW_MS = 30;

/** Makes every change to a request take 30 ms more in the database, like a busy server. */
async function slowDown(env: TestEnv) {
  await env.owner.query(`
    CREATE FUNCTION test_slow() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(${SLOW_MS / 1000}); RETURN NEW; END $$;
    CREATE TRIGGER test_slow BEFORE UPDATE ON asset_requests FOR EACH ROW EXECUTE FUNCTION test_slow();`);
}

describe('a bulk action of 100 items on a slow database', () => {
  let env: TestEnv;
  let root: Call;
  beforeAll(async () => {
    env = await setup();
    root = await signInRoot(env);
    await slowDown(env);
  });
  afterAll(() => env.close());

  it('approves 100 requests in well under the time one at a time would take, answering in the order sent', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 100; i++) ids.push((await submitRequest(env)).id);
    // Two already approved, so the answer mixes results.
    await root('POST', `/api/requests/${ids[10]}/approve`);
    await root('POST', `/api/requests/${ids[73]}/approve`);
    const t0 = Date.now();
    const res = await root('POST', '/api/bulk/approve', { requestIds: ids });
    const took = Date.now() - t0;
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.results.map((r: { id: string }) => r.id)).toEqual(ids);
    expect(body.done).toBe(98);
    expect(body.failed).toBe(2);
    expect(body.results[10].ok).toBe(false);
    expect(body.results[73].ok).toBe(false);
    // One at a time: at least 100 × 30 ms = 3 s.
    expect(took).toBeLessThan(2_000);
    expect(await brokenRules(env)).toEqual([]);
  });

  it('hands over 60 units at once without giving any unit twice', async () => {
    const items: { requestId: string; assetId: string }[] = [];
    for (let i = 0; i < 60; i++) {
      const r = await submitRequest(env);
      await root('POST', `/api/requests/${r.id}/approve`);
      items.push({ requestId: r.id, assetId: (await addAsset(root)).id });
    }
    const res = await root('POST', '/api/bulk/assign', { items });
    expect(res.json().done).toBe(60);
    const out = await env.db.selectFrom('asset_requests').select(['id', 'assigned_asset_id']).where('id', 'in', items.map((i) => i.requestId)).execute();
    expect(new Set(out.map((o) => o.assigned_asset_id)).size).toBe(60);
    expect(await brokenRules(env)).toEqual([]);
  });
});

describe('with a small connection pool', () => {
  it('never uses more than half of it, so one bulk action can’t hold up everyone else', async () => {
    const env = await setup({ DB_POOL_MAX: '2' });
    try {
      const root = await signInRoot(env);
      await slowDown(env);
      const ids: string[] = [];
      for (let i = 0; i < 20; i++) ids.push((await submitRequest(env)).id);
      const t0 = Date.now();
      const res = await root('POST', '/api/bulk/approve', { requestIds: ids });
      expect(res.json().done).toBe(20);
      // One at a time with a pool of 2.
      expect(Date.now() - t0).toBeGreaterThanOrEqual(20 * SLOW_MS);
    } finally {
      await env.close();
    }
  });
});

describe('eachItem', () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('keeps the order sent, whatever order the items finish in, and never runs more than asked at once', async () => {
    let running = 0;
    let most = 0;
    const items = Array.from({ length: 40 }, (_, i) => i);
    const out = await eachItem(
      items,
      (i) => `item${i}`,
      async (i) => {
        running += 1;
        most = Math.max(most, running);
        await wait((i * 7) % 13);
        running -= 1;
        if (i % 5 === 0) throw new AppError(409, 'CONFLICT', `no ${i}`);
        return { notes: i % 3 === 0 ? [`note ${i}`] : [] };
      },
      4,
    );
    expect(most).toBe(4);
    expect(out.results.map((r) => r.id)).toEqual(items.map((i) => `item${i}`));
    expect(out.results[5]).toEqual({ id: 'item5', ok: false, message: 'no 5' });
    expect(out.results[3]).toEqual({ id: 'item3', ok: true, notes: ['note 3'] });
    expect(out.results[1]).toEqual({ id: 'item1', ok: true });
    expect(out.done).toBe(32);
    expect(out.failed).toBe(8);
  });

  it('an unexpected error fails the call, after the items already started have finished, and starts no more', async () => {
    const started: number[] = [];
    const finished: number[] = [];
    const call = eachItem(
      Array.from({ length: 30 }, (_, i) => i),
      String,
      async (i) => {
        started.push(i);
        if (i === 2) throw new Error('disk on fire');
        await wait(20);
        finished.push(i);
      },
      3,
    );
    await expect(call).rejects.toThrow('disk on fire');
    // Everything started before the fault was let finish; nothing new began after it.
    expect(finished.sort((a, b) => a - b)).toEqual(started.filter((i) => i !== 2).sort((a, b) => a - b));
    expect(started.length).toBeLessThanOrEqual(3);
  });

  it('busy, duplicate and offboarding errors are per-item notes', async () => {
    const codes = ['40P01', '23505', 'NX001', '55P03'];
    const out = await eachItem(
      codes,
      (c) => c,
      async (c) => {
        throw Object.assign(new Error(c), { code: c });
      },
      2,
    );
    expect(out.results.map((r) => [r.id, r.ok, r.message])).toEqual([
      ['40P01', false, 'Someone else is changing this right now. Please try it again.'],
      ['23505', false, 'This device is already out on another request.'],
      ['NX001', false, 'This person is being offboarded.'],
      ['55P03', false, 'Someone else is changing this right now. Please try it again.'],
    ]);
  });

  it('an item whose action returns nothing is done; a server-side AppError (500 and up) fails the call', async () => {
    expect(await eachItem(['a'], String, async () => undefined, 2)).toEqual({ results: [{ id: 'a', ok: true }], done: 1, failed: 0 });
    for (const status of [500, 503]) {
      await expect(
        eachItem(['a', 'b'], String, async () => {
          throw new AppError(status, 'BROKEN', 'server fault');
        }),
      ).rejects.toThrow('server fault');
    }
    expect((await eachItem(['a'], String, async () => {
      throw new AppError(499, 'CLIENT', 'client fault');
    })).results).toEqual([{ id: 'a', ok: false, message: 'client fault' }]);
    await expect(eachItem(['a'], String, async () => {
      throw Object.assign(new Error('odd'), { code: undefined, statusCode: 400 });
    })).rejects.toThrow('odd');
  });

  it('an empty list is fine', async () => {
    expect(await eachItem([], String, async () => undefined, 4)).toEqual({ results: [], done: 0, failed: 0 });
  });
});
