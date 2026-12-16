/**
 * Fills an empty stack with starter data: three sign-ins (Root, Admin, employee)
 * and 10 to 15 real-looking units per category.
 *
 *   docker compose run --rm -e SEED_PASSWORD api node dist/cli/seed-starter.js
 *
 * The Root and the Admin share SEED_PASSWORD (or a generated one, printed once).
 * The employee signs in with an emailed link; so can the Root and the Admin.
 */
import { passwordSchema } from '@nexus/shared';
import { buildApp } from '../app';
import { loadConfig } from '../config';
import { DemoSeedError } from '../demo/seed';
import { seedStarter, STARTER_PEOPLE } from '../demo/starter';
import { generatePassword, openDb } from './shared';

const password = process.env.SEED_PASSWORD || generatePassword();
if (!passwordSchema.safeParse(password).success) {
  console.error('SEED_PASSWORD must be at least 12 characters.');
  process.exit(1);
}
const config = loadConfig({ ...process.env, RATE_LIMIT_ENABLED: 'false', LOG_LEVEL: 'silent' });
const { pool, db } = openDb();
const app = await buildApp({ config, db, logger: false });
try {
  await app.ready();
  const s = await seedStarter(app, db, config, password);
  console.log(`Starter data added: ${s.units} devices in ${s.categories} categories, ${s.requests} requests.`);
  console.log('');
  for (const p of Object.values(STARTER_PEOPLE)) console.log(`  ${p.role.padEnd(9)} ${p.name.padEnd(13)} ${p.email}`);
  console.log('');
  console.log(`Root and Admin password: ${process.env.SEED_PASSWORD ? '(the SEED_PASSWORD you set)' : `${password}  (shown once, store it safely)`}`);
  console.log('All three can sign in as an employee with an emailed link.');
} catch (err) {
  console.error(err instanceof DemoSeedError ? err.message : err);
  process.exitCode = err instanceof DemoSeedError && err.alreadySeeded ? 3 : 1;
} finally {
  await app.close();
  await db.destroy().catch(() => {});
  await pool.end().catch(() => {});
}
