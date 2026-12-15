import { Kysely, PostgresDialect, type Transaction } from 'kysely';
import pg from 'pg';
import { actorSetting } from '../platform/context';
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

export interface PoolOptions {
  max?: number;
  /** Longest a single SQL statement may run, in ms. 0 means no limit (used by the command-line tools). */
  statementTimeoutMs?: number;
  /** Longest to wait for a free connection or a new one, in ms. */
  connectTimeoutMs?: number;
  /** Where to report a connection that broke while idle in the pool. */
  onIdleError?: (err: Error) => void;
}

export function createPool(connectionString: string, options: PoolOptions = {}): pg.Pool {
  const { max = 10, statementTimeoutMs = 0, connectTimeoutMs = 0, onIdleError } = options;
  const pool = new pg.Pool({
    connectionString,
    max,
    application_name: 'nexus-api',
    connectionTimeoutMillis: connectTimeoutMs,
    ...(statementTimeoutMs > 0 ? { statement_timeout: statementTimeoutMs, idle_in_transaction_session_timeout: statementTimeoutMs * 2 } : {}),
  });
  // An idle connection can break when the database restarts. pg reports that
  // as an 'error' event on the pool; with no listener Node would crash the
  // whole API. The pool drops the broken connection and opens a new one on
  // the next query, so logging it is all that's needed.
  pool.on('error', (err) => onIdleError?.(err));
  return pool;
}

/** True when the error means the database is down, restarting or too slow, rather than a bad query. */
export function isDatabaseUnavailable(err: unknown): boolean {
  const code = pgErrorCode(err);
  if (code && ['57P01', '57P02', '57P03', '08000', '08001', '08003', '08004', '08006', '53300'].includes(code)) return true;
  if (code && ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE'].includes(code)) return true;
  const message = err instanceof Error ? err.message : '';
  return /timeout exceeded when trying to connect|Connection terminated|Client has encountered a connection error/i.test(message);
}

const ACTOR = Symbol('nexus.actor');
const GUARDED = Symbol('nexus.guarded');
type TaggedClient = pg.PoolClient & { [ACTOR]?: string; [GUARDED]?: boolean };

/**
 * Tags the connection with who is acting, as the session setting nexus.actor,
 * before Kysely uses it. The audit triggers (migration 0008) read it, so every
 * row they record says who made the change. The setting is only sent when it
 * differs from what the connection already carries. A connection used by a
 * background job is reset to no actor, so a job never inherits a request's.
 */
async function tagConnection(client: TaggedClient): Promise<void> {
  const value = actorSetting();
  if (value === null || (client[ACTOR] ?? '') === value) return;
  await client.query("SELECT set_config('nexus.actor', $1, false)", [value]);
  client[ACTOR] = value;
}

export function createDb(pool: pg.Pool): Db {
  const tagging = {
    connect: async () => {
      const client = (await pool.connect()) as TaggedClient;
      // pg's pool only listens for errors on idle connections. One that dies
      // while checked out (a transaction waiting between two queries when the
      // database restarts) emits 'error' with nobody listening, and Node then
      // crashes the whole API. The query that uses it next fails and is
      // answered normally, so passing the error to the pool's logger is enough.
      if (!client[GUARDED]) {
        client.on('error', (err) => pool.emit('error', err, client));
        client[GUARDED] = true;
      }
      try {
        await tagConnection(client);
      } catch (err) {
        client.release(err as Error);
        throw err;
      }
      return client;
    },
    end: () => pool.end(),
  };
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool: tagging as unknown as pg.Pool }) });
}

/** Postgres error codes the API turns into friendly messages. */
export const PG = {
  UNIQUE_VIOLATION: '23505',
  FOREIGN_KEY_VIOLATION: '23503',
  CHECK_VIOLATION: '23514',
  SERIALIZATION_FAILURE: '40001',
  DEADLOCK_DETECTED: '40P01',
  QUERY_CANCELED: '57014',
  /** Raised by the offboarding gate trigger (migration 0013). */
  OFFBOARDING_OPEN: 'NX001',
  /** Raised when an employee ID would change during an open offboarding (migration 0016). */
  OFFBOARDING_ID_LOCKED: 'NX002',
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
