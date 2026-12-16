import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { drainOutbox, enqueueEmail, MAX_ATTEMPTS, memoryMailer, purgeOldEmails, type Mailer } from '../src/modules/notifications';
import { purgeExpiredEmployeeSessions } from '../src/modules/employees';
import { purgeExpiredResetTokens } from '../src/modules/identity';
import { addAsset, client, deliverEmails, linkToken, setup, signInAdmin, signInEmployee, signInRoot, submitRequest, type Call, type TestEnv } from './helpers';

/**
 * Behaviour that mutation testing showed no test was pinning down: changing
 * the code here let every earlier test still pass.
 */
let env: TestEnv;
let root: Call;
let admin: Call;

beforeAll(async () => {
  env = await setup();
  root = await signInRoot(env);
  admin = (await signInAdmin(env, root, 'Mia Mutant')).call;
});
afterAll(() => env.close());

const requestRow = (id: string) => env.db.selectFrom('asset_requests').select(['status', 'employee_id', 'assigned_asset_id']).where('id', '=', id).executeTakeFirstOrThrow();
const unitRow = (id: string) => env.db.selectFrom('assets').select(['status', 'parent_asset_id']).where('id', '=', id).executeTakeFirstOrThrow();

async function approved(extra: Record<string, unknown> = {}) {
  const r = await submitRequest(env, extra);
  expect((await root('POST', `/api/requests/${r.id}/approve`)).statusCode).toBe(200);
  return r.id;
}
async function onLoan(extra: Record<string, unknown> = {}) {
  const id = await approved(extra);
  const laptop = await addAsset(root, 'Laptop');
  expect((await admin('POST', `/api/requests/${id}/assign`, { assetId: laptop.id })).statusCode).toBe(200);
  return { id, laptop, employeeId: (await requestRow(id)).employee_id };
}

describe('bulk actions change what they say they changed', () => {
  it('bulk assign hands each unit out on its request, with accessories noted', async () => {
    const ids = [await approved(), await approved()];
    const units = [await addAsset(root, 'Laptop'), await addAsset(root, 'Laptop')];
    const charger = await addAsset(root, 'Charger');
    expect((await admin('POST', `/api/assets/${units[0]!.id}/accessories`, { accessoryId: charger.id })).statusCode).toBe(200);
    const res = await admin('POST', '/api/bulk/assign', { items: ids.map((requestId, i) => ({ requestId, assetId: units[i]!.id })) });
    expect(res.json()).toMatchObject({ done: 2, failed: 0 });
    for (const [i, id] of ids.entries()) expect(await requestRow(id)).toMatchObject({ status: 'ASSIGNED', assigned_asset_id: units[i]!.id });
    expect((await unitRow(units[0]!.id)).status).toBe('ASSIGNED');
    expect((await unitRow(charger.id)).status).toBe('ASSIGNED');
    const first = res.json().results.find((r: { id: string }) => r.id === ids[0]);
    expect(first.notes.join(' ')).toMatch(/Charger/);
    expect(res.json().results.find((r: { id: string }) => r.id === ids[1]).notes).toBeUndefined();
  });

  it('bulk return brings each unit back, to repair when asked', async () => {
    const a = await onLoan();
    const b = await onLoan();
    const res = await admin('POST', '/api/bulk/return', { requestIds: [a.id, b.id], toRepair: true, note: 'Batch return' });
    expect(res.json()).toMatchObject({ done: 2, failed: 0 });
    expect((await requestRow(a.id)).status).toBe('RETURNED');
    expect((await unitRow(a.laptop.id)).status).toBe('MAINTENANCE');
    expect((await unitRow(b.laptop.id)).status).toBe('MAINTENANCE');
  });

  it('an item that is refused is reported with its reason, and the rest still go through', async () => {
    const good = (await submitRequest(env)).id;
    const res = await root('POST', '/api/bulk/approve', { requestIds: [good, 'REQ-9999999'] });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ done: 1, failed: 1 });
    const bad = res.json().results.find((r: { id: string }) => r.id === 'REQ-9999999');
    expect(bad.ok).toBe(false);
    expect(bad.message).toMatch(/\w/);
    expect(res.json().results.find((r: { id: string }) => r.id === good).ok).toBe(true);
  });

  it('a unit picked twice is refused before anything changes', async () => {
    const ids = [await approved(), await approved()];
    const unit = await addAsset(root, 'Laptop');
    const res = await admin('POST', '/api/bulk/assign', { items: ids.map((requestId) => ({ requestId, assetId: unit.id })) });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/same device/);
    expect((await requestRow(ids[0]!)).status).toBe('APPROVED');
  });
});

