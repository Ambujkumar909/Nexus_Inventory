/**
 * Sign-in, password and session rules checked against the OWASP Application
 * Security Verification Standard (ASVS 4.0, level 2), chapters 2, 3 and 7.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { passwordProblem } from '../src/modules/identity';
import { MAX_SESSIONS_PER_USER } from '../src/modules/identity/sessions';
import { purgeExpiredRateLimits } from '../src/platform/rate-limit';
import { client, ROOT, setup, signInAdmin, signInRoot, type Call, type TestEnv } from './helpers';

describe('password rules (ASVS 2.1)', () => {
  it.each([
    ['password1234', 'common password with digits added'],
    ['Welcome@2024!', 'common word with symbols and digits'],
    ['qwertyuiop12', 'keyboard run'],
    ['!!iloveyou2026', 'common with symbols in front'],
    ['aaaaaaaaaaab', 'too few different characters'],
    ['121212121212', 'too few different characters'],
  ])('refuses %s (%s)', (pw) => {
    expect(passwordProblem(pw)).not.toBeNull();
  });

  it('refuses a password built on your own email, name or employee ID', () => {
    const me = { email: 'priya.sharma@corp.test', name: 'Priya Sharma', employeeId: 'EMP4471' };
    expect(passwordProblem('priya.sharma-77!', me)).toMatch(/name, email or employee ID/);
    expect(passwordProblem('Sharma#Office9', me)).toMatch(/name, email or employee ID/);
    expect(passwordProblem('emp4471-secure!', me)).toMatch(/name, email or employee ID/);
  });

  it.each(['Tidy-Lantern-4821', 'correct horse battery staple', 'Velvet-Orbit-552', 'mR7#vQ2!pL9z'])('accepts %s', (pw) => {
    expect(passwordProblem(pw, { email: 'x@corp.test', name: 'Ann Lee', employeeId: 'E1' })).toBeNull();
  });

  describe('through the API', () => {
    let env: TestEnv;
    beforeAll(async () => {
      env = await setup();
    });
    afterAll(async () => {
      await env?.close();
    });

    const signUp = (password: string) =>
      client(env.app)('POST', '/api/auth/sign-up', { name: 'Neha Rao', employeeId: 'NR9', email: 'neha.rao@corp.test', mobileNumber: '9876543210', password });

    it('refuses short, common and personal passwords at sign-up, with the reason', async () => {
      expect((await signUp('Short-1a')).json().message).toBe('Password must be at least 12 characters');
      expect((await signUp('Password@2026')).json().message).toBe('This password is too common. Please choose another.');
      expect((await signUp('neha.rao-2026!')).json().message).toBe('Your password should not contain your name, email or employee ID.');
      expect((await env.pool.query("SELECT count(*)::int AS n FROM users WHERE email = 'neha.rao@corp.test'")).rows[0].n).toBe(0);
      expect((await signUp('Granite-Swan-318')).statusCode).toBe(201);
    });

    it('applies the same rules to a password change, and refuses the same password again', async () => {
      const root = await signInRoot(env);
      const a = await signInAdmin(env, root, 'Omar Khan');
      const change = (newPassword: string) => a.call('POST', '/api/auth/password', { currentPassword: 'Tidy-Lantern-4821', newPassword });
      expect((await change('Tidy-Lantern-4821')).json().message).toBe('Choose a password different from your current one.');
      expect((await change('iloveyou-2026')).json().message).toBe('This password is too common. Please choose another.');
      expect((await change('omar-khan-2026!')).json().message).toBe('Your password should not contain your name, email or employee ID.');
      expect((await change('Brisk-Meadow-7730')).statusCode).toBe(204);
    });
  });
});

describe('guessing limits (ASVS 2.2.1)', () => {
  let env: TestEnv;
  beforeAll(async () => {
    env = await setup({ RATE_LIMIT_ENABLED: 'true' });
  });
  afterAll(async () => {
    await env?.close();
  });

  // Each guess from a new address, as a botnet would: the per-address limit never trips.
  let n = 0;
  const from = () => `198.51.100.${++n % 250}`;
  const signIn = (email: string, password: string) =>
    env.app.inject({
      method: 'POST',
      url: '/api/auth/sign-in',
      remoteAddress: from(),
      headers: { 'content-type': 'application/json', 'x-requested-with': 'nexus' },
      payload: { email, password },
    });

  it('stops guesses at one account after 10, whatever addresses they come from', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await signIn(ROOT.email, `wrong-guess-${i}-x`)).statusCode);
    expect(codes.slice(0, 10)).toEqual(Array(10).fill(401));
    expect(codes.slice(10)).toEqual([429, 429]);
    const blocked = await signIn(ROOT.email, ROOT.password);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toMatchObject({ error: 'TOO_MANY_ATTEMPTS', message: 'Too many sign-in attempts for this account. Please try again in 2 minutes.' });
  });

  it('treats an unknown email the same, so the limit reveals nothing', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) codes.push((await signIn('nobody-here@nexus.test', `wrong-guess-${i}-x`)).statusCode);
    expect(codes.slice(0, 10)).toEqual(Array(10).fill(401));
    expect(codes[10]).toBe(429);
  });

  it('a good sign-in clears the count, so a typo or two never builds up', async () => {
    const root = await signInRoot(env).catch(() => null);
    expect(root).toBeNull(); // the account above is still held; use another one
    await env.pool.query("DELETE FROM rate_limit_buckets WHERE key LIKE 'account %'");
    for (let i = 0; i < 9; i++) await signIn(ROOT.email, `typo-${i}-xyz`);
    expect((await signIn(ROOT.email, ROOT.password)).statusCode).toBe(200);
    for (let i = 0; i < 9; i++) expect((await signIn(ROOT.email, `typo-again-${i}`)).statusCode).toBe(401);
    expect((await signIn(ROOT.email, ROOT.password)).statusCode).toBe(200);
  });

  it('parallel guesses cannot slip past the limit', async () => {
    await env.pool.query("DELETE FROM rate_limit_buckets WHERE key LIKE 'account %'");
    const codes = (await Promise.all(Array.from({ length: 30 }, (_, i) => signIn(ROOT.email, `burst-${i}-guess`)))).map((r) => r.statusCode);
    expect(codes.filter((c) => c === 401)).toHaveLength(10);
    expect(codes.filter((c) => c === 429)).toHaveLength(20);
  });

  it('route limits survive a restart and are shared by every API copy', async () => {
    await env.pool.query('DELETE FROM rate_limit_buckets');
    const track = (app: typeof env.app) => client(app)('POST', '/api/public/track', { requestId: 'REQ-000001', employeeId: 'GUESS' });
    for (let i = 0; i < 20; i++) await track(env.app);
    // A second copy of the API on the same database: as after a restart, or behind a load balancer.
    const restarted = await buildApp({ config: env.config, db: env.db, logger: false });
    await restarted.ready();
    try {
      const codes: number[] = [];
      for (let i = 0; i < 12; i++) codes.push((await track(restarted)).statusCode);
      expect(codes.slice(0, 10)).toEqual(Array(10).fill(404));
      expect(codes.slice(10)).toEqual([429, 429]);
    } finally {
      await restarted.close();
    }
  });

  it('buckets refill with time, and full ones are swept away', async () => {
    await env.pool.query("UPDATE rate_limit_buckets SET updated_at = now() - interval '1 hour', full_at = now() - interval '1 second'");
    expect((await signIn(ROOT.email, ROOT.password)).statusCode).toBe(200);
    await env.pool.query("UPDATE rate_limit_buckets SET updated_at = now() - interval '1 hour', full_at = now() - interval '1 second'");
    expect(await purgeExpiredRateLimits(env.db)).toBeGreaterThan(0);
    expect((await env.pool.query('SELECT count(*)::int AS n FROM rate_limit_buckets')).rows[0].n).toBe(0);
  });
});

describe('sessions (ASVS 3)', () => {
  let env: TestEnv;
  let root: Call;
  beforeAll(async () => {
    env = await setup();
    root = await signInRoot(env);
  });
  afterAll(async () => {
    await env?.close();
  });

  it(`keeps at most ${MAX_SESSIONS_PER_USER} sign-ins per person, dropping the oldest`, async () => {
    const a = await signInAdmin(env, root, 'Many Browsers');
    const cookies: string[] = [];
    for (let i = 0; i < MAX_SESSIONS_PER_USER + 2; i++) {
      const res = await client(env.app)('POST', '/api/auth/sign-in', { email: a.email, password: 'Tidy-Lantern-4821' });
      cookies.push(`nexus_session=${res.cookies.find((c) => c.name === 'nexus_session')!.value}`);
    }
    expect((await env.pool.query('SELECT count(*)::int AS n FROM sessions WHERE user_id = $1', [a.id])).rows[0].n).toBe(MAX_SESSIONS_PER_USER);
    expect((await client(env.app, cookies[0])('GET', '/api/auth/me')).statusCode).toBe(401);
    expect((await client(env.app, cookies.at(-1))('GET', '/api/auth/me')).statusCode).toBe(200);
  });

  it('a new sign-in never reuses a token, and tokens are stored only as hashes', async () => {
    const tokens = new Set<string>();
    for (let i = 0; i < 3; i++) {
      const res = await client(env.app)('POST', '/api/auth/sign-in', { email: ROOT.email, password: ROOT.password });
      tokens.add(res.cookies.find((c) => c.name === 'nexus_session')!.value);
    }
    expect(tokens.size).toBe(3);
    for (const t of tokens) expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/); // 256 random bits
    const stored = (await env.pool.query('SELECT encode(token_hash, $1) AS h FROM sessions', ['escape'])).rows.map((r) => r.h as string);
    for (const t of tokens) expect(stored.some((h) => h.includes(t))).toBe(false);
  });

  it('over HTTPS the cookie is __Host- prefixed, Secure, HttpOnly and SameSite=Strict', async () => {
    const secure = await buildApp({ config: { ...env.config, COOKIE_SECURE: true }, db: env.db, logger: false });
    await secure.ready();
    try {
      const res = await client(secure)('POST', '/api/auth/sign-in', { email: ROOT.email, password: ROOT.password });
      const c = res.cookies.find((x) => x.name === '__Host-nexus_session')!;
      expect(c).toMatchObject({ path: '/', httpOnly: true, secure: true, sameSite: 'Strict' });
      expect(c.domain).toBeUndefined();
      // The unprefixed name, which a sister subdomain could set, is not accepted.
      expect((await client(secure, `nexus_session=${c.value}`)('GET', '/api/auth/me')).statusCode).toBe(401);
      expect((await client(secure, `__Host-nexus_session=${c.value}`)('GET', '/api/auth/me')).statusCode).toBe(200);
    } finally {
      await secure.close();
    }
  });
});
