import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addAsset, client, sessionCookie, setup, signInAdmin, signInRoot, submitRequest, ROOT, type Call, type TestEnv } from './helpers';

/**
 * Attacks on every endpoint: no sign-in, the wrong role, missing CSRF header,
 * stolen or stale tokens, guessing tracking IDs, injection and mass assignment.
 */
let env: TestEnv;
let root: Call;
let admin: Call;
let adminInfo: { id: string; email: string };

beforeAll(async () => {
  env = await setup();
  root = await signInRoot(env);
  const a = await signInAdmin(env, root, 'Sam Security');
  admin = a.call;
  adminInfo = a;
});
afterAll(() => env.close());

const UUID = '00000000-0000-4000-8000-000000000000';
const fill = (url: string) => url.replace(/:id/g, UUID);
const raw = (method: string, url: string, headers: Record<string, string> = {}, payload?: unknown) =>
  env.app.inject({ method: method as 'GET', url, headers: { 'content-type': 'application/json', ...headers }, payload: payload === undefined ? undefined : JSON.stringify(payload) });

// The only routes anyone may call without signing in. A new route that is not
// guarded and not on this list fails the first test.
const PUBLIC = new Set([
  'GET /api/health',
  'POST /api/public/employee/sign-in',
  'POST /api/auth/sign-up',
  'POST /api/auth/sign-in',
  'POST /api/auth/sign-out',
  'POST /api/public/requests',
  'POST /api/public/track',
  'POST /api/auth/password-reset/request',
  'POST /api/auth/password-reset/confirm',
  'POST /api/public/employee/sign-in-link',
  'POST /api/public/employee/session',
  'POST /api/employee/sign-out',
]);

describe('every endpoint is guarded', () => {
  it('only the known public endpoints are open', () => {
    const open = env.app.routeAccess().filter((r) => r.access === 'public').map((r) => `${r.method} ${r.url}`);
    expect(new Set(open)).toEqual(PUBLIC);
    expect(env.app.routeAccess().length).toBeGreaterThan(30);
  });

  it('every other endpoint answers 401 without a session', async () => {
    const closed = env.app.routeAccess().filter((r) => r.access !== 'public');
    for (const r of closed) {
      const res = await raw(r.method, fill(r.url), { 'x-requested-with': 'nexus' }, r.method === 'GET' ? undefined : {});
      expect(res.statusCode, `${r.method} ${r.url}`).toBe(401);
    }
  });

  it('every Root-only endpoint answers 403 to an Admin', async () => {
    const rootOnly = env.app.routeAccess().filter((r) => r.access === 'root');
    expect(rootOnly.length).toBeGreaterThan(10);
    for (const r of rootOnly) {
      const res = await admin(r.method as 'GET', fill(r.url), r.method === 'GET' ? undefined : {});
      expect(res.statusCode, `${r.method} ${r.url}`).toBe(403);
    }
  });

  it('every write is refused without the CSRF header, even with a valid session', async () => {
    const signIn = await client(env.app)('POST', '/api/auth/sign-in', { email: ROOT.email, password: ROOT.password });
    const cookie = sessionCookie(signIn);
    const writes = env.app.routeAccess().filter((r) => r.method !== 'GET');
    for (const r of writes) {
      const res = await raw(r.method, fill(r.url), { cookie }, {});
      expect(res.statusCode, `${r.method} ${r.url}`).toBe(403);
      expect(res.json().error).toBe('CSRF');
    }
  });
});

