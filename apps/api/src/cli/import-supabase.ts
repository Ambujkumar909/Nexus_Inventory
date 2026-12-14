/**
 * One-time copy of the old Supabase data into the new database.
 *
 *   SOURCE_DATABASE_URL=postgres://postgres:...@db.<project>.supabase.co:5432/postgres \
 *   DATABASE_URL=postgres://nexus:...@localhost:5432/nexus \
 *   npm run import-supabase            # dry run: checks everything, saves nothing
 *   npm run import-supabase -- --apply # saves it
 *
 * Only reads from Supabase. The target must not have any units or requests yet.
 * Supabase passwords (bcrypt) keep working and are upgraded to Argon2id at the next sign-in.
 */
import { sql } from 'kysely';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { migrate } from '../db/migrator';
import { openDb } from './shared';
import { transform, type SourceData } from './supabase-transform';

const { values } = parseArgs({
  options: {
    source: { type: 'string', default: process.env.SOURCE_DATABASE_URL },
    apply: { type: 'boolean', default: false },
  },
});
if (!values.source) {
  console.error('Pass --source or set SOURCE_DATABASE_URL to the Supabase Postgres connection string.');
  process.exit(1);
}

async function readSource(url: string): Promise<SourceData> {
  const client = new pg.Client({ connectionString: url, application_name: 'nexus-import' });
  await client.connect();
  try {
    await client.query('BEGIN READ ONLY');
    const all = async (table: string) => (await client.query(`SELECT * FROM ${table}`)).rows as Record<string, unknown>[];
    let authUsers: Record<string, unknown>[] = [];
    try {
      authUsers = (await client.query('SELECT id, email, encrypted_password FROM auth.users')).rows;
    } catch (err) {
      console.warn(`Could not read auth.users (${(err as Error).message}). Passwords will need resetting.`);
      await client.query('ROLLBACK; BEGIN READ ONLY');
    }
    const data = {
      authUsers,
      profiles: await all('public.profiles'),
      laptops: await all('public.laptops'),
      requests: await all('public.laptop_requests'),
      edits: await all('public.laptop_edit_requests').catch(() => []),
    };
    await client.query('COMMIT');
    return data;
  } finally {
    await client.end();
  }
}

const source = await readSource(values.source);
console.log(
  `Read from Supabase: ${source.profiles.length} profiles, ${source.laptops.length} units, ${source.requests.length} requests, ${source.edits.length} edits.`,
);

const { pool, db } = openDb();
try {
  await migrate(pool);
  const hasAssets = await db.selectFrom('assets').select('id').limit(1).executeTakeFirst();
  const hasRequests = await db.selectFrom('asset_requests').select('id').limit(1).executeTakeFirst();
  if (hasAssets || hasRequests) {
    console.error('The new database already has units or requests. Import only into a fresh database.');
    process.exitCode = 1;
  } else {
    const existingEmails = new Set((await db.selectFrom('users').select('email').execute()).map((u) => u.email));
    const out = transform(source, existingEmails);
    const write = async () =>
      db.transaction().execute(async (trx) => {
        const chunks = <T>(rows: T[]) => Array.from({ length: Math.ceil(rows.length / 500) }, (_, i) => rows.slice(i * 500, i * 500 + 500));
        for (const c of chunks(out.users)) await trx.insertInto('users').values(c as never).execute();
        for (const c of chunks(out.assets)) await trx.insertInto('assets').values(c as never).execute();
        for (const c of chunks(out.requests)) await trx.insertInto('asset_requests').values(c as never).execute();
        for (const c of chunks(out.revisions)) await trx.insertInto('asset_revisions').values(c as never).execute();
        // Imported requests keep their IDs, so new ones must start after the highest.
        await sql`SELECT nexus_sync_request_seq()`.execute(trx);
        // As migration 0005: a request without a category takes its unit's.
        await sql`UPDATE asset_requests r SET category = a.category FROM assets a
                  WHERE r.category IS NULL AND a.id = r.assigned_asset_id`.execute(trx);
        if (!values.apply) throw new DryRun();
      });
    class DryRun extends Error {}
    try {
      await write();
    } catch (err) {
      if (!(err instanceof DryRun)) throw err;
    }
    console.log(`\n${values.apply ? 'Imported' : 'Would import'}:`, out.report.counts);
    if (out.report.notes.length) {
      console.log(`\n${out.report.notes.length} thing(s) to know:`);
      for (const n of out.report.notes) console.log(`- ${n}`);
    }
    if (!values.apply) console.log('\nDry run only: nothing was saved. Run again with --apply to import.');
  }
} finally {
  await db.destroy();
}
