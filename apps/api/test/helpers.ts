import { randomBytes } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import pg from 'pg';
import { buildApp } from '../src/app';
import { loadConfig, type Config } from '../src/config';
import { createDb, createPool, type Db } from '../src/db/database';
import { migrate } from '../src/db/migrator';
import { upsertRoot } from '../src/modules/identity';

export const ADMIN_URL = process.env.TEST_DATABASE_URL ?? 'postgres://nexus:nexus@localhost:5432/postgres';

export interface TestEnv {
  app: FastifyInstance;
  db: Db;
  pool: pg.Pool;
  config: Config;
  url: string;
  close: () => Promise<void>;
}

export async function createTestDatabase(): Promise<{ url: string; drop: () => Promise<void> }> {
  const name = `nexus_test_${randomBytes(4).toString('hex')}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    drop: async () => {
      const c = new pg.Client({ connectionString: ADMIN_URL });
      await c.connect();
      await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await c.end();
    },
  };
}

export async function setup(overrides: Record<string, string> = {}): Promise<TestEnv> {
  const { url, drop } = await createTestDatabase();
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: url,
    RATE_LIMIT_ENABLED: 'false',
    LOG_LEVEL: 'silent',
    ...overrides,
  });
  const pool = createPool(url, {
    max: config.DB_POOL_MAX,
    statementTimeoutMs: config.DB_STATEMENT_TIMEOUT_MS,
    connectTimeoutMs: config.DB_CONNECT_TIMEOUT_MS,
    onIdleError: () => {},
  });
  await migrate(pool);
  const db = createDb(pool);
  const app = await buildApp({ config, db, logger: false });
  await app.ready();
  return {
    app,
    db,
    pool,
    config,
    url,
    close: async () => {
      await app.close();
      await db.destroy();
      await drop();
    },
  };
}

export type Call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) => Promise<LightMyRequestResponse>;

/** Calls the API like the browser does: with the CSRF header and the session cookie, if any. */
export function client(app: FastifyInstance, cookie?: string): Call {
  return (method, url, body) =>
    app.inject({
      method,
      url,
      payload: body as never,
      headers: {
        'x-requested-with': 'nexus',
        ...(cookie ? { cookie } : {}),
      },
    });
}

export function sessionCookie(res: LightMyRequestResponse): string {
  const c = res.cookies.find((x) => x.name === 'nexus_session');
  if (!c) throw new Error(`No session cookie (status ${res.statusCode}: ${res.body})`);
  return `nexus_session=${c.value}`;
}

export const ROOT = { email: 'root@nexus.test', password: 'root-password-123', name: 'Rita Root', employeeId: 'R001' };

export async function signInRoot(env: TestEnv): Promise<Call> {
  await upsertRoot(env.db, ROOT);
  const res = await client(env.app)('POST', '/api/auth/sign-in', { email: ROOT.email, password: ROOT.password });
  return client(env.app, sessionCookie(res));
}

let counter = 0;
/** Creates an approved Admin through the real sign-up and approval flow, and signs them in. */
export async function signInAdmin(env: TestEnv, root: Call, name = 'Adam Admin'): Promise<{ call: Call; id: string; email: string }> {
  counter += 1;
  const email = `admin${counter}@nexus.test`;
  const password = 'admin-password-123';
  const signUp = await client(env.app)('POST', '/api/auth/sign-up', {
    name,
    employeeId: `A${counter}`,
    email,
    mobileNumber: '+91 98765 43210',
    password,
  });
  if (signUp.statusCode !== 201) throw new Error(signUp.body);
  const users = (await root('GET', '/api/users')).json().users as { id: string; email: string }[];
  const id = users.find((u) => u.email === email)!.id;
  await root('PATCH', `/api/users/${id}/approval`, { approved: true });
  const res = await client(env.app)('POST', '/api/auth/sign-in', { email, password });
  return { call: client(env.app, sessionCookie(res)), id, email };
}

let assetCounter = 0;
export async function addAsset(root: Call, category = 'Laptop', extra: Record<string, unknown> = {}) {
  assetCounter += 1;
  const res = await root('POST', '/api/assets', {
    brand: 'Dell',
    model: 'Latitude 5440',
    category,
    serialNumber: `SN-${assetCounter}-${randomBytes(2).toString('hex')}`,
    serviceId: `TAG-${assetCounter}-${randomBytes(2).toString('hex')}`,
    specs: 'i5 / 16GB',
    purchaseDate: '2024-03-31',
    ...extra,
  });
  if (res.statusCode !== 201) throw new Error(res.body);
  return res.json().asset as { id: string; serial_number: string; service_id: string; status: string };
}

let employeeCounter = 0;
export async function submitRequest(env: TestEnv, body: Record<string, unknown> = {}) {
  employeeCounter += 1;
  const res = await client(env.app)('POST', '/api/public/requests', {
    employeeId: `EMP${employeeCounter}`,
    name: 'Esha Employee',
    email: `e${employeeCounter}@corp.test`,
    type: 'PERMANENT',
    category: 'Laptop',
    reason: 'New joiner needs a laptop',
    ...body,
  });
  if (res.statusCode !== 201) throw new Error(res.body);
  return res.json() as { id: string; status: string };
}
