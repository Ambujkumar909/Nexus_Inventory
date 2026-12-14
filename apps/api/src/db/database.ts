import { Kysely, PostgresDialect, type Transaction } from 'kysely';
import pg from 'pg';
import type { Database } from './schema';

// Return dates as 'YYYY-MM-DD' and timestamps as ISO strings, never JS Dates.
// A plain Date for a DATE column shifts by the server's time zone (issue L2).
const DATE_OID = 1082;
const TIMESTAMP_OID = 1114;
const TIMESTAMPTZ_OID = 1184;
pg.types.setTypeParser(DATE_OID, (v) => v);
pg.types.setTypeParser(TIMESTAMPTZ_OID, (v) => new Date(v).toISOString());
pg.types.setTypeParser(TIMESTAMP_OID, (v) => new Date(`${v}Z`).toISOString());

export type Db = Kysely<Database>;
/** Either the root handle or a transaction: module functions accept both. */
export type Executor = Kysely<Database> | Transaction<Database>;

export function createPool(connectionString: string, max = 10): pg.Pool {
  return new pg.Pool({ connectionString, max, application_name: 'nexus-api' });
}

export function createDb(pool: pg.Pool): Db {
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}

/** Postgres error codes the API turns into friendly messages. */
export const PG = {
  UNIQUE_VIOLATION: '23505',
  FOREIGN_KEY_VIOLATION: '23503',
  CHECK_VIOLATION: '23514',
  SERIALIZATION_FAILURE: '40001',
  DEADLOCK_DETECTED: '40P01',
} as const;

export function pgErrorCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err ? String((err as { code: unknown }).code) : undefined;
}

export function pgConstraint(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'constraint' in err
    ? String((err as { constraint: unknown }).constraint)
    : undefined;
}

/**
 * Runs `fn` in a transaction and runs it again (up to `attempts` times) when
 * Postgres aborts it as a deadlock victim or for a serialization failure. Both
 * mean "nothing was saved, try again", so a retry is safe. Any other error,
 * including the API's own 404/409 answers, is passed straight through.
 */
export async function inTransaction<T>(db: Db, fn: (trx: Transaction<Database>) => Promise<T>, attempts = 4): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.transaction().execute(fn);
    } catch (err) {
      const code = pgErrorCode(err);
      const retryable = code === PG.DEADLOCK_DETECTED || code === PG.SERIALIZATION_FAILURE;
      if (!retryable || attempt >= attempts) throw err;
      await new Promise((r) => setTimeout(r, 5 * attempt + Math.random() * 10));
    }
  }
}
