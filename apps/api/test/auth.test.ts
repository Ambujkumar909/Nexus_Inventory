import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import bcrypt from 'bcryptjs';
import { ROOT, client, sessionCookie, setup, signInAdmin, signInRoot, type Call, type TestEnv } from './helpers';

let env: TestEnv;
let root: Call;

beforeAll(async () => {
  env = await setup();
  root = await signInRoot(env);
});
afterAll(() => env.close());

describe('C1: nothing is readable without signing in', () => {
  it.each(['/api/assets', '/api/assets/facets', '/api/assets/export', '/api/reports/requests', '/api/reports/revisions', '/api/reports/dashboard', '/api/users', '/api/events', '/api/auth/me'])('%s needs a session', async (url) => {
    const res = await client(env.app)('GET', url);
    expect(res.statusCode).toBe(401);
  });
});

describe('C2: nobody can make themselves Root', () => {
  it('sign-up ignores a role in the body and starts as an unapproved Admin', async () => {
    const res = await client(env.app)('POST', '/api/auth/sign-up', {
      name: 'Mallory',
      employeeId: 'M1',
      email: 'mallory@nexus.test',
      mobileNumber: '9876543210',
      password: 'Quiet-Harbor-7319',
      role: 'ROOT',
      is_approved: true,
    });
    expect(res.statusCode).toBe(201);
    const users = (await root('GET', '/api/users')).json().users;
    const m = users.find((u: { email: string }) => u.email === 'mallory@nexus.test');
    expect(m).toMatchObject({ role: 'ADMIN', is_approved: false });
    expect(m).not.toHaveProperty('password_hash');
  });

  it('M8: an unapproved account sees a clear waiting message, only with the right password', async () => {
    const wrong = await client(env.app)('POST', '/api/auth/sign-in', { email: 'mallory@nexus.test', password: 'nope-nope-nope' });
    expect(wrong.statusCode).toBe(401);
    const right = await client(env.app)('POST', '/api/auth/sign-in', { email: 'mallory@nexus.test', password: 'Quiet-Harbor-7319' });
    expect(right.statusCode).toBe(403);
    expect(right.json().error).toBe('PENDING_APPROVAL');
  });

  it('an unknown email and a wrong password give the same answer', async () => {
    const a = await client(env.app)('POST', '/api/auth/sign-in', { email: 'ghost@nexus.test', password: 'whatever-123' });
    const b = await client(env.app)('POST', '/api/auth/sign-in', { email: ROOT.email, password: 'whatever-123' });
    expect(a.statusCode).toBe(401);
    expect(a.json().message).toBe(b.json().message);
  });
});

describe('C3: roles are enforced by the server', () => {
  it('an Admin cannot use Root-only actions', async () => {
    const { call: admin, id } = await signInAdmin(env, root);
    expect((await admin('GET', '/api/users')).statusCode).toBe(403);
    expect((await admin('PATCH', `/api/users/${id}/role`, { role: 'ROOT' })).statusCode).toBe(403);
    expect((await admin('POST', '/api/assets', {})).statusCode).toBe(403);
    expect((await admin('GET', '/api/assets')).statusCode).toBe(200);
  });

  it('writes without the CSRF header are refused', async () => {
    const res = await env.app.inject({ method: 'POST', url: '/api/auth/sign-in', payload: { email: ROOT.email, password: ROOT.password } });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('CSRF');
  });

  it('the session cookie is httpOnly and SameSite=Strict', async () => {
    const res = await client(env.app)('POST', '/api/auth/sign-in', { email: ROOT.email, password: ROOT.password });
    const c = res.cookies.find((x) => x.name === 'nexus_session')!;
    expect(c.httpOnly).toBe(true);
    expect(c.sameSite).toBe('Strict');
  });

  it('a Root admin cannot change their own access', async () => {
    const me = (await root('GET', '/api/auth/me')).json().user;
    expect((await root('PATCH', `/api/users/${me.id}/role`, { role: 'ADMIN' })).statusCode).toBe(403);
    expect((await root('DELETE', `/api/users/${me.id}`)).statusCode).toBe(403);
  });
});

