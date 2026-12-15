/**
 * The exact rules of custody, approvals, accounts and sessions: each outcome,
 * message and side effect. Written for the cases mutation testing showed were
 * only reached indirectly, so a changed condition or message now fails a test.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addAsset, client, signInAdmin, signInRoot, submitRequest, setup, type Call, type TestEnv } from './helpers';

let env: TestEnv;
let root: Call;

beforeAll(async () => {
  env = await setup();
  root = await signInRoot(env);
});
afterAll(async () => {
  await env?.close();
});

const approve = (id: string) => root('POST', `/api/requests/${id}/approve`, {});
const unit = async (id: string) =>
  (await env.pool.query('SELECT status, maintenance_note, last_assigned_to FROM assets WHERE id = $1', [id])).rows[0];
const request = async (id: string) =>
  (await env.pool.query('SELECT status, return_note, rejection_reason, actual_return_date FROM asset_requests WHERE id = $1', [id])).rows[0];

async function loan(extra: Record<string, unknown> = {}) {
  const r = await submitRequest(env, extra);
  expect((await approve(r.id)).statusCode).toBe(200);
  const a = await addAsset(root, 'Laptop');
  const res = await root('POST', `/api/requests/${r.id}/assign`, { assetId: a.id });
  expect(res.statusCode, res.body).toBe(200);
  return { requestId: r.id, assetId: a.id as string, serviceId: a.service_id as string };
}

describe('assigning', () => {
  it('needs an approved request', async () => {
    const r = await submitRequest(env);
    const a = await addAsset(root);
    const pending = await root('POST', `/api/requests/${r.id}/assign`, { assetId: a.id });
    expect(pending.statusCode).toBe(409);
    expect(pending.json().message).toBe('Approve this request before assigning a device.');
    await root('POST', `/api/requests/${r.id}/reject`, { reason: 'no' });
    const rejected = await root('POST', `/api/requests/${r.id}/assign`, { assetId: a.id });
    expect(rejected.json().message).toBe('This request is already rejected.');
    expect((await unit(a.id)).status).toBe('AVAILABLE');
  });

  it('needs a unit on the shelf', async () => {
    const r = await submitRequest(env);
    await approve(r.id);
    const a = await addAsset(root);
    await root('POST', `/api/assets/${a.id}/maintenance`, { note: 'fan' });
    const res = await root('POST', `/api/requests/${r.id}/assign`, { assetId: a.id });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'ASSET_UNAVAILABLE', message: 'This device is maintenance now. Please pick another.' });
    expect((await request(r.id)).status).toBe('APPROVED');
  });

  it('gives a request without a category the category of its unit', async () => {
    const r = await submitRequest(env, { category: 'Monitor' });
    await env.pool.query('UPDATE asset_requests SET category = NULL WHERE id = $1', [r.id]);
    await approve(r.id);
    const a = await addAsset(root, 'Monitor');
    expect((await root('POST', `/api/requests/${r.id}/assign`, { assetId: a.id })).statusCode).toBe(200);
    expect((await env.pool.query('SELECT category FROM asset_requests WHERE id = $1', [r.id])).rows[0].category).toBe('Monitor');
    const history = await root('GET', '/api/reports/requests?view=history&category=Monitor&pageSize=100');
    expect(history.json().items.map((x: { id: string }) => x.id)).toContain(r.id);
  });

  it('records who holds the unit', async () => {
    const l = await loan();
    const holder = (await env.pool.query('SELECT employee_id FROM asset_requests WHERE id = $1', [l.requestId])).rows[0].employee_id;
    expect(await unit(l.assetId)).toMatchObject({ status: 'ASSIGNED', last_assigned_to: holder });
  });
});

describe('replacements', () => {
  it('take the old unit back into repair and close its loan', async () => {
    const old = await loan();
    const r = await submitRequest(env, { type: 'REPLACEMENT', replacementServiceId: old.serviceId });
    await approve(r.id);
    const fresh = await addAsset(root);
    const res = await root('POST', `/api/requests/${r.id}/assign`, { assetId: fresh.id });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().notes).toEqual([`${old.serviceId} was taken back and sent for repair.`]);
    expect(await request(old.requestId)).toMatchObject({ status: 'RETURNED', return_note: `Replaced by ${r.id}` });
    expect((await request(old.requestId)).actual_return_date).not.toBeNull();
    expect(await unit(old.assetId)).toMatchObject({ status: 'MAINTENANCE', maintenance_note: `Returned for replacement (${r.id})`, last_assigned_to: null });
    expect((await unit(fresh.id)).status).toBe('ASSIGNED');
  });

  it('leave an old unit that is not out on loan as it is', async () => {
    const shelf = await addAsset(root);
    const r = await submitRequest(env, { type: 'REPLACEMENT', replacementServiceId: shelf.service_id });
    await approve(r.id);
    const res = await root('POST', `/api/requests/${r.id}/assign`, { assetId: (await addAsset(root)).id });
    expect(res.json().notes).toEqual([`${shelf.service_id} was already available, so it was left as it was.`]);
    expect((await unit(shelf.id)).status).toBe('AVAILABLE');
  });

  it('say so when no unit matches the old tag', async () => {
    const r = await submitRequest(env, { type: 'REPLACEMENT', replacementServiceId: 'NO-SUCH-TAG' });
    await approve(r.id);
    const res = await root('POST', `/api/requests/${r.id}/assign`, { assetId: (await addAsset(root)).id });
    expect(res.json().notes).toEqual(['No device matches NO-SUCH-TAG, so nothing was taken back.']);
  });

  it('cannot hand out the unit being replaced', async () => {
    const old = await loan();
    const r = await submitRequest(env, { type: 'REPLACEMENT', replacementServiceId: old.serviceId });
    await approve(r.id);
    const res = await root('POST', `/api/requests/${r.id}/assign`, { assetId: old.assetId });
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toBe('The new device cannot be the one being replaced.');
    expect((await request(old.requestId)).status).toBe('ASSIGNED');
  });

  it('a plain request never takes anything back', async () => {
    const old = await loan();
    const r = await submitRequest(env, { replacementServiceId: old.serviceId });
    await approve(r.id);
    const res = await root('POST', `/api/requests/${r.id}/assign`, { assetId: (await addAsset(root)).id });
    expect(res.json().notes).toEqual([]);
    expect((await request(old.requestId)).status).toBe('ASSIGNED');
  });
});

describe('returns', () => {
  it('put the unit back on the shelf and keep the note', async () => {
    const l = await loan();
    const res = await root('POST', `/api/requests/${l.requestId}/return`, { note: '  all good  ' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ notes: [] });
    expect(await request(l.requestId)).toMatchObject({ status: 'RETURNED', return_note: 'all good' });
    expect(await unit(l.assetId)).toMatchObject({ status: 'AVAILABLE', last_assigned_to: null });
  });

  it('can send the unit for repair, with the note or a default', async () => {
    const a = await loan();
    await root('POST', `/api/requests/${a.requestId}/return`, { toRepair: true, note: 'cracked hinge' });
    expect(await unit(a.assetId)).toMatchObject({ status: 'MAINTENANCE', maintenance_note: 'cracked hinge' });
    const b = await loan();
    await root('POST', `/api/requests/${b.requestId}/return`, { toRepair: true });
    expect(await unit(b.assetId)).toMatchObject({ status: 'MAINTENANCE', maintenance_note: `Returned from ${b.requestId}` });
    expect((await request(b.requestId)).return_note).toBeNull();
  });

  it('only for a request that is out on loan', async () => {
    const r = await submitRequest(env);
    await approve(r.id);
    const notOut = await root('POST', `/api/requests/${r.id}/return`, {});
    expect(notOut.statusCode).toBe(409);
    expect(notOut.json().message).toBe('This request is approved, so there is nothing to return.');
    const l = await loan();
    await root('POST', `/api/requests/${l.requestId}/return`, {});
    const twice = await root('POST', `/api/requests/${l.requestId}/return`, {});
    expect(twice.json().message).toBe('This request is returned, so there is nothing to return.');
    const missing = await root('POST', '/api/requests/REQ-999999/return', {});
    expect(missing.statusCode).toBe(404);
    expect(missing.json().message).toBe('That request no longer exists.');
  });
});

describe('scrapping', () => {
  it('closes the open loan with the reason', async () => {
    const l = await loan();
    const res = await root('POST', `/api/assets/${l.assetId}/scrap`, { reason: 'water damage' });
    expect(res.json().notes).toEqual([`The open loan ${l.requestId} was closed.`]);
    expect(await request(l.requestId)).toMatchObject({ status: 'RETURNED', return_note: 'Device scrapped: water damage' });
    expect((await unit(l.assetId)).status).toBe('SCRAP');
    const again = await root('POST', `/api/assets/${l.assetId}/scrap`, {});
    expect(again.statusCode).toBe(409);
    expect(again.json().message).toBe('This device is already scrapped.');
  });

  it('without a reason, and with no loan to close', async () => {
    const l = await loan();
    await root('POST', `/api/assets/${l.assetId}/scrap`, {});
    expect((await request(l.requestId)).return_note).toBe('Device scrapped');
    const shelf = await addAsset(root);
    expect((await root('POST', `/api/assets/${shelf.id}/scrap`, {})).json()).toEqual({ notes: [] });
    const missing = await root('POST', '/api/assets/6f1c2a5e-8b8f-4c3e-9d7a-1b2c3d4e5f60/scrap', {});
    expect(missing.statusCode).toBe(404);
    expect(missing.json().message).toBe('That device no longer exists.');
  });
});

describe('approving and rejecting', () => {
  it('approve only a pending request', async () => {
    const r = await submitRequest(env);
    expect((await approve(r.id)).json().request.status).toBe('APPROVED');
    const twice = await approve(r.id);
    expect(twice.statusCode).toBe(409);
    expect(twice.json().message).toBe('This request is already approved.');
    expect((await approve('REQ-999998')).json().message).toBe('That request no longer exists.');
  });

  it('reject a pending or approved request, with or without a reason', async () => {
    const a = await submitRequest(env);
    const res = await root('POST', `/api/requests/${a.id}/reject`, {});
    expect(res.json().request.status).toBe('REJECTED');
    expect((await request(a.id)).rejection_reason).toBeNull();
    const b = await submitRequest(env);
    await approve(b.id);
    await root('POST', `/api/requests/${b.id}/reject`, { reason: 'budget' });
    expect(await request(b.id)).toMatchObject({ status: 'REJECTED', rejection_reason: 'budget' });
    const l = await loan();
    const out = await root('POST', `/api/requests/${l.requestId}/reject`, {});
    expect(out.statusCode).toBe(409);
    expect(out.json().message).toBe('This request is already assigned.');
    expect((await root('POST', '/api/requests/REQ-999997/reject', {})).json().message).toBe('That request no longer exists.');
  });

  it('public limits say why', async () => {
    const emp = { employeeId: 'LIMIT-1', email: 'limit1@corp.test' };
    for (let i = 0; i < env.config.PUBLIC_MAX_OPEN_PER_EMPLOYEE; i++) await submitRequest(env, { ...emp, email: `limit1-${i}@corp.test` });
    const busy = await client(env.app)('POST', '/api/public/requests', {
      ...emp,
      name: 'Lim',
      type: 'PERMANENT',
      category: 'Laptop',
      reason: 'one more please',
    });
    expect(busy.statusCode).toBe(429);
    expect(busy.json().message).toBe(
      `This employee ID already has ${env.config.PUBLIC_MAX_OPEN_PER_EMPLOYEE} open requests. Please wait for those to be handled.`,
    );
    for (let i = 0; i < env.config.PUBLIC_MAX_PER_EMAIL_PER_DAY; i++) {
      const r = await submitRequest(env, { email: 'busy@corp.test' });
      await root('POST', `/api/requests/${r.id}/reject`, {});
    }
    const mail = await client(env.app)('POST', '/api/public/requests', {
      employeeId: 'LIMIT-2',
      email: 'busy@corp.test',
      name: 'Lim',
      type: 'PERMANENT',
      category: 'Laptop',
      reason: 'one more please',
    });
    expect(mail.statusCode).toBe(429);
    expect(mail.json().message).toBe('Too many requests from this email today. Please try again tomorrow.');
  });

  it('tracking a wrong pair explains nothing', async () => {
    const res = await client(env.app)('POST', '/api/public/track', { requestId: 'REQ-000001', employeeId: 'nobody' });
    expect(res.statusCode).toBe(404);
    expect(res.json().message).toBe('No request matches that request ID and employee ID.');
  });
});

describe('accounts', () => {
  it('promoting to Root approves; demoting keeps the approval; the same role is a no-op', async () => {
    const signUp = await client(env.app)('POST', '/api/auth/sign-up', {
      name: 'Pending Pat',
      employeeId: 'P1',
      email: 'pat@nexus.test',
      mobileNumber: '+91 98765 43210',
      password: 'pat-password-123',
    });
    expect(signUp.statusCode).toBe(201);
    const id = (await env.pool.query("SELECT id FROM users WHERE email = 'pat@nexus.test'")).rows[0].id;
    expect((await root('PATCH', `/api/users/${id}/role`, { role: 'ROOT' })).statusCode).toBe(200);
    const row = async () => (await env.pool.query('SELECT role, is_approved FROM users WHERE id = $1', [id])).rows[0];
    expect(await row()).toEqual({ role: 'ROOT', is_approved: true });
    expect((await root('PATCH', `/api/users/${id}/role`, { role: 'ROOT' })).statusCode).toBe(200);
    await root('PATCH', `/api/users/${id}/role`, { role: 'ADMIN' });
    expect(await row()).toEqual({ role: 'ADMIN', is_approved: true });
  });

  it('a Root must be made Admin before suspension or removal', async () => {
    const other = await signInAdmin(env, root, 'Second Root');
    await root('PATCH', `/api/users/${other.id}/role`, { role: 'ROOT' });
    const suspend = await root('PATCH', `/api/users/${other.id}/approval`, { approved: false });
    expect(suspend.statusCode).toBe(409);
    expect(suspend.json().message).toBe('Change this Root admin to Admin before suspending them.');
    const remove = await root('DELETE', `/api/users/${other.id}`);
    expect(remove.statusCode).toBe(409);
    expect(remove.json().message).toBe('Change this Root admin to Admin before removing them.');
    expect((await other.call('GET', '/api/auth/me')).statusCode).toBe(200);
    const self = await root('PATCH', `/api/users/${(await env.pool.query("SELECT id FROM users WHERE email = 'root@nexus.test'")).rows[0].id}/role`, { role: 'ADMIN' });
    expect(self.statusCode).toBe(403);
    expect(self.json().message).toBe('You cannot change your own access. Ask another Root admin.');
    const gone = await root('PATCH', '/api/users/6f1c2a5e-8b8f-4c3e-9d7a-1b2c3d4e5f60/approval', { approved: true });
    expect(gone.statusCode).toBe(404);
    expect(gone.json().message).toBe('That user no longer exists.');
  });

  it('suspending signs the Admin out; approving again does not', async () => {
    const a = await signInAdmin(env, root, 'Kept Kim');
    await root('PATCH', `/api/users/${a.id}/approval`, { approved: true });
    expect((await a.call('GET', '/api/auth/me')).statusCode).toBe(200);
    await root('PATCH', `/api/users/${a.id}/approval`, { approved: false });
    expect((await env.pool.query('SELECT count(*)::int AS n FROM sessions WHERE user_id = $1', [a.id])).rows[0].n).toBe(0);
    expect((await a.call('GET', '/api/auth/me')).statusCode).toBe(401);
  });

  it('a wrong current password is refused', async () => {
    const a = await signInAdmin(env, root, 'Pw Pia');
    const res = await a.call('POST', '/api/auth/password', { currentPassword: 'not-it-at-all', newPassword: 'another-password-1' });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toBe('Your current password is wrong.');
  });

  it('an Admin is told only a Root can do it', async () => {
    const a = await signInAdmin(env, root, 'Plain Pam');
    const res = await a.call('POST', '/api/assets', {});
    expect(res.statusCode).toBe(403);
    expect(res.json().message).toBe('Only a Root admin can do that.');
  });
});

describe('sessions', () => {
  const signIn = async () => {
    const a = await signInAdmin(env, root, 'Session Sam');
    const id = (await env.pool.query('SELECT id FROM sessions WHERE user_id = $1', [a.id])).rows[0].id as string;
    return { ...a, sessionId: id };
  };

  it('a dead session gets a 401 and its cookie cleared', async () => {
    const a = await signIn();
    await env.pool.query('DELETE FROM sessions WHERE id = $1', [a.sessionId]);
    const res = await a.call('GET', '/api/auth/me');
    expect(res.statusCode).toBe(401);
    expect(res.json().message).toBe('Your session has ended. Please sign in again.');
    expect(String(res.headers['set-cookie'])).toMatch(/nexus_session=;.*(Expires=Thu, 01 Jan 1970|Max-Age=0)/);
    const anon = await client(env.app)('GET', '/api/auth/me');
    expect(anon.headers['set-cookie']).toBeUndefined();
  });

  it('the idle timer is refreshed after five minutes, not on every request', async () => {
    const a = await signIn();
    const seen = async () => (await env.pool.query('SELECT last_seen_at FROM sessions WHERE id = $1', [a.sessionId])).rows[0].last_seen_at as string | Date;
    await env.pool.query("UPDATE sessions SET last_seen_at = now() - interval '4 minutes' WHERE id = $1", [a.sessionId]);
    const before = await seen();
    await a.call('GET', '/api/auth/me');
    expect(new Date(await seen()).getTime()).toBe(new Date(before).getTime());
    await env.pool.query("UPDATE sessions SET last_seen_at = now() - interval '6 minutes' WHERE id = $1", [a.sessionId]);
    await a.call('GET', '/api/auth/me');
    expect(Date.now() - new Date(await seen()).getTime()).toBeLessThan(60_000);
  });

  it('ends at the hard limit even while in use', async () => {
    const a = await signIn();
    const hours = env.config.SESSION_MAX_HOURS;
    await env.pool.query(`UPDATE sessions SET created_at = now() - make_interval(hours => $2) + interval '1 minute' WHERE id = $1`, [a.sessionId, hours]);
    expect((await a.call('GET', '/api/auth/me')).statusCode).toBe(200);
    await env.pool.query(`UPDATE sessions SET created_at = now() - make_interval(hours => $2) - interval '1 minute' WHERE id = $1`, [a.sessionId, hours]);
    expect((await a.call('GET', '/api/auth/me')).statusCode).toBe(401);
    expect((await env.pool.query('SELECT count(*)::int AS n FROM sessions WHERE id = $1', [a.sessionId])).rows[0].n).toBe(0);
  });

  it('a session can store a long browser name, cut to 300 characters', async () => {
    const a = await signInAdmin(env, root, 'Agent Ana');
    const res = await env.app.inject({
      method: 'POST',
      url: '/api/auth/sign-in',
      headers: { 'content-type': 'application/json', 'x-requested-with': 'nexus', 'user-agent': 'U'.repeat(1000) },
      payload: { email: a.email, password: 'Tidy-Lantern-4821' },
    });
    expect(res.statusCode).toBe(200);
    const ua = (await env.pool.query('SELECT user_agent FROM sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1', [a.id])).rows[0].user_agent;
    expect(ua).toHaveLength(300);
  });
});