describe('email outbox', () => {
  const failing: Mailer = { name: 'failing', send: async () => Promise.reject(new Error('SMTP said no')) };
  const box = (env: TestEnv) => env.db.selectFrom('email_outbox').selectAll();

  it('wipes a sign-in link from the database once it is sent, and keeps ordinary emails', async () => {
    await enqueueEmail(env.db, { kind: 'employee.sign_in', to: 'wipe@corp.test', subject: 'Link', body: 'secret link', sensitive: true, expiresAt: new Date(Date.now() + 60_000) });
    await enqueueEmail(env.db, { kind: 'request.approved', to: 'keep@corp.test', subject: 'Approved', body: 'kept body' });
    const mail = memoryMailer();
    const result = await drainOutbox(env.db, mail, 100);
    expect(result.sent).toBeGreaterThanOrEqual(2);
    expect(mail.sent.find((m) => m.to === 'wipe@corp.test')!.text).toBe('secret link');
    expect(await box(env).where('to_address', '=', 'wipe@corp.test').executeTakeFirstOrThrow()).toMatchObject({ status: 'SENT', body: '' });
    expect(await box(env).where('to_address', '=', 'keep@corp.test').executeTakeFirstOrThrow()).toMatchObject({ status: 'SENT', body: 'kept body' });
  });

  it('retries a failing send, then gives up, counts it as failed and wipes a secret', async () => {
    await enqueueEmail(env.db, { kind: 'employee.sign_in', to: 'fail@corp.test', subject: 'Link', body: 'secret link', sensitive: true, expiresAt: new Date(Date.now() + 60 * 60_000) });
    await enqueueEmail(env.db, { kind: 'request.approved', to: 'fail2@corp.test', subject: 'Approved', body: 'plain body' });
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      await env.db.updateTable('email_outbox').set({ next_attempt_at: sql<string>`now()` }).where('to_address', 'in', ['fail@corp.test', 'fail2@corp.test']).execute();
      const r = await drainOutbox(env.db, failing, 100);
      if (attempt < MAX_ATTEMPTS) {
        expect(r).toMatchObject({ retrying: 2, failed: 0, sent: 0 });
        const row = await box(env).where('to_address', '=', 'fail@corp.test').executeTakeFirstOrThrow();
        expect(row).toMatchObject({ status: 'QUEUED', body: 'secret link', last_error: 'The email could not be sent.' });
        expect(new Date(row.next_attempt_at).getTime()).toBeGreaterThan(Date.now());
      } else {
        expect(r).toMatchObject({ retrying: 0, failed: 2, sent: 0 });
      }
    }
    expect(await box(env).where('to_address', '=', 'fail@corp.test').executeTakeFirstOrThrow()).toMatchObject({ status: 'FAILED', body: '' });
    expect(await box(env).where('to_address', '=', 'fail2@corp.test').executeTakeFirstOrThrow()).toMatchObject({ status: 'FAILED', body: 'plain body' });
  });

  it('an expired link is given up on unsent', async () => {
    await enqueueEmail(env.db, { kind: 'employee.sign_in', to: 'expired@corp.test', subject: 'Link', body: 'old link', sensitive: true, expiresAt: new Date(Date.now() - 1000) });
    const mail = memoryMailer();
    const r = await drainOutbox(env.db, mail, 100);
    expect(r.expired).toBe(1);
    expect(mail.sent.some((m) => m.to === 'expired@corp.test')).toBe(false);
    expect(await box(env).where('to_address', '=', 'expired@corp.test').executeTakeFirstOrThrow()).toMatchObject({ status: 'FAILED', body: '', last_error: 'Not sent in time, so it was dropped.' });
  });

  it('Root can retry a failed ordinary email, not a sign-in link, and gets 404 for a missing one', async () => {
    const rows = await box(env).select(['id', 'to_address']).where('to_address', 'in', ['fail@corp.test', 'fail2@corp.test']).execute();
    const plain = rows.find((r) => r.to_address === 'fail2@corp.test')!.id;
    const secret = rows.find((r) => r.to_address === 'fail@corp.test')!.id;
    expect((await root('POST', `/api/emails/${secret}/retry`)).statusCode).toBe(400);
    expect((await root('POST', `/api/emails/${plain}/retry`)).statusCode).toBe(200);
    expect(await box(env).where('id', '=', plain).executeTakeFirstOrThrow()).toMatchObject({ status: 'QUEUED', attempts: 0, last_error: null });
    expect((await root('POST', `/api/emails/${plain}/retry`)).statusCode).toBe(409);
    expect((await root('POST', '/api/emails/00000000-0000-0000-0000-000000000000/retry')).statusCode).toBe(404);
  });

  it('lists by status and pages', async () => {
    const all = (await root('GET', '/api/emails?pageSize=2&page=1')).json();
    const page2 = (await root('GET', '/api/emails?pageSize=2&page=2')).json();
    expect(all.items ?? all.rows).toHaveLength(2);
    const ids = (x: { items?: { id: string }[]; rows?: { id: string }[] }) => (x.items ?? x.rows)!.map((r) => r.id);
    expect(ids(page2).some((id) => ids(all).includes(id))).toBe(false);
    const failed = (await root('GET', '/api/emails?status=FAILED&pageSize=100')).json();
    expect((failed.items ?? failed.rows).every((r: { status: string }) => r.status === 'FAILED')).toBe(true);
  });

  it('cleanup deletes old sent and failed emails only', async () => {
    await enqueueEmail(env.db, { kind: 'request.approved', to: 'old-queued@corp.test', subject: 'Old', body: 'x' });
    await env.db.updateTable('email_outbox').set({ created_at: sql<string>`now() - interval '100 days'` }).execute();
    await enqueueEmail(env.db, { kind: 'request.approved', to: 'new-sent@corp.test', subject: 'New', body: 'x' });
    await env.db.updateTable('email_outbox').set({ status: 'SENT', sent_at: sql<string>`now()` }).where('to_address', '=', 'new-sent@corp.test').execute();
    const gone = await purgeOldEmails(env.db, 90);
    expect(gone).toBeGreaterThan(0);
    const left = (await box(env).select('to_address').execute()).map((r) => r.to_address).sort();
    // The retried email is queued again, so it stays too.
    expect(left).toEqual(['fail2@corp.test', 'new-sent@corp.test', 'old-queued@corp.test']);
  });
});

