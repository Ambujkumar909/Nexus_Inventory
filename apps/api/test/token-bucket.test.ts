// The token bucket behind every rate limit: bursts, refill over time, the
// wait it reports, parallel requests and the route headers.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { purgeExpiredRateLimits, refill, take, waitText } from '../src/platform/rate-limit';
import { client, setup, type TestEnv } from './helpers';

let env: TestEnv;
beforeAll(async () => {
  env = await setup({ RATE_LIMIT_ENABLED: 'true' });
});
afterAll(() => env.close());
beforeEach(async () => {
  await env.pool.query('DELETE FROM rate_limit_buckets');
});

const bucket = { capacity: 3, refillMs: 60_000 };
/** Moves a bucket's clock back, as if `ms` had passed. */
const age = (key: string, ms: number) =>
  env.pool.query("UPDATE rate_limit_buckets SET updated_at = updated_at - $2 * interval '1 millisecond' WHERE key = $1", [key, ms]);

describe('token bucket', () => {
  it('lets a burst up to the capacity through, then refuses', async () => {
    const results = [];
    for (let i = 0; i < 5; i++) results.push(await take(env.db, 'b1', bucket));
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false, false]);
    expect(results.map((r) => r.remaining)).toEqual([2, 1, 0, 0, 0]);
  });

  it('says how long until the next token, and refused requests do not cost one', async () => {
    for (let i = 0; i < 3; i++) await take(env.db, 'b2', bucket);
    const first = await take(env.db, 'b2', bucket);
    const second = await take(env.db, 'b2', bucket);
    expect(first.retryMs).toBeGreaterThan(55_000);
    expect(first.retryMs).toBeLessThanOrEqual(60_000);
    expect(second.retryMs).toBeLessThanOrEqual(first.retryMs);
  });

  it('gives one token back per refill period, never more than the capacity', async () => {
    for (let i = 0; i < 3; i++) await take(env.db, 'b3', bucket);
    await age('b3', 61_000); // one token back
    expect((await take(env.db, 'b3', bucket)).allowed).toBe(true);
    expect((await take(env.db, 'b3', bucket)).allowed).toBe(false);
    await age('b3', 24 * 3600_000); // a day later: full, but only to the capacity
    const after = [];
    for (let i = 0; i < 4; i++) after.push((await take(env.db, 'b3', bucket)).allowed);
    expect(after).toEqual([true, true, true, false]);
  });

  it('cannot be overspent by parallel requests', async () => {
    const results = await Promise.all(Array.from({ length: 25 }, () => take(env.db, 'b4', { capacity: 7, refillMs: 3600_000 })));
    expect(results.filter((r) => r.allowed)).toHaveLength(7);
  });

  it('refill empties nothing else, and full buckets are swept', async () => {
    await take(env.db, 'keep', bucket);
    await take(env.db, 'drop', bucket);
    await refill(env.db, 'drop');
    expect((await env.pool.query('SELECT key FROM rate_limit_buckets')).rows.map((r) => r.key)).toEqual(['keep']);
    await env.pool.query("UPDATE rate_limit_buckets SET full_at = now() - interval '1 second'");
    expect(await purgeExpiredRateLimits(env.db)).toBe(1);
  });

  it('words the wait for people', () => {
    expect(waitText(1)).toBe('1 second');
    expect(waitText(44_200)).toBe('45 seconds');
    expect(waitText(60_000)).toBe('1 minute');
    expect(waitText(89_000)).toBe('2 minutes');
  });
});

describe('route limits', () => {
  it('report what is left, and refuse with Retry-After and a plain message', async () => {
    const track = () => client(env.app)('POST', '/api/public/track', { requestId: 'REQ-000001', employeeId: 'GUESS' });
    const first = await track();
    expect(first.headers['ratelimit-limit']).toBe('30');
    expect(first.headers['ratelimit-remaining']).toBe('29');
    for (let i = 0; i < 29; i++) await track();
    const refused = await track();
    expect(refused.statusCode).toBe(429);
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    expect(Number(refused.headers['retry-after'])).toBeLessThanOrEqual(30);
    expect(refused.json()).toMatchObject({ error: 'TOO_MANY_REQUESTS', message: expect.stringMatching(/^Too many attempts\. Please try again in \d+ seconds?\.$/) });
  });
});
