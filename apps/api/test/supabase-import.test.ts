import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import bcrypt from 'bcryptjs';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { client, createTestDatabase, setup, type TestEnv } from './helpers';

const run = promisify(execFile);
let env: TestEnv;
let source: { url: string; drop: () => Promise<void> };

beforeAll(async () => {
  env = await setup();
  source = await createTestDatabase();
  const sql = readFileSync(path.join(__dirname, 'fixtures/supabase-source.sql'), 'utf8').replaceAll('__BCRYPT__', bcrypt.hashSync('old-password', 10));
  const c = new pg.Client({ connectionString: source.url });
  await c.connect();
  await c.query(sql);
  await c.end();
});
afterAll(async () => {
  await env.close();
  await source.drop();
});

const cli = (args: string[]) =>
  run(process.execPath, ['--import', 'tsx', 'src/cli/import-supabase.ts', ...args], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, DATABASE_URL: env.url, SOURCE_DATABASE_URL: source.url },
  });

describe('one-time import from Supabase', () => {
  it('a dry run saves nothing', async () => {
    const { stdout } = await cli([]);
    expect(stdout).toMatch(/Dry run only/);
    const n = await env.db.selectFrom('assets').select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow();
    expect(Number(n.n)).toBe(0);
  });

  it('imports and cleans up the old data', async () => {
    const { stdout } = await cli(['--apply']);
    expect(stdout).toMatch(/Imported/);

    const users = await env.db.selectFrom('users').select(['email', 'role', 'is_approved']).orderBy('email').execute();
    expect(users).toEqual([
      { email: 'admin@corp.test', role: 'ADMIN', is_approved: false },
      { email: 'boss@corp.test', role: 'ROOT', is_approved: true },
      { email: 'nopass@corp.test', role: 'ADMIN', is_approved: true },
    ]);

    const assets = await env.db.selectFrom('assets').select(['id', 'serial_number', 'category', 'status', 'scrapped_at', 'registered_by_id']).orderBy('serial_number').execute();
    // The duplicate serial (ser-1) was dropped; the unknown category became Laptop.
    expect(assets.map((a) => [a.serial_number, a.category, a.status])).toEqual([
      ['SER-1', 'Laptop', 'ASSIGNED'],
      ['SER-3', 'Mouse', 'SCRAP'],
      ['SER-4', 'Laptop', 'AVAILABLE'],
    ]);
    expect(assets[1].scrapped_at).not.toBeNull();
    expect(assets[0].registered_by_id).toBe('11111111-1111-1111-1111-111111111111');

    const requests = await env.db.selectFrom('asset_requests').select(['id', 'status', 'assigned_asset_id', 'return_note']).orderBy('id').execute();
    const byId = Object.fromEntries(requests.map((r) => [r.id, r]));
    // REQ-1002 pointed at the dropped duplicate, so it moves to SER-1; the older loan on SER-1 is closed.
    expect(byId['REQ-1002']).toMatchObject({ status: 'ASSIGNED', assigned_asset_id: 'aaaaaaaa-0000-0000-0000-000000000001' });
    expect(byId['REQ-1001']).toMatchObject({ status: 'RETURNED' });
    expect(byId['REQ-1003']).toMatchObject({ status: 'APPROVED' });
    expect(byId['REQ-1004']).toMatchObject({ status: 'RETURNED' });

    const revs = await env.db.selectFrom('asset_revisions').select(['status', 'new_values']).execute();
    expect(revs).toEqual([{ status: 'STALE', new_values: { brand: 'Dell', specs: 'i7' } }]);

    expect(stdout).toMatch(/reset-password/);

    // New requests are numbered after the highest imported one, so none can clash.
    const seq = await env.pool.query<{ last_value: string }>('SELECT last_value FROM asset_request_seq');
    expect(Number(seq.rows[0].last_value)).toBe(1004);
  });

  it('old passwords keep working', async () => {
    const res = await client(env.app)('POST', '/api/auth/sign-in', { email: 'boss@corp.test', password: 'old-password' });
    expect(res.statusCode).toBe(200);
  });

  it('new request IDs never clash with old ones', async () => {
    const res = await client(env.app)('POST', '/api/public/requests', {
      employeeId: 'NEW1',
      name: 'New',
      email: 'new@corp.test',
      type: 'PERMANENT',
      category: 'Laptop',
      reason: 'After the move',
    });
    // Numbering carries on after the highest imported ID (REQ-1004).
    expect(res.json().id).toBe('REQ-001005');
  });

  it('refuses to import twice', async () => {
    await expect(cli(['--apply'])).rejects.toMatchObject({ stderr: expect.stringMatching(/fresh database/) });
  });
});
