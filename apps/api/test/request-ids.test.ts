/**
 * Request IDs past REQ-999999. The old default cut every ID to six digits, so the
 * millionth request clashed with REQ-100000 and no request could be saved again.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { client, setup, submitRequest, type TestEnv } from './helpers';

let env: TestEnv;
beforeAll(async () => {
  env = await setup();
});
afterAll(async () => {
  await env?.close();
});

describe('request IDs', () => {
  it('start with six digits', async () => {
    const first = await submitRequest(env);
    expect(first.id).toMatch(/^REQ-\d{6}$/);
  });

  it('keep growing past REQ-999999 without clashing', async () => {
    await env.pool.query(`INSERT INTO asset_requests (id, employee_id, employee_name, type, reason) VALUES ('REQ-100000', 'OLD', 'Old', 'PERMANENT', 'seeded')`);
    await env.owner.query(`SELECT setval('asset_request_seq', 999998, true)`);
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push((await submitRequest(env)).id);
    expect(ids).toEqual(['REQ-999999', 'REQ-1000000', 'REQ-1000001']);

    const tracked = await client(env.app)('POST', '/api/public/track', { requestId: 'req-1000000', employeeId: 'old' });
    expect(tracked.statusCode).toBe(404);
    const row = await env.pool.query<{ employee_id: string }>(`SELECT employee_id FROM asset_requests WHERE id = 'REQ-1000000'`);
    const ok = await client(env.app)('POST', '/api/public/track', { requestId: 'req-1000000', employeeId: row.rows[0].employee_id });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().request).toMatchObject({ id: 'REQ-1000000' });
  });

  it('the sequence never goes back below an existing ID', async () => {
    await env.pool.query(`INSERT INTO asset_requests (id, employee_id, employee_name, type, reason) VALUES ('REQ-5000000', 'OLD2', 'Old', 'PERMANENT', 'seeded')`);
    await env.owner.query('SELECT nexus_sync_request_seq()');
    expect((await submitRequest(env)).id).toBe('REQ-5000001');
    await env.owner.query('SELECT nexus_sync_request_seq()');
    expect((await submitRequest(env)).id).toBe('REQ-5000002');
  });
});
