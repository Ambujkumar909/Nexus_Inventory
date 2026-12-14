import { migrate } from '../db/migrator';
import { openDb } from './shared';

const { pool, db } = openDb();
try {
  const r = await migrate(pool, undefined, (m) => console.log(m));
  console.log(r.applied.length ? `Applied ${r.applied.length} migration(s).` : 'Already up to date.');
} finally {
  await db.destroy();
}