describe('offboarding rules', () => {
  const start = (employeeId: string) => root('POST', '/api/offboardings', { employeeId, name: 'Leaving Person' });

  it('cannot close while a unit is out; closes once it is back', async () => {
    const held = await onLoan();
    const ob = (await start(held.employeeId)).json().offboarding.id;
    const early = await root('POST', `/api/offboardings/${ob}/complete`);
    expect(early.statusCode).toBe(409);
    expect(early.json().message).toMatch(/^1 device is still out/);
    expect((await root('GET', `/api/offboardings/${ob}`)).json().offboarding.status).toBe('OPEN');
    expect((await admin('POST', `/api/requests/${held.id}/return`, {})).statusCode).toBe(200);
    const done = await root('POST', `/api/offboardings/${ob}/complete`);
    expect(done.statusCode).toBe(200);
    expect(done.json().offboarding.status).toBe('COMPLETED');
    expect((await root('POST', `/api/offboardings/${ob}/complete`)).statusCode).toBe(409);
    expect((await root('POST', `/api/offboardings/${ob}/cancel`)).statusCode).toBe(409);
  });

  it('marking lost: only a loan that is still out, only on an open checklist, only that person', async () => {
    const held = await onLoan();
    const second = await onLoan({ employeeId: held.employeeId });
    const other = await onLoan();
    const ob = (await start(held.employeeId)).json().offboarding.id;
    expect((await root('POST', `/api/offboardings/${ob}/items/${other.id}/lost`, { note: 'Not theirs' })).statusCode).toBe(404);
    expect((await admin('POST', `/api/requests/${second.id}/return`, {})).statusCode).toBe(200);
    const returned = await root('POST', `/api/offboardings/${ob}/items/${second.id}/lost`, { note: 'Already back' });
    expect(returned.statusCode).toBe(409);
    expect((await unitRow(second.laptop.id)).status).toBe('AVAILABLE');
    expect((await root('POST', `/api/offboardings/${ob}/items/${held.id}/lost`, { note: 'Left on a train' })).statusCode).toBe(200);
    expect((await unitRow(held.laptop.id)).status).toBe('SCRAP');
    const detail = (await root('GET', `/api/offboardings/${ob}`)).json();
    expect(detail.items.find((i: { request_id: string }) => i.request_id === held.id).state).toBe('LOST');
    expect((await root('POST', `/api/offboardings/${ob}/complete`)).statusCode).toBe(200);
    expect((await root('POST', `/api/offboardings/${ob}/items/${held.id}/lost`, { note: 'Again' })).statusCode).toBe(409);
  });

  it('matches the person whatever the case or spaces of their employee ID', async () => {
    const held = await onLoan({ employeeId: `Case-${Date.now()}` });
    const ob = (await start(` ${held.employeeId.toUpperCase()} `)).json().offboarding.id;
    expect((await root('POST', `/api/offboardings/${ob}/items/${held.id}/lost`, { note: 'Lost it' })).statusCode).toBe(200);
  });

  it('unknown checklists are 404 everywhere', async () => {
    const id = '00000000-0000-0000-0000-000000000000';
    expect((await root('GET', `/api/offboardings/${id}`)).statusCode).toBe(404);
    expect((await root('POST', `/api/offboardings/${id}/complete`)).statusCode).toBe(404);
    expect((await root('POST', `/api/offboardings/${id}/cancel`)).statusCode).toBe(404);
    expect((await root('POST', `/api/offboardings/${id}/items/REQ-1/lost`, { note: 'Nope' })).statusCode).toBe(404);
  });

  it('a person not in the directory needs a name', async () => {
    const res = await root('POST', '/api/offboardings', { employeeId: `NOBODY-${Date.now()}` });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/directory/);
  });

  it('the checklist shows the accessories out with a unit, and the list counts only what is out', async () => {
    const id = await approved();
    const laptop = await addAsset(root, 'Laptop');
    const charger = await addAsset(root, 'Charger');
    const dock = await addAsset(root, 'Dock');
    await admin('POST', `/api/assets/${laptop.id}/accessories`, { accessoryId: charger.id });
    await admin('POST', `/api/assets/${laptop.id}/accessories`, { accessoryId: dock.id });
    // The dock is in repair, so it stays behind when the laptop goes out.
    expect((await admin('POST', `/api/assets/${dock.id}/maintenance`, { note: 'Broken port' })).statusCode).toBe(200);
    expect((await admin('POST', `/api/requests/${id}/assign`, { assetId: laptop.id })).statusCode).toBe(200);
    const second = await onLoan({ employeeId: (await requestRow(id)).employee_id });
    const ob = (await start((await requestRow(id)).employee_id)).json().offboarding.id;
    const item = (await root('GET', `/api/offboardings/${ob}`)).json().items.find((i: { request_id: string }) => i.request_id === id);
    expect(item.accessories).toEqual([{ id: charger.id, category: 'Charger', service_id: charger.service_id, status: 'ASSIGNED' }]);
    const open = () => root('GET', '/api/offboardings?status=OPEN&pageSize=100');
    expect((await open()).json().items.find((o: { id: string }) => o.id === ob).open_items).toBe(2);
    await admin('POST', `/api/requests/${second.id}/return`, {});
    expect((await open()).json().items.find((o: { id: string }) => o.id === ob).open_items).toBe(1);
    await admin('POST', `/api/requests/${id}/return`, {});
    await root('POST', `/api/offboardings/${ob}/complete`);
    const closed = (await root('GET', '/api/offboardings?status=COMPLETED&pageSize=100')).json();
    expect(closed.items.find((o: { id: string }) => o.id === ob).open_items).toBe(0);
    expect(closed.items.every((o: { status: string }) => o.status === 'COMPLETED')).toBe(true);
    expect((await open()).json().items.some((o: { id: string }) => o.id === ob)).toBe(false);
    // Paging: pages don't overlap.
    const p1 = (await root('GET', '/api/offboardings?pageSize=1&page=1')).json().items[0].id;
    const p2 = (await root('GET', '/api/offboardings?pageSize=1&page=2')).json().items[0].id;
    expect(p1).not.toBe(p2);
  });
});

