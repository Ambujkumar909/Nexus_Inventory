import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import type { Config } from '../config';
import type { Executor } from '../db/database';
import { tooMany } from './errors';

/**
 * A token bucket: holds up to `capacity` tokens and gets one back every
 * `refillMs`. Each request takes one token; with none left it is refused.
 * Bursts up to the capacity pass, the long-run rate is one per `refillMs`, and
 * after a refusal the wait is one token's refill, not a whole fixed window.
 */
export interface Bucket {
  capacity: number;
  refillMs: number;
}

/** capacity over minutes: the old "max per window" as a bucket with the same long-run rate. */
export const perWindow = (capacity: number, minutes: number): Bucket => ({ capacity, refillMs: (minutes * 60_000) / capacity });

export interface Take {
  allowed: boolean;
  /** Whole tokens left after this request. */
  remaining: number;
  /** When refused, how long until the next token. */
  retryMs: number;
}

/**
 * Takes one token from the bucket for `key`, kept in Postgres. One statement:
 * the row lock of INSERT … ON CONFLICT serialises requests for one key, so
 * parallel requests can't spend the same token twice. Buckets survive an API
 * restart and are shared by every API container. A missing row is a full bucket.
 */
export async function take(db: Executor, key: string, bucket: Bucket): Promise<Take> {
  const cap = sql`${bucket.capacity}::double precision`;
  const ms = sql`${bucket.refillMs}::double precision`;
  // Tokens now: what was left plus what has dripped back since, up to the capacity.
  const level = sql`least(${cap}, b.tokens + extract(epoch FROM (now() - b.updated_at)) * 1000 / ${ms})`;
  const spent = sql`CASE WHEN ${level} >= 1 THEN 1 ELSE 0 END`;
  const { rows } = await sql<{ allowed: boolean; tokens: number }>`
    INSERT INTO rate_limit_buckets AS b (key, tokens, updated_at, full_at, allowed)
    VALUES (${key}, ${cap} - 1, now(), now() + ${ms} * interval '1 millisecond', true)
    ON CONFLICT (key) DO UPDATE SET
      allowed = ${level} >= 1,
      tokens = ${level} - ${spent},
      updated_at = now(),
      full_at = now() + (${cap} - (${level} - ${spent})) * ${ms} * interval '1 millisecond'
    RETURNING allowed, tokens`.execute(db);
  const { allowed, tokens } = rows[0]!;
  return {
    allowed,
    remaining: Math.max(0, Math.floor(tokens)),
    retryMs: allowed ? 0 : Math.max(1, Math.ceil((1 - tokens) * bucket.refillMs)),
  };
}

/** Fills the bucket for `key` again, as after a good sign-in or a password reset. */
export async function refill(db: Executor, key: string): Promise<void> {
  await sql`DELETE FROM rate_limit_buckets WHERE key = ${key}`.execute(db);
}

/** "40 seconds", "2 minutes": how long to wait, for messages. */
export function waitText(ms: number): string {
  if (ms < 60_000) {
    const s = Math.max(1, Math.ceil(ms / 1000));
    return `${s} second${s === 1 ? '' : 's'}`;
  }
  const m = Math.ceil(ms / 60_000);
  return `${m} minute${m === 1 ? '' : 's'}`;
}

declare module 'fastify' {
  interface FastifyContextConfig {
    rateLimit?: Bucket;
  }
}

/** Per-route limit, per client address: `max` per `minutes` on average, in bursts up to `max`. Tests switch limits off with RATE_LIMIT_ENABLED=false. */
export function routeLimit(config: Config, max: number, minutes: number): { rateLimit?: Bucket } {
  return config.RATE_LIMIT_ENABLED ? { rateLimit: perWindow(max, minutes) } : {};
}

/** Applies each route's bucket before the body is read, and says how much is left in RateLimit-* headers. */
export function registerRateLimits(app: FastifyInstance, db: Executor): void {
  app.addHook('onRequest', async (request, reply) => {
    const bucket = request.routeOptions.config.rateLimit;
    if (!bucket) return;
    const result = await take(db, `route ${request.method} ${request.routeOptions.url ?? ''} ${request.ip}`, bucket);
    reply.header('RateLimit-Limit', bucket.capacity);
    reply.header('RateLimit-Remaining', result.remaining);
    if (!result.allowed) {
      reply.header('Retry-After', Math.ceil(result.retryMs / 1000));
      throw tooMany(`Too many attempts. Please try again in ${waitText(result.retryMs)}.`);
    }
  });
}

/** Drops buckets that have filled up again. Run from the hourly sweep. */
export async function purgeExpiredRateLimits(db: Executor): Promise<number> {
  const res = await sql`DELETE FROM rate_limit_buckets WHERE full_at <= now()`.execute(db);
  return Number(res.numAffectedRows ?? 0);
}
