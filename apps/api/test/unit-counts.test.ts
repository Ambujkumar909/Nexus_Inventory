/**
 * Unit counts are kept by database triggers (migration 0007) instead of being
 * recounted on every view. These tests hold the kept counts against a real
 * recount after random changes, concurrent changes, rollbacks, folding and
 * bulk statements, so the shortcut can never show a wrong number.
 */
import { copyFile, mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, createPool } from '../src/db/database';
import { defaultMigrationsDir, migrate } from '../src/db/migrator';
import { countAssets, foldAssetCounts } from '../src/modules/assets/repository';
import { createTestDatabase, setup, type TestEnv } from './helpers';

const CATEGORIES = ['Laptop', 'Mouse', 'Monitor'] as const;
const STATUSES = ['AVAILABLE', 'MAINTENANCE'] as const;
const BRANDS = ['Dell', 'HP', 'Lenovo'] as const;
const DATES = [null, '2023-01-15', '2023-01-30', '2024-06-01'] as const;

type Count = { category: string; status: string; brand: string; month: string | null; count: number };
const key = (c: Count) => `${c.category}|${c.status}|${c.brand}|${c.month}`;
const sorted = (rows: Count[]) => [...rows].sort((a, b) => key(a).localeCompare(key(b)));

async function recount(pool: pg.Pool): Promise<Count[]> {
  const { rows } = await pool.query<{ category: string; status: string; brand: string; month: string | null; n: string }>(
    `SELECT category, status, brand, to_char(date_trunc('month', purchase_date), 'YYYY-MM') AS month, count(*) AS n
     FROM assets GROUP BY 1, 2, 3, 4`,
  );
  return sorted(rows.map((r) => ({ category: r.category, status: r.status, brand: r.brand, month: r.month, count: Number(r.n) })));
}

let serial = 0;
async function insertUnits(pool: pg.Pool | pg.PoolClient, n: number, category: string, brand: string, date: string | null) {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) ids.push(`U${++serial}-${Math.random().toString(36).slice(2, 8)}`);
  await pool.query(
    `INSERT INTO assets (brand, model, category, serial_number, service_id, purchase_date)
     SELECT $1, 'M', $2, s, 'T-' || s, $3::date FROM unnest($4::text[]) AS s`,
    [brand, category, date, ids],
  );
}

