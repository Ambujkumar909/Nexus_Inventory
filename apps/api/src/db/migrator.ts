import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';

const LOCK_KEY = 72_310_051; // Any fixed number; stops two API containers migrating at once.

export function defaultMigrationsDir(): string {
  if (process.env.MIGRATIONS_DIR) return process.env.MIGRATIONS_DIR;
  // src/db or dist/ -> ../migrations (dev) or ./migrations next to dist (image)
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, here.endsWith(`${path.sep}db`) ? '../../migrations' : '../migrations');
}

export interface MigrationResult {
  applied: string[];
  skipped: number;
}

/**
 * Applies every .sql file in order, each in its own transaction, and records it
 * in schema_migrations. Refuses to run if an applied file was edited afterwards.
 */
export async function migrate(pool: pg.Pool, dir = defaultMigrationsDir(), log: (m: string) => void = () => {}): Promise<MigrationResult> {
  const files = (await readdir(dir)).filter((f) => /^\d{4}_[\w-]+\.sql$/.test(f)).sort();
  const client = await pool.connect();
  try {
    // Migrations can build indexes on big tables: no statement time limit here.
    await client.query('SET statement_timeout = 0');
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    // Create the table only when it's missing: the API's own login (nexus_app) may
    // read it but not create tables, and the CLIs check migrations with that login.
    const { rows: table } = await client.query<{ t: string | null }>(`SELECT to_regclass('schema_migrations')::text AS t`);
    if (!table[0].t) {
      await client.query(`CREATE TABLE schema_migrations (
        version text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`).catch((err: unknown) => {
        throw notOwner(err, 'the first migration') ?? err;
      });
    }
    const { rows } = await client.query<{ version: string; checksum: string }>('SELECT version, checksum FROM schema_migrations');
    const done = new Map(rows.map((r) => [r.version, r.checksum]));
    const applied: string[] = [];

    for (const file of files) {
      const sql = await readFile(path.join(dir, file), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const previous = done.get(file);
      if (previous) {
        if (!sameMigration(previous, sql)) {
          throw new Error(`Migration ${file} was changed after it was applied. Add a new migration instead.`);
        }
        continue;
      }
      log(`Applying ${file}`);
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)', [file, checksum]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw notOwner(err, file) ?? new Error(`Migration ${file} failed: ${(err as Error).message}`, { cause: err });
      }
      applied.push(file);
    }
    return { applied, skipped: files.length - applied.length };
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => {});
    // The connection goes back to the API's pool: give it back its time limit.
    const reset = await client.query('RESET statement_timeout').then(() => true, () => false);
    client.release(!reset);
  }
}

/** A permission error means this login isn't the database owner: say how to migrate instead. */
function notOwner(err: unknown, what: string): Error | undefined {
  if ((err as { code?: string }).code !== '42501') return undefined;
  return new Error(
    `Can't apply ${what} with this database login (${(err as Error).message}). Run the migrate service first (docker compose run --rm migrate), which signs in as the owner.`,
    { cause: err },
  );
}

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

/**
 * Whether a file still matches the checksum it was applied with. Line endings don't
 * count: a Git checkout on Windows can turn LF into CRLF (or back) without changing a
 * byte of SQL, and that must not stop the app from starting.
 */
export function sameMigration(applied: string, sql: string) {
  const lf = sql.replace(/\r\n/g, '\n');
  return [sql, lf, lf.replace(/\n/g, '\r\n')].some((text) => sha(text) === applied);
}