describe('employee sign-in and sessions', () => {
  it('a session stops working the moment the person is no longer active, however that happened', async () => {
    const person = await signInEmployee(env, root);
    expect((await person.call('GET', '/api/employee/me')).statusCode).toBe(200);
    // Not through the API (which also deletes the sessions): straight in the table.
    await env.db.updateTable('employees').set({ status: 'LEFT', left_at: sql<string>`now()` }).where('id', '=', person.id).execute();
    expect((await person.call('GET', '/api/employee/me')).statusCode).toBe(401);
    expect(await env.db.selectFrom('employee_sessions').select('id').where('employee_id', '=', person.id).execute()).toEqual([]);
  });

  it('a sign-in link is sent whatever the case or spaces of the email address', async () => {
    const person = await signInEmployee(env, root);
    await deliverEmails(env);
    await env.db.deleteFrom('rate_limit_buckets' as never).execute();
    expect((await client(env.app)('POST', '/api/public/employee/sign-in-link', { email: `  ${person.email.toUpperCase()} ` })).statusCode).toBe(202);
    const mail = (await deliverEmails(env)).find((m) => m.to === person.email);
    expect(mail?.text).toMatch(/^Hi Esha,/);
    const res = await client(env.app)('POST', '/api/public/employee/session', { token: linkToken(mail!.text) });
    expect(res.statusCode).toBe(204);
  });

  it('a cookie longer than any real one is refused without a lookup', async () => {
    const res = await client(env.app, `nexus_employee=${'a'.repeat(101)}`)('GET', '/api/employee/me');
    expect(res.statusCode).toBe(401);
  });

  it('a session records where it was opened from', async () => {
    const person = await signInEmployee(env, root);
    const row = await env.db.selectFrom('employee_sessions').select(['ip', 'user_agent']).where('employee_id', '=', person.id).executeTakeFirstOrThrow();
    expect(row.ip).toBeTruthy();
    expect(row.user_agent).toBe('lightMyRequest');
  });

  it('cleanup removes expired sessions and old links, and keeps live ones', async () => {
    const live = await signInEmployee(env, root);
    const old = await signInEmployee(env, root);
    await env.db.updateTable('employee_sessions').set({ expires_at: sql<string>`now() - interval '1 minute'` }).where('employee_id', '=', old.id).execute();
    await env.db.updateTable('employee_sign_in_tokens').set({ expires_at: sql<string>`now() - interval '2 days'` }).where('employee_id', '=', old.id).execute();
    const removed = await purgeExpiredEmployeeSessions(env.db);
    expect(removed).toBeGreaterThanOrEqual(2);
    expect(await env.db.selectFrom('employee_sessions').select('id').where('employee_id', '=', old.id).execute()).toEqual([]);
    expect(await env.db.selectFrom('employee_sign_in_tokens').select('employee_id').where('employee_id', '=', old.id).execute()).toEqual([]);
    expect((await live.call('GET', '/api/employee/me')).statusCode).toBe(200);
  });
});