describe('session tokens', () => {
  const me = (cookie: string) => raw('GET', '/api/auth/me', { cookie });

  it('forged, malformed and oversized tokens are refused', async () => {
    for (const token of ['x', 'a'.repeat(43), 'a'.repeat(5000), "' or 1=1 --", '%00', '../../etc/passwd']) {
      expect((await me(`nexus_session=${encodeURIComponent(token)}`)).statusCode, token.slice(0, 20)).toBe(401);
    }
  });

  it('a token stops working after sign-out', async () => {
    const res = await client(env.app)('POST', '/api/auth/sign-in', { email: ROOT.email, password: ROOT.password });
    const cookie = sessionCookie(res);
    expect((await me(cookie)).statusCode).toBe(200);
    await raw('POST', '/api/auth/sign-out', { cookie, 'x-requested-with': 'nexus' }, {});
    expect((await me(cookie)).statusCode).toBe(401);
  });

  it('a demoted Root loses Root powers on the very next request', async () => {
    const r2 = await signInAdmin(env, root, 'Temp Root');
    expect((await root('PATCH', `/api/users/${r2.id}/role`, { role: 'ROOT' })).statusCode).toBe(200);
    expect((await r2.call('GET', '/api/users')).statusCode).toBe(200);
    expect((await root('PATCH', `/api/users/${r2.id}/role`, { role: 'ADMIN' })).statusCode).toBe(200);
    expect((await r2.call('GET', '/api/users')).statusCode).toBe(403);
  });

  it('a removed user is signed out at once', async () => {
    const gone = await signInAdmin(env, root, 'Gone Soon');
    expect((await gone.call('GET', '/api/auth/me')).statusCode).toBe(200);
    expect((await root('DELETE', `/api/users/${gone.id}`)).statusCode).toBeLessThan(300);
    expect((await gone.call('GET', '/api/auth/me')).statusCode).toBe(401);
  });

  it('the session cookie is httpOnly, SameSite=Strict and never readable by scripts', async () => {
    const res = await client(env.app)('POST', '/api/auth/sign-in', { email: ROOT.email, password: ROOT.password });
    const set = String(res.headers['set-cookie']);
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/SameSite=Strict/i);
    expect(res.body).not.toContain(set.split(';')[0]!.split('=')[1]!);
  });

  it('the Secure flag is set when COOKIE_SECURE is on', async () => {
    const e = await setup({ COOKIE_SECURE: 'true' });
    try {
      const { upsertRoot } = await import('../src/modules/identity/service');
      await upsertRoot(e.db, { email: ROOT.email, name: ROOT.name, employeeId: ROOT.employeeId, password: ROOT.password });
      const res = await client(e.app)('POST', '/api/auth/sign-in', { email: ROOT.email, password: ROOT.password });
      expect(String(res.headers['set-cookie'])).toMatch(/Secure/);
    } finally {
      await e.close();
    }
  });

  it('a wrong email and a wrong password get the same answer', async () => {
    const a = await client(env.app)('POST', '/api/auth/sign-in', { email: 'nobody@nexus.test', password: 'whatever-123' });
    const b = await client(env.app)('POST', '/api/auth/sign-in', { email: ROOT.email, password: 'wrong-password-1' });
    expect(a.statusCode).toBe(401);
    expect(b.statusCode).toBe(401);
    expect(a.json()).toEqual(b.json());
  });

  it('a pending account is told it is pending only after the right password', async () => {
    const email = 'pending.sec@nexus.test';
    await client(env.app)('POST', '/api/auth/sign-up', { name: 'Pat Pending', employeeId: 'PS1', email, mobileNumber: '+91 98765 43210', password: 'Copper-Fern-9024' });
    expect((await client(env.app)('POST', '/api/auth/sign-in', { email, password: 'wrong-pass-123' })).statusCode).toBe(401);
    expect((await client(env.app)('POST', '/api/auth/sign-in', { email, password: 'Copper-Fern-9024' })).statusCode).toBe(403);
  });
});

describe('mass assignment and privilege escalation', () => {
  it('sign-up ignores role and approval fields', async () => {
    const email = 'sneaky@nexus.test';
    const res = await client(env.app)('POST', '/api/auth/sign-up', {
      name: 'Sneaky', employeeId: 'SN1', email, mobileNumber: '+91 98765 43210', password: 'Amber-Quill-6602',
      role: 'ROOT', is_approved: true, isApproved: true, approved: true,
    });
    expect(res.statusCode).toBe(201);
    const users = (await root('GET', '/api/users')).json().users as { email: string; role: string; is_approved: boolean }[];
    const u = users.find((x) => x.email === email)!;
    expect(u.role).toBe('ADMIN');
    expect(u.is_approved).toBe(false);
  });

  it('an Admin cannot promote, approve or remove anyone, including themselves', async () => {
    expect((await admin('PATCH', `/api/users/${adminInfo.id}/role`, { role: 'ROOT' })).statusCode).toBe(403);
    expect((await admin('PATCH', `/api/users/${adminInfo.id}/approval`, { approved: true })).statusCode).toBe(403);
    expect((await admin('DELETE', `/api/users/${adminInfo.id}`)).statusCode).toBe(403);
  });

  it('a Root cannot change their own access', async () => {
    const meRes = await root('GET', '/api/auth/me');
    const myId = meRes.json().user.id as string;
    expect((await root('PATCH', `/api/users/${myId}/role`, { role: 'ADMIN' })).statusCode).toBe(403);
  });

  it('the public form cannot set status, assignee or approver', async () => {
    const r = await submitRequest(env, { status: 'ASSIGNED', assigned_asset_id: UUID, approved_by_name: 'Hacker', id: 'REQ-999999' });
    expect(r.id).not.toBe('REQ-999999');
    const full = (await root('GET', `/api/reports/requests/${r.id}`)).json().request;
    expect(full.status).toBe('PENDING');
    expect(full.assigned_asset_id).toBeNull();
    expect(full.approved_by_name).toBeNull();
  });
});