describe('unit counts kept by the database', () => {
  let env: TestEnv;
  const kept = async () => sorted(await countAssets(env.db));

  beforeAll(async () => {
    env = await setup();
  });
  afterAll(async () => {
    await env.close();
  });

  it('match a full recount after any mix of inserts, edits, deletes and folds', async () => {
    const op = fc.oneof(
      fc.record({ kind: fc.constant('insert' as const), n: fc.integer({ min: 1, max: 4 }), c: fc.constantFrom(...CATEGORIES), b: fc.constantFrom(...BRANDS), d: fc.constantFrom(...DATES) }),
      fc.record({ kind: fc.constant('status' as const), s: fc.constantFrom(...STATUSES), pick: fc.integer({ min: 0, max: 9 }) }),
      fc.record({ kind: fc.constant('edit' as const), c: fc.constantFrom(...CATEGORIES), b: fc.constantFrom(...BRANDS), d: fc.constantFrom(...DATES), pick: fc.integer({ min: 0, max: 9 }) }),
      fc.record({ kind: fc.constant('model-only' as const) }),
      fc.record({ kind: fc.constant('delete' as const), pick: fc.integer({ min: 0, max: 9 }) }),
      fc.record({ kind: fc.constant('fold' as const) }),
    );
    await fc.assert(
      fc.asyncProperty(fc.array(op, { minLength: 1, maxLength: 25 }), async (ops) => {
        for (const o of ops) {
          if (o.kind === 'insert') await insertUnits(env.pool, o.n, o.c, o.b, o.d);
          else if (o.kind === 'status') await env.pool.query(`UPDATE assets SET status = $1 WHERE id IN (SELECT id FROM assets WHERE status <> 'ASSIGNED' ORDER BY serial_number OFFSET $2 LIMIT 3)`, [o.s, o.pick]);
          else if (o.kind === 'edit') await env.pool.query(`UPDATE assets SET category = $1, brand = $2, purchase_date = $3 WHERE id IN (SELECT id FROM assets ORDER BY serial_number OFFSET $4 LIMIT 2)`, [o.c, o.b, o.d, o.pick]);
          else if (o.kind === 'model-only') await env.pool.query(`UPDATE assets SET model = model || 'x'`);
          else if (o.kind === 'delete') await env.pool.query(`DELETE FROM assets WHERE id IN (SELECT id FROM assets ORDER BY serial_number OFFSET $1 LIMIT 2)`, [o.pick]);
          else await foldAssetCounts(env.db);
        }
        expect(await kept()).toEqual(await recount(env.pool));
      }),
      { numRuns: 40 },
    );
  });

  it('an edit that changes no counted field adds no pending change', async () => {
    await insertUnits(env.pool, 3, 'Laptop', 'Dell', null);
    await foldAssetCounts(env.db);
    await env.pool.query(`UPDATE assets SET model = 'renamed', specs = 'x'`);
    const { rows } = await env.pool.query('SELECT count(*)::int AS n FROM asset_count_deltas');
    expect(rows[0].n).toBe(0);
  });

  it('a rolled-back change leaves the counts as they were', async () => {
    const before = await kept();
    const c = await env.pool.connect();
    try {
      await c.query('BEGIN');
      await insertUnits(c, 5, 'Monitor', 'HP', '2024-06-01');
      await c.query(`UPDATE assets SET status = 'MAINTENANCE'`);
      await c.query('ROLLBACK');
    } finally {
      c.release();
    }
    expect(await kept()).toEqual(before);
  });

  it('stays exact when 40 transactions move units between the same groups in opposite orders, with folds running', async () => {
    await env.pool.query('DELETE FROM assets');
    await insertUnits(env.pool, 40, 'Laptop', 'Dell', '2023-01-15');
    await insertUnits(env.pool, 40, 'Laptop', 'HP', '2023-01-15');
    const ids = (await env.pool.query<{ id: string; brand: string }>('SELECT id, brand FROM assets ORDER BY serial_number')).rows;
    const dell = ids.filter((r) => r.brand === 'Dell').map((r) => r.id);
    const hp = ids.filter((r) => r.brand === 'HP').map((r) => r.id);

    const move = async (i: number) => {
      const c = await env.pool.connect();
      try {
        await c.query('BEGIN');
        // Half the transactions touch Dell first, half touch HP first.
        const [a, b] = i % 2 ? [dell[i], hp[i]] : [hp[i], dell[i]];
        await c.query(`UPDATE assets SET status = 'MAINTENANCE' WHERE id = $1`, [a]);
        await new Promise((r) => setTimeout(r, 5));
        await c.query(`UPDATE assets SET brand = CASE brand WHEN 'Dell' THEN 'HP' ELSE 'Dell' END WHERE id = $1`, [b]);
        await c.query('COMMIT');
      } catch (err) {
        await c.query('ROLLBACK');
        throw err;
      } finally {
        c.release();
      }
    };
    const folds = Array.from({ length: 10 }, async (_, i) => {
      await new Promise((r) => setTimeout(r, i * 4));
      return foldAssetCounts(env.db);
    });
    await Promise.all([...Array.from({ length: 40 }, (_, i) => move(i)), ...folds]);
    expect(await kept()).toEqual(await recount(env.pool));
    await foldAssetCounts(env.db);
    expect(await kept()).toEqual(await recount(env.pool));
  }, 30_000);

  it('only one fold runs at a time, and folding leaves nothing pending', async () => {
    await insertUnits(env.pool, 10, 'Mouse', 'Lenovo', null);
    const results = await Promise.all(Array.from({ length: 8 }, () => foldAssetCounts(env.db)));
    expect(results.filter(Boolean).length).toBeGreaterThanOrEqual(1);
    await foldAssetCounts(env.db);
    const { rows } = await env.pool.query('SELECT count(*)::int AS n FROM asset_count_deltas');
    expect(rows[0].n).toBe(0);
    const zero = await env.pool.query('SELECT count(*)::int AS n FROM asset_counts WHERE n <= 0');
    expect(zero.rows[0].n).toBe(0);
    expect(await kept()).toEqual(await recount(env.pool));
  });

  it('a bulk insert of 5,000 units in one statement is counted', async () => {
    await insertUnits(env.pool, 5_000, 'Monitor', 'Dell', '2024-06-01');
    expect(await kept()).toEqual(await recount(env.pool));
  });

  it('emptying the table clears the counts', async () => {
    await env.owner.query('TRUNCATE assets CASCADE');
    expect(await kept()).toEqual([]);
    await insertUnits(env.pool, 2, 'Laptop', 'HP', null);
    expect(await kept()).toEqual(await recount(env.pool));
  });
});

describe('upgrading a database that already has units', () => {
  it('counts the units that were there before the counts existed', async () => {
    const { url, drop } = await createTestDatabase();
    const pool = createPool(url, { max: 4, statementTimeoutMs: 30_000, connectTimeoutMs: 5_000, onIdleError: () => {} });
    const db = createDb(pool);
    try {
      const all = defaultMigrationsDir();
      const before = await mkdtemp(join(tmpdir(), 'nexus-migrations-'));
      for (const f of (await readdir(all)).filter((f) => /^\d{4}_.*\.sql$/.test(f) && f < '0007')) await copyFile(join(all, f), join(before, f));
      await migrate(pool, before);
      await insertUnits(pool, 30, 'Laptop', 'Dell', '2023-01-15');
      await insertUnits(pool, 7, 'Mouse', 'HP', null);
      await migrate(pool, all);
      expect(sorted(await countAssets(db))).toEqual(await recount(pool));
    } finally {
      await db.destroy();
      await drop();
    }
  });
});