describe('password reset', () => {
  let lockEnv: TestEnv;
  let lockRoot: Call;
  beforeAll(async () => {
    // The real limits, to see a locked account opened by a reset.
    lockEnv = await setup({ RATE_LIMIT_ENABLED: 'true' });
    lockRoot = await signInRoot(lockEnv);
  });
  afterAll(() => lockEnv.close());

  async function resetToken(e: TestEnv, email: string) {
    await deliverEmails(e);
    expect((await client(e.app)('POST', '/api/auth/password-reset/request', { email })).statusCode).toBe(202);
    const mail = (await deliverEmails(e)).find((m) => m.to === email.trim().toLowerCase());
    return mail ? linkToken(mail.text) : null;
  }
  const confirm = (e: TestEnv, token: string, newPassword: string) => client(e.app)('POST', '/api/auth/password-reset/confirm', { token, newPassword });

  it('a reset opens an account locked by wrong passwords', async () => {
    const a = await signInAdmin(lockEnv, lockRoot, 'Locked Lou');
    const clearRouteLimits = () => lockEnv.db.deleteFrom('rate_limit_buckets' as never).where('key' as never, 'not like', 'account %' as never).execute();
    let last = 0;
    for (let i = 0; i < 15 && last !== 429; i++) {
      await clearRouteLimits(); // so the lock seen is the account's own, not the per-address route limit
      last = (await client(lockEnv.app)('POST', '/api/auth/sign-in', { email: a.email, password: 'wrong-wrong-wrong' })).statusCode;
    }
    expect(last).toBe(429);
    await clearRouteLimits();
    expect((await client(lockEnv.app)('POST', '/api/auth/sign-in', { email: a.email, password: 'Tidy-Lantern-4821' })).statusCode).toBe(429);
    const token = await resetToken(lockEnv, a.email);
    // The account lock is still there before the reset.
    expect(await lockEnv.db.selectFrom('rate_limit_buckets' as never).select('key' as never).where('key' as never, '=', `account ${a.email}` as never).execute()).toHaveLength(1);
    expect((await confirm(lockEnv, token!, 'Fresh-Meadow-7731')).statusCode).toBe(204);
    await clearRouteLimits();
    expect((await client(lockEnv.app)('POST', '/api/auth/sign-in', { email: a.email, password: 'Fresh-Meadow-7731' })).statusCode).toBe(200);
  });

  it('the email address is matched whatever its case or spaces', async () => {
    const a = await signInAdmin(env, root, 'Casey Case');
    await env.db.deleteFrom('rate_limit_buckets' as never).execute();
    expect(await resetToken(env, `  ${a.email.toUpperCase()}  `)).toBeTruthy();
  });

  it('the new password may not be the account email or name', async () => {
    const a = await signInAdmin(env, root, 'Quentin Quokkaberry');
    await env.db.deleteFrom('rate_limit_buckets' as never).execute();
    const token = (await resetToken(env, a.email))!;
    expect((await confirm(env, token, a.email)).statusCode).toBe(400);
    expect((await confirm(env, token, 'QuentinQuokkaberry')).statusCode).toBe(400);
    // Refusing a weak password does not use up the link.
    expect((await confirm(env, token, 'Fresh-Meadow-7731')).statusCode).toBe(204);
  });

  it('the same link sent twice at once works only once', async () => {
    const a = await signInAdmin(env, root, 'Twin Tabs');
    await env.db.deleteFrom('rate_limit_buckets' as never).execute();
    const token = (await resetToken(env, a.email))!;
    const codes = (await Promise.all([1, 2, 3, 4].map((n) => confirm(env, token, `Fresh-Meadow-77${n}0`)))).map((r) => r.statusCode).sort();
    expect(codes).toEqual([204, 400, 400, 400]);
  });

  it('the per-address limit is per address', async () => {
    const a = await signInAdmin(env, root, 'Limit One');
    const b = await signInAdmin(env, root, 'Limit Two');
    await env.db.deleteFrom('rate_limit_buckets' as never).execute();
    for (let i = 0; i < 6; i++) await client(env.app)('POST', '/api/auth/password-reset/request', { email: a.email });
    expect(await resetToken(env, a.email)).toBeNull();
    expect(await resetToken(env, b.email)).toBeTruthy();
  });

  it('cleanup removes reset links a day past their expiry only', async () => {
    const a = await signInAdmin(env, root, 'Purge Pat');
    await env.db.deleteFrom('rate_limit_buckets' as never).execute();
    await resetToken(env, a.email);
    await resetToken(env, a.email);
    const rows = await env.db.selectFrom('password_reset_tokens').select('token_hash').where('user_id', '=', a.id).execute();
    await env.db.updateTable('password_reset_tokens').set({ expires_at: sql<string>`now() - interval '2 days'` }).where('token_hash', '=', rows[0]!.token_hash).execute();
    await env.db.updateTable('password_reset_tokens').set({ expires_at: sql<string>`now() - interval '1 hour'` }).where('token_hash', '=', rows[1]!.token_hash).execute();
    expect(await purgeExpiredResetTokens(env.db)).toBeGreaterThanOrEqual(1);
    expect(await env.db.selectFrom('password_reset_tokens').select('token_hash').where('user_id', '=', a.id).execute()).toHaveLength(1);
  });
});

