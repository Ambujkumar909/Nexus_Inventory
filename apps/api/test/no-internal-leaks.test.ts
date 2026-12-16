// Forces failures (bad input, the database going away, unexpected exceptions,
// a refusing mail server) and checks that nothing internal reaches a person:
// no stack traces, SQL, database or library names, error class names, file
// paths, internal IDs or developer wording. Details go to the server log only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { buildApp } from '../src/app';
import { createDb, createPool } from '../src/db/database';
import { drainOutbox, enqueueEmail } from '../src/modules/notifications/outbox';
import type { Mailer } from '../src/modules/notifications/mailer';
import { addAsset, client, deliverEmails, setup, signInRoot, submitRequest, type Call, type TestEnv } from './helpers';

const LEAKS: [string, RegExp][] = [
  ['stack trace', /\bat [\w.<>]+ \(|\.(ts|js|mjs|cjs):\d+/],
  ['file path', /node_modules|\/(app|home|src|usr|opt|tmp)\//],
  ['SQL', /\b(select|insert into|update \w+ set|delete from)\b|syntax error|relation "|column "|violates|duplicate key|constraint\b/i],
  ['exception name', /\b(TypeError|ReferenceError|RangeError|SyntaxError|ZodError|DatabaseError|AggregateError)\b|\bError:/],
  ['error code', /FST_ERR|\bE(CONN\w*|AUTH|NOTFOUND|TIMEDOUT|PIPE|ENVELOPE)\b|\b(57P0\d|23505|23514|42P01|42601)\b/],
  ['library name', /\b(postgres|postgresql|pg|kysely|zod|fastify|nodemailer|nexus_app|undefined)\b/i],
  ['developer wording', /Invalid input|expected (string|number|object|array)|received (undefined|null|number|string)|Unrecognized key/i],
  ['internal ID', /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i],
];

/** Everything a person could read in an error body: the message and each field message. */
function readable(body: string): string {
  try {
    const j = JSON.parse(body) as { message?: unknown; details?: unknown };
    const parts = [String(j.message ?? '')];
    if (Array.isArray(j.details)) for (const d of j.details as { message?: unknown }[]) parts.push(String(d.message ?? ''));
    return parts.join('\n');
  } catch {
    return body;
  }
}

function expectClean(text: string, where: string) {
  for (const [kind, re] of LEAKS) expect(re.test(text), `${kind} in ${where}: ${text}`).toBe(false);
}

function expectPlainError(res: { statusCode: number; body: string; headers: Record<string, unknown> }, where: string) {
  expect(res.statusCode, `${where}: ${res.body}`).toBeGreaterThanOrEqual(400);
  expect(String(res.headers['content-type'] ?? '')).toContain('application/json');
  const j = JSON.parse(res.body) as { message?: string };
  expect(typeof j.message, where).toBe('string');
  expect(j.message!.length, where).toBeGreaterThan(5);
  expect(j.message!.length, where).toBeLessThan(200);
  expect(/^[A-Z]/.test(j.message!), `${where}: ${j.message}`).toBe(true);
  expectClean(readable(res.body), where);
}

let env: TestEnv;
let root: Call;

beforeAll(async () => {
  env = await setup();
  root = await signInRoot(env);
}, 60_000);
afterAll(() => env.close());

describe('bad input never shows developer text', () => {
  const junk: unknown[] = [
    {},
    { employeeId: 42 },
    { employeeId: null, name: [], email: {} },
    { employeeId: 'x'.repeat(5000), name: 'A', email: 'not-an-email', type: 'NOPE', category: 'Spaceship' },
    { employeeId: "'; DROP TABLE assets; --", name: '<script>alert(1)</script>', email: 'a@b.test', type: 'PERMANENT', category: 'Laptop', reason: 'x\u0000y' },
    { unexpected: true, __proto__: { admin: true } },
    [],
    'just a string',
  ];
  const routes: [string, string][] = [
    ['POST', '/api/public/requests'],
    ['POST', '/api/public/track'],
    ['POST', '/api/public/employee/sign-in-link'],
    ['POST', '/api/public/employee/session'],
    ['POST', '/api/auth/sign-in'],
    ['POST', '/api/auth/sign-up'],
    ['POST', '/api/auth/password-reset/request'],
    ['POST', '/api/auth/password-reset/confirm'],
    ['POST', '/api/assets'],
    ['POST', '/api/assets/import'],
    ['POST', '/api/employees'],
    ['POST', '/api/employees/import'],
    ['POST', '/api/offboardings'],
    ['POST', '/api/bulk/approve'],
    ['POST', '/api/bulk/assign'],
    ['POST', '/api/bulk/return'],
    ['POST', '/api/bulk/scrap'],
    ['POST', '/api/requests/REQ-000001/reject'],
    ['POST', '/api/requests/REQ-000001/assign'],
    ['POST', '/api/requests/not-an-id/approve'],
    ['PATCH', '/api/assets/not-a-uuid'],
    ['POST', '/api/assets/00000000-0000-0000-0000-000000000000/scrap'],
    ['GET', '/api/assets?page=-1&pageSize=99999&status=WHATEVER&sort=drop'],
    ['GET', '/api/reports/requests?from=yesterday&to=13-13-2020'],
    ['GET', '/api/audit?pageSize=abc'],
  ];
  it('every route answers junk with a plain message', async () => {
    let checked = 0;
    for (const [method, url] of routes) {
      for (const body of method === 'GET' ? [undefined] : junk) {
        const res = await root(method as 'POST', url, body);
        if (res.statusCode < 400) continue;
        expectPlainError(res, `${method} ${url} ${JSON.stringify(body)?.slice(0, 60)}`);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(100);
  });

  it('broken JSON, the wrong content type, an oversized body and an unknown address', async () => {
    const send = (opts: InjectOptions) => env.app.inject(opts);
    const headers = { 'x-requested-with': 'nexus' };
    const cases = [
      await send({ method: 'POST', url: '/api/public/requests', headers: { ...headers, 'content-type': 'application/json' }, payload: '{"employeeId": "KS-1",' }),
      await send({ method: 'POST', url: '/api/public/requests', headers: { ...headers, 'content-type': 'application/json' }, payload: '' }),
      await send({ method: 'POST', url: '/api/public/requests', headers: { ...headers, 'content-type': 'text/xml' }, payload: '<a/>' }),
      await send({ method: 'POST', url: '/api/public/requests', headers: { ...headers, 'content-type': 'application/json' }, payload: JSON.stringify({ reason: 'x'.repeat(3 * 1024 * 1024) }) }),
      await send({ method: 'GET', url: '/api/does-not-exist' }),
      await send({ method: 'DELETE', url: '/api/assets' }),
      await send({ method: 'POST', url: '/api/public/requests', payload: {} }), // no CSRF header
    ];
    for (const res of cases) expectPlainError(res, `${res.statusCode}`);
  });

  it('field messages use plain names people know', async () => {
    const res = await client(env.app)('POST', '/api/public/requests', { type: 'PERMANENT' });
    const j = res.json() as { message: string; details: { path: string; message: string }[] };
    expect(j.message).toMatch(/is required\.?$/);
    const byPath = Object.fromEntries(j.details.map((d) => [d.path, d.message]));
    expect(byPath.employeeId).toMatch(/^Employee ID/);
  });
});

describe('unexpected failures inside the server', () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp({ config: env.config, db: env.db, logger: false });
    const pgError = (code: string, message: string, extra: Record<string, unknown> = {}) =>
      Object.assign(new Error(message), { code, severity: 'ERROR', ...extra });
    app.get('/test/crash', async () => {
      // Simulated programming error with a real-looking stack.
      const obj: { a?: { id: string } } = {};
      return obj.a!.id;
    });
    app.get('/test/sql', async () => {
      throw pgError('42601', 'syntax error at or near "SELECT" in SELECT * FROM asset_requests WHERE id = $1');
    });
    app.get('/test/missing-table', async () => {
      throw pgError('42P01', 'relation "assets_v2" does not exist');
    });
    app.get('/test/check', async () => {
      throw pgError('23514', 'new row for relation "assets" violates check constraint "assets_status_check"', { constraint: 'assets_status_check', table: 'assets' });
    });
    app.get('/test/unique', async () => {
      throw pgError('23505', 'duplicate key value violates unique constraint "some_new_index"', { constraint: 'some_new_index', detail: 'Key (email)=(a@b.test) already exists.' });
    });
    app.get('/test/timeout', async () => {
      throw pgError('57014', 'canceling statement due to statement timeout');
    });
    app.get('/test/thrown-string', async () => {
      throw 'raw string from a library at /app/node_modules/x/index.js:10';
    });
    app.get('/test/fastify-error', async () => {
      throw Object.assign(new Error('FST_ERR_SOMETHING: body/name must be string'), { statusCode: 400, code: 'FST_ERR_VALIDATION' });
    });
    await app.ready();
  });
  afterAll(() => app.close());

  for (const path of ['/test/crash', '/test/sql', '/test/missing-table', '/test/check', '/test/unique', '/test/timeout', '/test/thrown-string', '/test/fastify-error']) {
    it(`${path} answers with a plain message`, async () => {
      const res = await app.inject({ method: 'GET', url: path });
      expectPlainError(res, path);
      expect(res.body).not.toMatch(/stack/i);
    });
  }
});

describe('the database going away', () => {
  it('answers 503 with a plain message, then works again once it is back', async () => {
    const deadPool = createPool('postgres://nexus_app:x@127.0.0.1:1/nexus', { max: 1, connectTimeoutMs: 500, onIdleError: () => {} });
    const deadDb = createDb(deadPool);
    const app = await buildApp({ config: env.config, db: deadDb, logger: false });
    await app.ready();
    try {
      const calls = [
        await app.inject({ method: 'POST', url: '/api/auth/sign-in', headers: { 'x-requested-with': 'nexus' }, payload: { email: 'root@nexus.test', password: 'root-password-123' } }),
        await app.inject({ method: 'POST', url: '/api/public/requests', headers: { 'x-requested-with': 'nexus' }, payload: { employeeId: 'E1', name: 'A B', email: 'a@b.test', type: 'PERMANENT', category: 'Laptop', reason: 'Need a laptop for the new project' } }),
        await app.inject({ method: 'POST', url: '/api/public/track', headers: { 'x-requested-with': 'nexus' }, payload: { requestId: 'REQ-000001', employeeId: 'E1' } }),
      ];
      for (const res of calls) {
        expectPlainError(res, `database down ${res.statusCode}`);
        expect(res.statusCode).toBe(503);
      }
    } finally {
      await app.close();
      await deadDb.destroy();
    }
    // The real app is unaffected.
    expect((await root('GET', '/api/assets')).statusCode).toBe(200);
  });
});

describe('emails', () => {
  it('a refusing mail server shows staff a plain reason, not its own error text', async () => {
    await enqueueEmail(env.db, { kind: 'test', to: 'leak@corp.test', subject: 'Hello', body: 'Body' });
    const logged: unknown[] = [];
    const refusing: Mailer = {
      name: 'refusing',
      send: async () => {
        throw Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:587 at Socket._onConnect (/app/node_modules/nodemailer/lib/smtp.js:12:3)'), { code: 'ECONNECTION' });
      },
    };
    await drainOutbox(env.db, refusing, 10, undefined, { onSendError: (err) => logged.push(err) });
    expect(logged).toHaveLength(1);
    const list = (await root('GET', '/api/emails')).json() as { items: { to_address: string; last_error: string | null }[] };
    const row = list.items.find((m) => m.to_address === 'leak@corp.test')!;
    expect(row.last_error).toBe('The mail server could not be reached.');
    expectClean(row.last_error!, 'Emails screen');
  });

  it('emails people get carry no internal IDs, paths or developer text', async () => {
    const asset = await addAsset(root);
    const r = await submitRequest(env);
    await root('POST', `/api/requests/${r.id}/approve`, {});
    await root('POST', `/api/requests/${r.id}/assign`, { assetId: asset.id });
    await root('POST', `/api/requests/${r.id}/return`, {});
    const r2 = await submitRequest(env);
    await root('POST', `/api/requests/${r2.id}/reject`, {});
    await client(env.app)('POST', '/api/auth/password-reset/request', { email: 'root@nexus.test' });
    const mails = await deliverEmails(env);
    expect(mails.length).toBeGreaterThanOrEqual(5);
    for (const m of mails) {
      expectClean(m.subject, `subject of ${m.subject}`);
      // A sign-in or reset link carries a one-time secret; check the rest of the text.
      expectClean(m.text.replace(/https?:\/\/\S+/g, '<link>'), `email "${m.subject}"`);
      expect(m.text).not.toMatch(/\bnull\b|\bNaN\b|\[object Object\]|\{\{|\}\}/);
    }
  });
});

describe('audit log', () => {
  it('names each record the way people know it, never by internal ID', async () => {
    const asset = await addAsset(root);
    const r = await submitRequest(env);
    await root('POST', `/api/requests/${r.id}/approve`, {});
    await root('POST', '/api/employees', { employeeId: 'AU-1', name: 'Audit Person', email: 'audit.person@corp.test' });
    const { items } = (await root('GET', '/api/audit?pageSize=100')).json() as { items: { entity_type: string; record_label: string | null }[] };
    const label = (type: string) => items.find((i) => i.entity_type === type)?.record_label;
    expect(label('assets')).toBe(asset.service_id);
    expect(label('asset_requests')).toBe(r.id);
    expect(label('employees')).toBe('Audit Person (AU-1)');
    for (const i of items) if (i.record_label) expectClean(i.record_label, 'audit record name');
  });
});