describe('public tracking cannot be used to look people up', () => {
  it('a wrong employee ID and a made-up request ID get the identical answer', async () => {
    const r = await submitRequest(env, { employeeId: 'VICTIM1', name: 'Vera Victim' });
    const wrongPerson = await client(env.app)('POST', '/api/public/track', { requestId: r.id, employeeId: 'ATTACKER' });
    const noSuch = await client(env.app)('POST', '/api/public/track', { requestId: 'REQ-999998', employeeId: 'ATTACKER' });
    expect(wrongPerson.statusCode).toBe(404);
    expect(noSuch.statusCode).toBe(404);
    expect(wrongPerson.json()).toEqual(noSuch.json());
  });

  it('guessing request IDs is rate limited per address', async () => {
    const e = await setup({ RATE_LIMIT_ENABLED: 'true' });
    try {
      const codes: number[] = [];
      for (let i = 1; i <= 35; i++) {
        const res = await client(e.app)('POST', '/api/public/track', { requestId: `REQ-${String(i).padStart(6, '0')}`, employeeId: 'GUESS' });
        codes.push(res.statusCode);
      }
      expect(codes.filter((c) => c === 404)).toHaveLength(30);
      expect(codes.slice(30).every((c) => c === 429)).toBe(true);
    } finally {
      await e.close();
    }
  });

  it('sign-in attempts are rate limited per address', async () => {
    const e = await setup({ RATE_LIMIT_ENABLED: 'true' });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 12; i++) codes.push((await client(e.app)('POST', '/api/auth/sign-in', { email: ROOT.email, password: `guess-${i}-password` })).statusCode);
      expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
      expect(codes.slice(10).every((c) => c === 429)).toBe(true);
    } finally {
      await e.close();
    }
  });
});

describe('injection', () => {
  const PAYLOADS = [
    "' OR '1'='1",
    "'; DROP TABLE assets; --",
    '" OR 1=1 --',
    "1; select pg_sleep(5)",
    "%' OR 1=1 --",
    '\\',
    '%_%',
    '$1',
    '<script>alert(1)</script>',
    '=HYPERLINK("http://x")',
    '\u0000',
    '😀'.repeat(30),
    'a'.repeat(500),
  ];

  it('search and filter values are data, never SQL', async () => {
    const unit = await addAsset(root, 'Laptop', { brand: "O'Brien & Sons" });
    for (const p of PAYLOADS) {
      for (const url of [
        `/api/assets?q=${encodeURIComponent(p)}`,
        `/api/assets?brand=${encodeURIComponent(p)}&ram=${encodeURIComponent(p)}&cpu=${encodeURIComponent(p)}`,
        `/api/reports/requests?view=all&q=${encodeURIComponent(p)}`,
        `/api/reports/revisions?q=${encodeURIComponent(p)}`,
        `/api/reports/dashboard?tz=${encodeURIComponent(p)}`,
        `/api/assets?sort=${encodeURIComponent(p)}`,
        `/api/assets/facets?category=${encodeURIComponent(p)}`,
      ]) {
        const res = await root('GET', url);
        expect([200, 400], `${url} -> ${res.statusCode} ${res.body.slice(0, 120)}`).toContain(res.statusCode);
      }
    }
    // An apostrophe in a value is found by searching for it.
    const found = (await root('GET', `/api/assets?q=${encodeURIComponent("O'Brien")}`)).json();
    expect(found.items.map((a: { id: string }) => a.id)).toContain(unit.id);
    // The table is still there and intact.
    expect((await root('GET', `/api/assets/${unit.id}`)).statusCode).toBe(200);
  });

  it('a LIKE wildcard in a search matches only itself', async () => {
    await addAsset(root, 'Laptop', { model: 'Plain Model' });
    const res = await root('GET', `/api/assets?q=${encodeURIComponent('%')}`);
    expect(res.statusCode).toBe(200);
    expect(res.json().items).toHaveLength(0);
  });

  it('text fields store hostile input as plain text', async () => {
    for (const p of PAYLOADS.filter((x) => x.length <= 80 && !x.includes('\u0000'))) {
      const unit = await addAsset(root, 'Laptop', { brand: p.slice(0, 60) || 'x' });
      const back = (await root('GET', `/api/assets/${unit.id}`)).json().asset;
      expect(back.brand).toBe((p.slice(0, 60) || 'x').trim());
    }
  });

  it('a NUL byte in input is refused, not a database error', async () => {
    const res = await client(env.app)('POST', '/api/public/requests', {
      employeeId: 'NUL1', name: 'N\u0000ul', email: 'nul@corp.test', type: 'PERMANENT', category: 'Laptop', reason: 'Has a nul byte',
    });
    expect(res.statusCode).toBe(400);
  });

  it('path parameters that are not IDs are refused cleanly', async () => {
    for (const bad of ["1' or '1'='1", '../users', '%27', 'REQ-1;drop']) {
      for (const url of [`/api/assets/${encodeURIComponent(bad)}`, `/api/reports/requests/${encodeURIComponent(bad)}`]) {
        const res = await root('GET', url);
        expect([400, 404], `${url} -> ${res.statusCode}`).toContain(res.statusCode);
      }
    }
  });
});