describe('loans and accessories say and do exactly what happened', () => {
  const name = (a: { service_id: string }, category: string) => `${category} ${a.service_id}`;
  async function laptopWith(...cats: string[]) {
    const laptop = await addAsset(root, 'Laptop');
    const parts = [];
    for (const c of cats) {
      const p = await addAsset(root, c);
      expect((await admin('POST', `/api/assets/${laptop.id}/accessories`, { accessoryId: p.id })).statusCode).toBe(200);
      parts.push(p);
    }
    // Ordered as the service locks them.
    parts.sort((x, y) => (x.id < y.id ? -1 : 1));
    return { laptop, parts };
  }
  const toRepair = (id: string) => env.db.updateTable('assets').set({ status: 'MAINTENANCE' }).where('id', '=', id).execute();

  it('assign and return: only shelf accessories go out, and only those come back', async () => {
    const { laptop, parts } = await laptopWith('Charger', 'Dock');
    const [p1, p2] = parts as [typeof parts[0], typeof parts[0]];
    const cats = new Map([[p1.id, (await env.db.selectFrom('assets').select('category').where('id', '=', p1.id).executeTakeFirstOrThrow()).category], [p2.id, (await env.db.selectFrom('assets').select('category').where('id', '=', p2.id).executeTakeFirstOrThrow()).category]]);
    await toRepair(p2.id);
    const id = await approved();
    const out = await admin('POST', `/api/requests/${id}/assign`, { assetId: laptop.id });
    expect(out.json().notes).toEqual([
      `${name(p2, cats.get(p2.id)!)} is maintenance, so it did not go out with ${laptop.service_id}.`,
      `Went out with it: ${name(p1, cats.get(p1.id)!)}.`,
    ]);
    expect(await unitRow(p2.id)).toEqual({ status: 'MAINTENANCE', parent_asset_id: laptop.id });
    const back = await admin('POST', `/api/requests/${id}/return`, { toRepair: true, note: 'Cracked hinge' });
    expect(back.json().notes).toEqual([`Back on the shelf with it: ${name(p1, cats.get(p1.id)!)}.`]);
    expect(await unitRow(laptop.id)).toMatchObject({ status: 'MAINTENANCE' });
    expect(await unitRow(p2.id)).toEqual({ status: 'MAINTENANCE', parent_asset_id: laptop.id });
    expect((await requestRow(id)).status).toBe('RETURNED');
  });

  it('a laptop with nothing linked says nothing about accessories', async () => {
    const id = await approved();
    const laptop = await addAsset(root, 'Laptop');
    expect((await admin('POST', `/api/requests/${id}/assign`, { assetId: laptop.id })).json().notes).toEqual([]);
    expect((await admin('POST', `/api/requests/${id}/return`, {})).json().notes).toEqual([]);
    expect((await root('POST', `/api/assets/${laptop.id}/scrap`, {})).json().notes).toEqual([]);
  });

  it('scrapping a laptop that is out closes the loan, brings its accessories back and unlinks them all', async () => {
    const { laptop, parts } = await laptopWith('Charger', 'Charger');
    const [p1, p2] = parts as [typeof parts[0], typeof parts[0]];
    await toRepair(p2.id);
    const id = await approved();
    await admin('POST', `/api/requests/${id}/assign`, { assetId: laptop.id });
    const res = await root('POST', `/api/assets/${laptop.id}/scrap`, { reason: 'Water damage' });
    expect(res.json().notes).toEqual([
      `The open loan ${id} was closed.`,
      `Back on the shelf with it: Charger ${p1.service_id}.`,
      `Unlinked: Charger ${p1.service_id}, Charger ${p2.service_id}.`,
    ]);
    expect(await unitRow(p1.id)).toEqual({ status: 'AVAILABLE', parent_asset_id: null });
    expect(await unitRow(p2.id)).toEqual({ status: 'MAINTENANCE', parent_asset_id: null });
    expect((await requestRow(id)).status).toBe('RETURNED');
    const note = await env.db.selectFrom('asset_requests').select('return_note').where('id', '=', id).executeTakeFirstOrThrow();
    expect(note.return_note).toBe('Device scrapped: Water damage');
    expect((await root('POST', `/api/assets/${laptop.id}/scrap`, {})).statusCode).toBe(409);
  });

  it('a lost laptop scraps what went out with it and only unlinks what stayed behind', async () => {
    const { laptop, parts } = await laptopWith('Charger', 'Charger');
    const [p1, p2] = parts as [typeof parts[0], typeof parts[0]];
    await toRepair(p2.id);
    const id = await approved();
    await admin('POST', `/api/requests/${id}/assign`, { assetId: laptop.id });
    const { employee_id } = await requestRow(id);
    const ob = (await root('POST', '/api/offboardings', { employeeId: employee_id, name: 'Leaving Person' })).json().offboarding.id;
    const res = await root('POST', `/api/offboardings/${ob}/items/${id}/lost`, { note: 'Left on a train' });
    expect(res.statusCode).toBe(200);
    expect(res.json().notes).toEqual([
      `The open loan ${id} was closed.`,
      `Lost with it, so also scrapped: Charger ${p1.service_id}.`,
      `Unlinked and kept: Charger ${p2.service_id}.`,
    ]);
    expect(await unitRow(p1.id)).toEqual({ status: 'SCRAP', parent_asset_id: null });
    expect(await unitRow(p2.id)).toEqual({ status: 'MAINTENANCE', parent_asset_id: null });
  });

  it('a replacement takes the old laptop and its accessories back in the same step', async () => {
    const { laptop: old, parts } = await laptopWith('Charger');
    const first = await approved();
    await admin('POST', `/api/requests/${first}/assign`, { assetId: old.id });
    const { employee_id } = await requestRow(first);
    const second = await approved({ type: 'REPLACEMENT', replacementServiceId: old.service_id, employeeId: employee_id });
    // The old laptop itself cannot be the new one.
    const same = await admin('POST', `/api/requests/${second}/assign`, { assetId: old.id });
    expect(same.statusCode).toBe(409);
    expect(same.json().message).toBe('The new device cannot be the one being replaced.');
    const fresh = await addAsset(root, 'Laptop');
    const res = await admin('POST', `/api/requests/${second}/assign`, { assetId: fresh.id });
    expect(res.json().notes).toEqual([`${old.service_id} was taken back and sent for repair.`, `Back on the shelf with it: Charger ${parts[0]!.service_id}.`]);
    expect(await unitRow(old.id)).toMatchObject({ status: 'MAINTENANCE' });
    expect(await unitRow(parts[0]!.id)).toEqual({ status: 'AVAILABLE', parent_asset_id: old.id });
    expect(await requestRow(first)).toMatchObject({ status: 'RETURNED' });
    expect(await requestRow(second)).toMatchObject({ status: 'ASSIGNED', assigned_asset_id: fresh.id });
    const note = await env.db.selectFrom('asset_requests').select('return_note').where('id', '=', first).executeTakeFirstOrThrow();
    expect(note.return_note).toBe(`Replaced by ${second}`);
  });

  it('a replacement for a laptop already back, or one that does not exist, leaves a note and touches nothing', async () => {
    const shelf = await addAsset(root, 'Laptop');
    const r1 = await approved({ type: 'REPLACEMENT', replacementServiceId: shelf.service_id });
    const n1 = await admin('POST', `/api/requests/${r1}/assign`, { assetId: (await addAsset(root, 'Laptop')).id });
    expect(n1.json().notes).toEqual([`${shelf.service_id} was already available, so it was left as it was.`]);
    expect(await unitRow(shelf.id)).toMatchObject({ status: 'AVAILABLE' });
    const r2 = await approved({ type: 'REPLACEMENT', replacementServiceId: 'NOPE-404' });
    const n2 = await admin('POST', `/api/requests/${r2}/assign`, { assetId: (await addAsset(root, 'Laptop')).id });
    expect(n2.statusCode).toBe(200);
    expect(n2.json().notes).toEqual(['No device matches NOPE-404, so nothing was taken back.']);
  });

  it('assign refuses the wrong kind of unit, a busy unit, and a request not yet approved', async () => {
    const pending = (await submitRequest(env)).id;
    const laptop = await addAsset(root, 'Laptop');
    const p = await admin('POST', `/api/requests/${pending}/assign`, { assetId: laptop.id });
    expect(p.statusCode).toBe(409);
    expect(p.json().message).toBe('Approve this request before assigning a device.');
    const id = await approved();
    const monitor = await addAsset(root, 'Monitor');
    const wrong = await admin('POST', `/api/requests/${id}/assign`, { assetId: monitor.id });
    expect(wrong.statusCode).toBe(409);
    expect(wrong.json().message).toBe('This request is for a Laptop, but that device is a Monitor.');
    await toRepair(laptop.id);
    const busy = await admin('POST', `/api/requests/${id}/assign`, { assetId: laptop.id });
    expect(busy.json()).toMatchObject({ error: 'ASSET_UNAVAILABLE', message: 'This device is maintenance now. Please pick another.' });
    expect((await admin('POST', `/api/requests/REQ-0000001/assign`, { assetId: monitor.id })).statusCode).toBe(404);
    expect((await admin('POST', `/api/requests/${id}/assign`, { assetId: '00000000-0000-4000-8000-000000000000' })).statusCode).toBe(404);
    expect(await requestRow(id)).toMatchObject({ status: 'APPROVED', assigned_asset_id: null });
    const ok = await admin('POST', `/api/requests/${id}/assign`, { assetId: (await addAsset(root, 'Laptop')).id });
    expect(ok.statusCode).toBe(200);
    const again = await admin('POST', `/api/requests/${id}/assign`, { assetId: (await addAsset(root, 'Laptop')).id });
    expect(again.json().message).toBe('This request is already assigned.');
    expect((await admin('POST', `/api/requests/${pending}/return`, {})).json().message).toBe('This request is pending, so there is nothing to return.');
  });
});

