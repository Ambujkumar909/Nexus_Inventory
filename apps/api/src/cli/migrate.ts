import { migrate } from '../db/migrator';
import { openDb } from './shared';

const { pool, db } = openDb();
try {
  const r = await migrate(pool, undefined, (m) => console.log(m));
  console.log(r.applied.length ? `Applied ${r.applied.length} migration(s).` : 'Already up to date.');
  // Lets the API sign in as nexus_app, the role that can't change the audit log
  // (migration 0015). Run as the owner; the password comes from APP_DB_PASSWORD.
  const appPassword = process.env.APP_DB_PASSWORD;
  if (appPassword) {
    const client = await pool.connect();
    try {
      const { rows } = await client.query<{ ok: boolean }>("SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexus_app') AS ok");
      if (!rows[0]?.ok) throw new Error('The nexus_app role is missing: the owner needs the CREATEROLE right to make it.');
      await client.query(`ALTER ROLE nexus_app WITH LOGIN PASSWORD ${client.escapeLiteral(appPassword)}`);
      // Again on every run, since a restored backup carries no rights.
      await client.query('SELECT nexus_app_grants()');
      console.log('The nexus_app role can sign in.');
    } finally {
      client.release();
    }
  }
} finally {
  await db.destroy();
}
