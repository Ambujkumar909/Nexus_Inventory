import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultMigrationsDir, migrate } from '../src/db/migrator';
import { setup, type TestEnv } from './helpers';

// The CLIs (seed-root, import-supabase) check migrations before they start. In the
// Docker stack they sign in as nexus_app, which may not create or change tables.
describe('checking migrations as the API’s own login', () => {
  let env: TestEnv;
  beforeAll(async () => {
    env = await setup();
  });
  afterAll(() => env.close());

  it('passes when the migrate service has already applied everything', async () => {
    const result = await migrate(env.pool);
    expect(result.applied).toEqual([]);
    expect(result.skipped).toBeGreaterThanOrEqual(16);
  });

  it('says to run the migrate service when a migration is still to apply', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'nexus-mig-'));
    try {
      await cp(defaultMigrationsDir(), dir, { recursive: true });
      await writeFile(path.join(dir, '9999_pending.sql'), 'CREATE TABLE pending_example (id int);');
      await expect(migrate(env.pool, dir)).rejects.toThrow(/9999_pending\.sql.*migrate service/s);
      const { rows } = await env.owner.query(`select to_regclass('pending_example') as t`);
      expect(rows[0].t).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('still refuses an applied migration that was changed afterwards', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'nexus-mig-'));
    try {
      await cp(defaultMigrationsDir(), dir, { recursive: true });
      await writeFile(path.join(dir, '0001_initial_schema.sql'), '-- changed\n', { flag: 'a' });
      await expect(migrate(env.pool, dir)).rejects.toThrow(/0001_initial_schema\.sql was changed/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
