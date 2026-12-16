import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { client, deliverEmails, linkToken, sessionCookie, setup, signInAdmin, signInRoot, type Call, type TestEnv } from './helpers';

let env: TestEnv;
let root: Call;
let admin: { call: Call; id: string; email: string };

beforeAll(async () => {
  env = await setup();
  root = await signInRoot(env);
  admin = await signInAdmin(env, root, 'Riley Reset');
});
afterAll(() => env.close());

const anon = () => client(env.app);
const clearLimits = () => env.db.deleteFrom('rate_limit_buckets' as never).execute();

async function resetLink(email: string): Promise<string> {
  await deliverEmails(env);
  expect((await anon()('POST', '/api/auth/password-reset/request', { email })).statusCode).toBe(202);
  const mail = (await deliverEmails(env)).find((m) => m.to === email);
  if (!mail) throw new Error('no reset email');
  return linkToken(mail.text);
}

describe('password reset by email', () => {
  it('resets the password with the emailed link, signs out every session, and the link works once', async () => {
    expect((await admin.call('GET', '/api/auth/me')).statusCode).toBe(200);
    const token = await resetLink(admin.email);
    const ok = await anon()('POST', '/api/auth/password-reset/confirm', { token, newPassword: 'Fresh-Harbor-5512' });
    expect(ok.statusCode).toBe(204);
    expect((await admin.call('GET', '/api/auth/me')).statusCode).toBe(401);
    const signIn = await anon()('POST', '/api/auth/sign-in', { email: admin.email, password: 'Fresh-Harbor-5512' });
    expect(signIn.statusCode).toBe(200);
    admin.call = client(env.app, sessionCookie(signIn));
    expect((await anon()('POST', '/api/auth/password-reset/confirm', { token, newPassword: 'Other-Harbor-5512' })).statusCode).toBe(400);
  });

  it('a weak password is refused without using up the link', async () => {
    await clearLimits();
    const token = await resetLink(admin.email);
    const weak = await anon()('POST', '/api/auth/password-reset/confirm', { token, newPassword: 'password' });
    expect(weak.statusCode).toBe(400);
    expect((await anon()('POST', '/api/auth/password-reset/confirm', { token, newPassword: 'Quiet-Meadow-8810' })).statusCode).toBe(204);
  });

  it('the same answer for an unknown, a pending and a real account, and email only for the real one', async () => {
    await clearLimits();
    await anon()('POST', '/api/auth/sign-up', { name: 'Pending Pat', employeeId: 'PP1', email: 'pending.reset@nexus.test', mobileNumber: '+91 98765 43210', password: 'Copper-Fern-9024' });
    await deliverEmails(env);
    const answers = await Promise.all(
      ['nobody@nexus.test', 'pending.reset@nexus.test', admin.email].map((email) => anon()('POST', '/api/auth/password-reset/request', { email })),
    );
    expect(answers.map((a) => a.statusCode)).toEqual([202, 202, 202]);
    expect(new Set(answers.map((a) => a.body)).size).toBe(1);
    expect((await deliverEmails(env)).map((m) => m.to)).toEqual([admin.email]);
  });

  it('an expired link and a forged one are refused', async () => {
    await clearLimits();
    const token = await resetLink(admin.email);
    await env.db.updateTable('password_reset_tokens').set({ expires_at: new Date(Date.now() - 1000).toISOString() }).execute();
    expect((await anon()('POST', '/api/auth/password-reset/confirm', { token, newPassword: 'Late-Harbor-5512' })).statusCode).toBe(400);
    expect((await anon()('POST', '/api/auth/password-reset/confirm', { token: 'A'.repeat(43), newPassword: 'Late-Harbor-5512' })).statusCode).toBe(400);
    expect((await anon()('POST', '/api/auth/password-reset/confirm', { token: "' or 1=1 --", newPassword: 'Late-Harbor-5512' })).statusCode).toBe(400);
  });

  it('only the newest link works', async () => {
    await clearLimits();
    const first = await resetLink(admin.email);
    const second = await resetLink(admin.email);
    expect((await anon()('POST', '/api/auth/password-reset/confirm', { token: first, newPassword: 'Older-Harbor-5512' })).statusCode).toBe(400);
    expect((await anon()('POST', '/api/auth/password-reset/confirm', { token: second, newPassword: 'Newer-Harbor-5512' })).statusCode).toBe(204);
  });

  it('race: the same link used in many tabs at once sets the password once', async () => {
    await clearLimits();
    const token = await resetLink(admin.email);
    const res = await Promise.all(
      Array.from({ length: 6 }, (_, i) => anon()('POST', '/api/auth/password-reset/confirm', { token, newPassword: `Racing-Harbor-55${10 + i}` })),
    );
    expect(res.filter((r) => r.statusCode === 204)).toHaveLength(1);
  });

  it('caps reset emails per address, quietly', async () => {
    await clearLimits();
    await deliverEmails(env);
    for (let i = 0; i < 5; i++) await anon()('POST', '/api/auth/password-reset/request', { email: admin.email });
    expect(await deliverEmails(env)).toHaveLength(3);
  });

  it('keeps the reset link out of the outbox once sent, and out of the audit log', async () => {
    const rows = await env.db.selectFrom('email_outbox').select(['body', 'status']).where('kind', '=', 'password.reset').execute();
    expect(rows.length).toBeGreaterThan(3);
    expect(rows.filter((r) => r.status === 'SENT').every((r) => r.body === '')).toBe(true);
    const audit = JSON.stringify(await env.db.selectFrom('audit_events').select(['before', 'after']).execute());
    expect(audit).not.toMatch(/\$argon2/);
    expect(audit).not.toContain('token=');
  });
});
