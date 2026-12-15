/**
 * Fills an empty stack with demo data for a made-up company (Kestrel Systems).
 *
 *   docker compose run --rm api node dist/cli/seed-demo.js
 *
 * Local demos only: every staff login gets the same printed password. It refuses
 * to run on a database that already has units.
 */
import { buildApp } from '../app';
import { loadConfig } from '../config';
import { DEMO_LOGINS, DEMO_PASSWORD, DemoSeedError, seedDemo } from '../demo/seed';
import { openDb } from './shared';

const config = loadConfig({ ...process.env, RATE_LIMIT_ENABLED: 'false', LOG_LEVEL: 'silent' });
const { pool, db } = openDb();
const app = await buildApp({ config, db, logger: false });
try {
  await app.ready();
  const s = await seedDemo(app, db, config);
  console.log(`Demo data added: ${s.units} devices, ${s.employees} employees, ${s.requests} requests (${s.loans} on loan).`);
  console.log(`Loan due back in two days: ${s.dueSoon}. Overdue loan: ${s.overdue}. Offboarding in progress: Arjun Nair (KS-2007).`);
  console.log('');
  console.log(`Staff logins (password for all: ${DEMO_PASSWORD})`);
  for (const u of [DEMO_LOGINS.superAdmin, DEMO_LOGINS.root, ...DEMO_LOGINS.admins, DEMO_LOGINS.pending]) console.log(`  ${u.role.padEnd(28)} ${u.email}`);
  console.log('Employees sign in with an emailed link, for example aarav.sharma@kestrel.test.');
} catch (err) {
  console.error(err instanceof DemoSeedError ? err.message : err);
  // 3: already has data, so scripts/demo.sh can tell that apart from a failure.
  process.exitCode = err instanceof DemoSeedError && err.alreadySeeded ? 3 : 1;
} finally {
  await app.close();
  await db.destroy().catch(() => {});
  await pool.end().catch(() => {});
}
