import { randomBytes } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import pg from 'pg';
import { buildApp } from '../src/app';
import { loadConfig, type Config } from '../src/config';
import { createDb, createPool, type Db } from '../src/db/database';
import { migrate } from '../src/db/migrator';
import { upsertRoot } from '../src/modules/identity';
import { drainOutbox, memoryMailer } from '../src/modules/notifications';

export const ADMIN_URL = process.env.TEST_DATABASE_URL ?? 'postgres://nexus:nexus@localhost:5432/postgres';

export interface TestEnv {
  app: FastifyInstance;
  db: Db;
  pool: pg.Pool;
  /** The database owner, for test setup the API itself may not do (seeding the audit log, TRUNCATE, …). */
  owner: pg.Pool;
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

export const APP_ROLE_PASSWORD = 'nexus-app-test-only';

/** The same database, signed in as the API's own role. */
export function appUrl(url: string): string {
  const u = new URL(url);
  u.username = 'nexus_app';
  u.password = APP_ROLE_PASSWORD;
  return u.toString();
}

let appRoleReady: Promise<void> | undefined;
/** Gives nexus_app a password once per run (the role is shared by every test database). */
function appRoleCanSignIn(): Promise<void> {
  appRoleReady ??= (async () => {
    for (let attempt = 1; ; attempt++) {
      const c = new pg.Client({ connectionString: ADMIN_URL });
      await c.connect();
      try {
        await c.query(`ALTER ROLE nexus_app WITH LOGIN PASSWORD '${APP_ROLE_PASSWORD}'`);
        return;
      } catch (err) {
        // Test runs in parallel processes can change the role at the same moment.
        if (attempt >= 5) throw err;
        await new Promise((r) => setTimeout(r, 50 * attempt));
      } finally {
        await c.end();
      }
    }
  })();
  return appRoleReady;
}

export async function setup(overrides: Record<string, string> = {}): Promise<TestEnv> {
  const { url, drop } = await createTestDatabase();
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: appUrl(url),
    RATE_LIMIT_ENABLED: 'false',
    LOG_LEVEL: 'silent',
    ...overrides,
  });
  // Migrations run as the owner, like the migrate service; the API then signs
  // in as nexus_app, the role that can't change the audit log (migration 0015).
  const owner = createPool(url, { max: 2, onIdleError: () => {} });
  await migrate(owner);
  await appRoleCanSignIn();
  const pool = createPool(appUrl(url), {
    max: config.DB_POOL_MAX,
    statementTimeoutMs: config.DB_STATEMENT_TIMEOUT_MS,
    connectTimeoutMs: config.DB_CONNECT_TIMEOUT_MS,
    onIdleError: () => {},
  });
  const db = createDb(pool);
  const app = await buildApp({ config, db, logger: false });
  await app.ready();
  return {
    app,
    db,
    pool,
    owner,
    config,
    url,
    close: async () => {
      await app.close();
      await db.destroy();
      await owner.end();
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
  const password = 'Tidy-Lantern-4821';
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

// ---- Email and employees


/** Sends whatever is queued to an in-memory mailbox and returns the new emails. */
export async function deliverEmails(env: TestEnv) {
  const box = memoryMailer();
  await drainOutbox(env.db, box, 1000);
  return box.sent;
}

/** The secret from a sign-in or reset link in an email body. */
export function linkToken(body: string): string {
  const m = /token=([A-Za-z0-9_-]+)/.exec(body);
  if (!m) throw new Error(`No link in: ${body}`);
  return m[1]!;
}

export function employeeCookie(res: LightMyRequestResponse): string {
  const c = res.cookies.find((x) => x.name === 'nexus_employee');
  if (!c) throw new Error(`No employee cookie (status ${res.statusCode}: ${res.body})`);
  return `nexus_employee=${c.value}`;
}

let directoryCounter = 0;
/** Adds a person to the directory (as Root) and signs them in with an emailed link. */
export async function signInEmployee(env: TestEnv, root: Call, overrides: { employeeId?: string; name?: string; email?: string } = {}) {
  directoryCounter += 1;
  const person = {
    employeeId: overrides.employeeId ?? `D${directoryCounter}-${randomBytes(2).toString('hex')}`,
    name: overrides.name ?? 'Esha Employee',
    email: overrides.email ?? `person${directoryCounter}.${randomBytes(2).toString('hex')}@corp.test`,
  };
  const created = await root('POST', '/api/employees', person);
  if (created.statusCode !== 201) throw new Error(created.body);
  await deliverEmails(env); // anything older
  const ask = await client(env.app)('POST', '/api/public/employee/sign-in-link', { email: person.email });
  if (ask.statusCode !== 202) throw new Error(ask.body);
  const mail = (await deliverEmails(env)).find((m) => m.to === person.email);
  if (!mail) throw new Error('No sign-in email');
  const res = await client(env.app)('POST', '/api/public/employee/session', { token: linkToken(mail.text) });
  const cookie = employeeCookie(res);
  return { call: client(env.app, cookie), cookie, ...person, id: created.json().employee.id as string };
}

// ---- Data rules

const RULES_SQL = new URL('../../../load/invariants.sql', import.meta.url);
let rulesSql: string | undefined;

/**
 * Runs the data rules in load/invariants.sql (the same file checked after
 * every load test) and returns the ones that are broken, with their counts.
 */
export async function brokenRules(env: Pick<TestEnv, 'pool'>): Promise<{ problem: string; n: number }[]> {
  if (!rulesSql) {
    const { readFile } = await import('node:fs/promises');
    rulesSql = (await readFile(RULES_SQL, 'utf8'))
      .split('\n')
      .filter((l) => !l.trimStart().startsWith('--'))
      .join('\n')
      .trim()
      .replace(/;\s*$/, '');
  }
  const { rows } = await env.pool.query<{ problem: string; n: string }>(rulesSql);
  return rows.filter((r) => Number(r.n) > 0).map((r) => ({ problem: r.problem, n: Number(r.n) }));
}
