import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import { ChangeHub } from '../src/modules/events/hub';
import { client, setup, signInRoot, type Call, type TestEnv } from './helpers';

let env: TestEnv;
let root: Call;

beforeAll(async () => {
  env = await setup();
  root = await signInRoot(env);
});
afterAll(() => env.close());

describe('live updates survive a lost database connection', () => {
  it('reconnects, tells browsers to reload everything, then keeps delivering changes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const hub = new ChangeHub(env.url, pino({ level: 'silent' }));
    const seen: string[] = [];
    hub.subscribe((t) => seen.push(t));
    await hub.start();
    seen.length = 0;

    // Cut the listener's connection the way a database restart would.
    await env.owner.query(`select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'nexus-api-listen' and datname = current_database()`);
    // Wait for the hub's own retry timer (not any timer the driver may set).
    await vi.waitFor(() => expect(hub['retryTimer']).not.toBeNull(), { timeout: 5_000 });
    await vi.advanceTimersByTimeAsync(2_000);
    vi.useRealTimers();
    await vi.waitFor(() => expect(seen).toContain('*'), { timeout: 5_000 });

    await root('POST', '/api/assets', { brand: 'B', model: 'M', category: 'Laptop', serialNumber: 'RS-1', serviceId: 'RT-1', purchaseDate: '2024-01-01' });
    await vi.waitFor(() => expect(seen).toContain('assets'), { timeout: 5_000 });
    await hub.stop();
  });

  it('reconnects when the connection closes without an error', async () => {
    const hub = new ChangeHub(env.url, pino({ level: 'silent' }));
    const seen: string[] = [];
    hub.subscribe((t) => seen.push(t));
    await hub.start();
    seen.length = 0;
    const first = hub['client'];
    await first!.end(); // a clean close, as if the server ended the session
    await vi.waitFor(() => expect(seen).toContain('*'), { timeout: 5_000 });
    expect(hub['client']).not.toBe(first);
    await hub.stop();
  });

  it('keeps retrying while the database is unreachable, without crashing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const hub = new ChangeHub('postgres://nobody:nothing@127.0.0.1:1/none', pino({ level: 'silent' }));
    await hub.start();
    expect(vi.getTimerCount()).toBeGreaterThanOrEqual(1);
    await hub.stop();
    // Nothing is left that would try to connect again after stop.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(hub['client']).toBeNull();
    expect(hub['retryTimer']).toBeNull();
    vi.useRealTimers();
  });
});

describe('bad input never reaches the database', () => {
  it('broken JSON is a 400 with a message', async () => {
    const res = await env.app.inject({
      method: 'POST',
      url: '/api/public/requests',
      headers: { 'content-type': 'application/json', 'x-requested-with': 'nexus' },
      payload: '{"employeeId": ',
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toBeTruthy();
  });

  it('an unknown endpoint is a JSON 404', async () => {
    const res = await client(env.app)('GET', '/api/nope');
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe('NOT_FOUND');
  });

  it('a body over the size limit is refused', async () => {
    const res = await client(env.app)('POST', '/api/public/requests', { reason: 'x'.repeat(2_000_000) });
    expect(res.statusCode).toBe(413);
  });

  it('an id that is not a UUID is a 400, not a database error', async () => {
    const res = await root('GET', '/api/assets/not-a-uuid');
    expect(res.statusCode).toBe(400);
  });

  it('a request ID in the wrong shape is refused cleanly on every request route', async () => {
    for (const url of ['/api/requests/DROP%20TABLE/approve', '/api/requests/REQ-1;--/assign', "/api/requests/'%20or%201=1/return"]) {
      expect([400, 404], url).toContain((await root('POST', url, {})).statusCode);
    }
  });
});