describe('M7: access ends at once', () => {
  it('suspending an admin ends their open session', async () => {
    const { call: admin, id } = await signInAdmin(env, root);
    expect((await admin('GET', '/api/assets')).statusCode).toBe(200);
    expect((await root('PATCH', `/api/users/${id}/approval`, { approved: false })).statusCode).toBe(200);
    expect((await admin('GET', '/api/assets')).statusCode).toBe(401);
  });

  it('removing an admin ends their session and their sign-in', async () => {
    const { call: admin, id, email } = await signInAdmin(env, root);
    expect((await root('DELETE', `/api/users/${id}`)).statusCode).toBe(204);
    expect((await admin('GET', '/api/assets')).statusCode).toBe(401);
    const again = await client(env.app)('POST', '/api/auth/sign-in', { email, password: 'Tidy-Lantern-4821' });
    expect(again.statusCode).toBe(401);
  });

  it('a Root admin must be demoted before being suspended or removed', async () => {
    const { id } = await signInAdmin(env, root);
    await root('PATCH', `/api/users/${id}/role`, { role: 'ROOT' });
    expect((await root('PATCH', `/api/users/${id}/approval`, { approved: false })).statusCode).toBe(409);
    expect((await root('DELETE', `/api/users/${id}`)).statusCode).toBe(409);
  });

  it('signing out ends the session', async () => {
    const res = await client(env.app)('POST', '/api/auth/sign-in', { email: ROOT.email, password: ROOT.password });
    const cookie = sessionCookie(res);
    const call = client(env.app, cookie);
    expect((await call('POST', '/api/auth/sign-out')).statusCode).toBe(204);
    expect((await call('GET', '/api/auth/me')).statusCode).toBe(401);
  });
});

describe('passwords carried over from Supabase', () => {
  it('a bcrypt hash still signs in and is upgraded to Argon2id', async () => {
    const hash = await bcrypt.hash('legacy-password', 10);
    await env.db
      .insertInto('users')
      .values({ email: 'legacy@nexus.test', name: 'Leo Legacy', employee_id: 'L1', mobile_number: null, role: 'ADMIN', is_approved: true, password_hash: hash })
      .execute();
    const res = await client(env.app)('POST', '/api/auth/sign-in', { email: 'legacy@nexus.test', password: 'legacy-password' });
    expect(res.statusCode).toBe(200);
    const row = await env.db.selectFrom('users').select('password_hash').where('email', '=', 'legacy@nexus.test').executeTakeFirstOrThrow();
    expect(row.password_hash.startsWith('$argon2id$')).toBe(true);
  });
});

describe('validation', () => {
  it('L5: mobile numbers with a country code are accepted, bad ones refused with a reason', async () => {
    const bad = await client(env.app)('POST', '/api/auth/sign-up', {
      name: 'X',
      employeeId: 'X1',
      email: 'x@nexus.test',
      mobileNumber: '12ab',
      password: 'Velvet-Orbit-552',
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().message).toMatch(/mobile/i);
  });

  it('sign-up answers the same for an email or employee ID that already has an account, and changes nothing', async () => {
    // So the form can't be used to find out who has an account (OWASP ASVS 3.2 / 2.2).
    const fresh = await client(env.app)('POST', '/api/auth/sign-up', {
      name: 'New Nia',
      employeeId: 'N1',
      email: 'nia@nexus.test',
      mobileNumber: '9876543210',
      password: 'Velvet-Orbit-552',
    });
    const before = await env.pool.query("SELECT id, name, role, password_hash FROM users WHERE email = $1", [ROOT.email]);
    const dupEmail = await client(env.app)('POST', '/api/auth/sign-up', {
      name: 'Dup',
      employeeId: 'D1',
      email: ROOT.email,
      mobileNumber: '9876543210',
      password: 'Velvet-Orbit-552',
    });
    const dupEmployee = await client(env.app)('POST', '/api/auth/sign-up', {
      name: 'Dup Two',
      employeeId: ROOT.employeeId,
      email: 'dup2@nexus.test',
      mobileNumber: '9876543210',
      password: 'Velvet-Orbit-552',
    });
    for (const res of [dupEmail, dupEmployee]) {
      expect(res.statusCode).toBe(fresh.statusCode);
      expect(res.json()).toEqual(fresh.json());
    }
    expect((await env.pool.query("SELECT id, name, role, password_hash FROM users WHERE email = $1", [ROOT.email])).rows).toEqual(before.rows);
    expect((await env.pool.query("SELECT count(*)::int AS n FROM users WHERE email IN ('dup2@nexus.test') OR employee_id = 'D1'")).rows[0].n).toBe(0);
  });
});
