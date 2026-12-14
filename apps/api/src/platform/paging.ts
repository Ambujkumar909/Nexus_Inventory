import { COUNT_CAP } from '@nexus/shared';
import { sql, type SelectQueryBuilder } from 'kysely';
import type { Executor } from '../db/database';

/**
 * Counts the rows a filtered query matches, but stops at COUNT_CAP + 1, so a
 * broad filter over a large table costs the same as a narrow one.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function cappedCount(db: Executor, query: SelectQueryBuilder<any, any, object>): Promise<{ total: number; capped: boolean }> {
  const row = await db
    .selectFrom(query.select(sql<number>`1`.as('one')).limit(COUNT_CAP + 1).as('matches'))
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .executeTakeFirstOrThrow();
  const n = Number(row.n);
  return n > COUNT_CAP ? { total: COUNT_CAP, capped: true } : { total: n, capped: false };
}
