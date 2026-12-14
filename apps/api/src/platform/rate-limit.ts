import { sql } from 'kysely';
import type { FastifyRateLimitStore, FastifyRateLimitStoreCtor } from '@fastify/rate-limit';
import type { Config } from '../config';
import type { Executor } from '../db/database';

/** Per-route limit. Tests switch limits off with RATE_LIMIT_ENABLED=false. */
export function routeLimit(config: Config, max: number, minutes: number) {
  return { rateLimit: { max: config.RATE_LIMIT_ENABLED ? max : 1_000_000, timeWindow: minutes * 60_000 } };
}

/**
 * Adds one hit to a counter kept in Postgres and returns the count in the
 * current window. One statement: it starts a new window when the old one has
 * ended, else adds one, so two requests at once can't both read a stale count.
 * Counts survive an API restart and are shared by every API container.
 */
export async function hit(db: Executor, key: string, windowMs: number): Promise<{ hits: number; ttlMs: number }> {
  const ms = Math.max(1, Math.round(windowMs));
  const { rows } = await sql<{ hits: number; ttl: string }>`
    INSERT INTO rate_limit_hits AS h (key, hits, window_ends)
    VALUES (${key}, 1, now() + ${ms} * interval '1 millisecond')
    ON CONFLICT (key) DO UPDATE SET
      hits = CASE WHEN h.window_ends <= now() THEN 1 ELSE h.hits + 1 END,
      window_ends = CASE WHEN h.window_ends <= now() THEN excluded.window_ends ELSE h.window_ends END
    RETURNING hits, greatest(0, ceil(extract(epoch FROM (window_ends - now())) * 1000))::bigint AS ttl`.execute(db);
  return { hits: rows[0]!.hits, ttlMs: Number(rows[0]!.ttl) };
}

export async function clearHits(db: Executor, key: string): Promise<void> {
  await sql`DELETE FROM rate_limit_hits WHERE key = ${key}`.execute(db);
}

/** The store behind every route limit: per address and route, in Postgres. */
export function postgresRateLimitStore(db: Executor): FastifyRateLimitStoreCtor {
  class PostgresStore implements FastifyRateLimitStore {
    constructor(
      _options: unknown,
      private readonly prefix = 'route ',
    ) {}

    incr(key: string, callback: (error: Error | null, result?: { current: number; ttl: number }) => void, timeWindow?: number): void {
      hit(db, this.prefix + key, timeWindow ?? 60_000)
        .then(({ hits, ttlMs }) => callback(null, { current: hits, ttl: ttlMs }))
        .catch((err: Error) => callback(err));
    }

    // The plugin passes route options with a routeInfo field; its own types say otherwise.
    child(routeOptions: object): FastifyRateLimitStore {
      const info = (routeOptions as { routeInfo?: { method?: unknown; url?: string } }).routeInfo ?? {};
      return new PostgresStore(undefined, `${this.prefix}${String(info.method ?? '')} ${info.url ?? ''} `);
    }
  }
  return PostgresStore as unknown as FastifyRateLimitStoreCtor;
}

/** Drops counters whose window has ended. Run from the hourly sweep. */
export async function purgeExpiredRateLimits(db: Executor): Promise<number> {
  const res = await sql`DELETE FROM rate_limit_hits WHERE window_ends <= now()`.execute(db);
  return Number(res.numAffectedRows ?? 0);
}
