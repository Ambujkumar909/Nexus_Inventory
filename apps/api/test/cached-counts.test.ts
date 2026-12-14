/**
 * The dashboard and filter counts are read once and reused until units change.
 * These tests pin down that reuse never shows a stale number.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ChangeSignal, Snapshot } from '../src/platform/changes';
import { addAsset, setup, signInRoot, type Call, type TestEnv } from './helpers';

describe('Snapshot', () => {
  const live = () => {
    const s = new ChangeSignal();
    s.isLive = () => true;
    return s;
  };

  it('shares one read between callers at the same moment, then reuses it', async () => {
    let reads = 0;
    const snap = new Snapshot(live(), async () => ++reads);
    expect(await Promise.all([snap.get(), snap.get(), snap.get()])).toEqual([1, 1, 1]);
    expect(await snap.get()).toBe(1);
    expect(reads).toBe(1);
  });

  it('reads again after a change', async () => {
    let reads = 0;
    const signal = live();
    const snap = new Snapshot(signal, async () => ++reads);
    await snap.get();
    signal.bump();
    expect(await snap.get()).toBe(2);
  });

  it('does not keep a result read while something changed', async () => {
    let reads = 0;
    const signal = live();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const snap = new Snapshot(signal, async () => {
      const n = ++reads;
      if (n === 1) await gate;
      return n;
    });
    const first = snap.get();
    signal.bump(); // a change lands while the first read is still running
    const second = snap.get(); // must not join the older read
    release();
    expect(await first).toBe(1);
    expect(await second).toBe(2);
    expect(await snap.get()).toBe(2);
    expect(reads).toBe(2);
  });

  it('never serves from cache while changes could be missed', async () => {
    let reads = 0;
    const signal = new ChangeSignal(); // listener not connected
    const snap = new Snapshot(signal, async () => ++reads);
    await snap.get();
    await snap.get();
    expect(reads).toBe(2);
  });

  it('reads again once the result is older than its limit', async () => {
    let reads = 0;
    const snap = new Snapshot(live(), async () => ++reads, 0);
    await snap.get();
    await new Promise((r) => setTimeout(r, 5));
    expect(await snap.get()).toBe(2);
  });

  it('a failed read is not kept', async () => {
    let reads = 0;
    const snap = new Snapshot(live(), async () => {
      reads++;
      if (reads === 1) throw new Error('database down');
      return reads;
    });
    await expect(snap.get()).rejects.toThrow('database down');
    expect(await snap.get()).toBe(2);
  });
});

describe('cached counts in the app', () => {
  let env: TestEnv;
  let root: Call;
  const totals = async () => (await root('GET', '/api/reports/dashboard?tz=Asia/Kolkata')).json().cards;
  const facetCount = async (brand: string) =>
    ((await root('GET', '/api/assets/facets')).json().facets as { brand: string; count: number }[])
      .filter((f) => f.brand === brand)
      .reduce((n, f) => n + f.count, 0);

  beforeAll(async () => {
    env = await setup();
    root = await signInRoot(env);
    await totals(); // fill the cache, so the tests below read through it
  });
  afterAll(async () => {
    await env?.close();
  });

  it('shows your own change at once', async () => {
    const before = await totals();
    await addAsset(root, 'Monitor', { brand: 'Acer' });
    expect((await totals()).totalAssets).toBe(before.totalAssets + 1);
    expect(await facetCount('Acer')).toBe(1);
  });

  it('shows a change made elsewhere once the database reports it', async () => {
    const before = await totals();
    await env.pool.query(
      `INSERT INTO assets (brand, model, category, serial_number, service_id, specs, status, purchase_date)
       VALUES ('Zebra', 'X', 'Mouse', 'SN-ELSEWHERE', 'TAG-ELSEWHERE', '', 'AVAILABLE', '2023-05-01')`,
    );
    let after = before;
    for (let i = 0; i < 100 && after.totalAssets === before.totalAssets; i++) {
      await new Promise((r) => setTimeout(r, 20));
      after = await totals();
    }
    expect(after.totalAssets).toBe(before.totalAssets + 1);
    expect(await facetCount('Zebra')).toBe(1);
    const d = (await root('GET', '/api/reports/dashboard?tz=Asia/Kolkata')).json();
    expect(d.purchases).toContainEqual({ month: '2023-05', category: 'Mouse', brand: 'Zebra', count: 1 });
  });
});
