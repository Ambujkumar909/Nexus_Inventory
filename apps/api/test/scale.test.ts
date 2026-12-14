/**
 * Lists on a large table. Counts stop at COUNT_CAP so a page view never reads
 * every request, and the answer says when the total is only a floor.
 */
import { COUNT_CAP } from '@nexus/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addAsset, signInRoot, setup, type Call, type TestEnv } from './helpers';

let env: TestEnv;
let root: Call;
let unitId: string;

beforeAll(async () => {
  env = await setup();
  root = await signInRoot(env);
  unitId = (await addAsset(root, 'Laptop', { serialNumber: 'SCALE-UNIT', serviceId: 'SCALE-SVC' })).id;
  // COUNT_CAP + 500 returned loans of one unit, plus 3 rejected ones.
  await env.pool.query(
    `INSERT INTO asset_requests (employee_id, employee_name, type, category, reason, status, requested_at,
       assigned_asset_id, assigned_at, actual_return_date)
     SELECT 'BULK-' || g, 'Bulk ' || g, 'PERMANENT', 'Laptop', 'bulk', 'RETURNED', now() - g * interval '1 minute',
       $1, now() - g * interval '1 minute', now() - g * interval '1 minute' + interval '1 second'
     FROM generate_series(1, $2::int) g`,
    [unitId, COUNT_CAP + 500],
  );
  await env.pool.query(
    `INSERT INTO asset_requests (employee_id, employee_name, type, category, reason, status, requested_at)
     SELECT 'NO-' || g, 'Turned down', 'PERMANENT', 'Mouse', 'bulk', 'REJECTED', now() FROM generate_series(1, 3) g`,
  );
});
afterAll(async () => {
  await env?.close();
});

const list = async (url: string) => {
  const res = await root('GET', url);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { items: { id: string; employee_id: string }[]; total: number; capped: boolean };
};

describe('counts on a large table', () => {
  it('stop at the cap and say so', async () => {
    const history = await list('/api/reports/requests?view=history&pageSize=50');
    expect(history).toMatchObject({ total: COUNT_CAP, capped: true });
    expect(history.items).toHaveLength(50);
    expect(history.items[0].employee_id).toBe('BULK-1');
    const all = await list('/api/reports/requests?view=all&pageSize=1');
    expect(all).toMatchObject({ total: COUNT_CAP, capped: true });
  });

  it('are exact below the cap', async () => {
    expect(await list('/api/reports/requests?view=all&status=REJECTED')).toMatchObject({ total: 3, capped: false });
    expect(await list('/api/reports/requests?view=queue&includeRejected=true')).toMatchObject({ total: 3, capped: false });
    expect(await list('/api/reports/requests?view=queue')).toMatchObject({ total: 0, capped: false });
    expect(await list('/api/assets')).toMatchObject({ total: 1, capped: false });
    expect(await list('/api/reports/revisions?view=history')).toMatchObject({ total: 0, capped: false });
  });

  it('search by the unit given still finds every loan, counted up to the cap', async () => {
    expect(await list('/api/reports/requests?view=all&q=scale-unit&pageSize=5')).toMatchObject({ total: COUNT_CAP, capped: true });
    expect(await list('/api/reports/requests?view=all&q=bulk-10499')).toMatchObject({ total: 1, capped: false });
    expect(await list('/api/reports/requests?view=all&q=no-such-thing')).toMatchObject({ total: 0, capped: false });
  });

  it('category filters on requests count without the unit and with it', async () => {
    expect(await list('/api/reports/requests?view=all&category=Mouse')).toMatchObject({ total: 3, capped: false });
    expect(await list('/api/reports/requests?view=history&category=Laptop&pageSize=1')).toMatchObject({ total: COUNT_CAP, capped: true });
  });

  it('deep pages stay in order across the whole table', async () => {
    const last = await list(`/api/reports/requests?view=history&pageSize=100&page=${(COUNT_CAP + 500) / 100}`);
    expect(last.items.at(-1)!.employee_id).toBe(`BULK-${COUNT_CAP + 500}`);
  });
});