describe('offboarding checklist details', () => {
  it('a returned loan lists its linked accessories; a cancelled checklist counts nothing open; a pending request is closed with a reason', async () => {
    const laptop = await addAsset(root, 'Laptop');
    const charger = await addAsset(root, 'Charger');
    await admin('POST', `/api/assets/${laptop.id}/accessories`, { accessoryId: charger.id });
    const id = await approved();
    await admin('POST', `/api/requests/${id}/assign`, { assetId: laptop.id });
    const { employee_id } = await requestRow(id);
    const kept = await onLoan({ employeeId: employee_id });
    const pending = (await submitRequest(env, { employeeId: employee_id })).id;
    const ob = (await root('POST', '/api/offboardings', { employeeId: employee_id, name: 'Leaving Person' })).json().offboarding.id;
    const reason = await env.db.selectFrom('asset_requests').select(['status', 'rejection_reason']).where('id', '=', pending).executeTakeFirstOrThrow();
    expect(reason).toEqual({ status: 'REJECTED', rejection_reason: 'Closed because this person is leaving (offboarding started).' });
    await admin('POST', `/api/requests/${id}/return`, {});
    const item = (await root('GET', `/api/offboardings/${ob}`)).json().items.find((i: { request_id: string }) => i.request_id === id);
    expect(item.state).toBe('RETURNED');
    expect(item.accessories).toEqual([{ id: charger.id, category: 'Charger', service_id: charger.service_id, status: 'AVAILABLE' }]);
    const open = (await root('GET', '/api/offboardings?status=OPEN&pageSize=100')).json().items.find((o: { id: string }) => o.id === ob);
    expect(open.open_items).toBe(1);
    const cancelled = await root('POST', `/api/offboardings/${ob}/cancel`);
    expect(cancelled.json().offboarding).toMatchObject({ id: ob, status: 'CANCELLED' });
    expect((await root('POST', `/api/offboardings/${ob}/cancel`)).json().message).toBe('This offboarding is already cancelled.');
    const closed = (await root('GET', '/api/offboardings?status=CANCELLED&pageSize=100')).json().items.find((o: { id: string }) => o.id === ob);
    expect(closed.open_items).toBe(0);
    expect((await requestRow(kept.id)).status).toBe('ASSIGNED');
    expect((await root('POST', `/api/offboardings/00000000-0000-4000-8000-000000000000/cancel`)).json().message).toBe('That offboarding no longer exists.');
  });
});
