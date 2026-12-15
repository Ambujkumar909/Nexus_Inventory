import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setPassword, upsertRoot, upsertSuperAdmin } from '../src/modules/identity';
import { addAsset, client, deliverEmails, sessionCookie, setup, signInAdmin, signInRoot, submitRequest, type Call, type TestEnv } from './helpers';

let env: TestEnv;
let root: Call;
let admin: Call;
let owner: Call;
let ownerId: string;

const OWNER = { email: 'owner@nexus.test', name: 'Olive Owner', employeeId: 'O001', password: 'Quiet-Harbor-Lamp-91' };

beforeAll(async () => {
  env = await setup();
  expect(await upsertSuperAdmin(env.db, OWNER)).toBe('created');
  root = await signInRoot(env);
  admin = (await signInAdmin(env, root)).call;
  const res = await client(env.app)('POST', '/api/auth/sign-in', { email: OWNER.email, password: OWNER.password });
  expect(res.statusCode).toBe(200);
  owner = client(env.app, sessionCookie(res));
  ownerId = (await env.db.selectFrom('users').select('id').where('email', '=', OWNER.email).executeTakeFirstOrThrow()).id;
});
afterAll(() => env.close());

const mentionsOwner = (rows: { actor_id?: string | null; entity_type?: string; entity_id?: string; to_address?: string }[]) =>
  rows.filter((e) => e.actor_id === ownerId || (e.entity_type === 'users' && e.entity_id === ownerId) || e.to_address === OWNER.email);

describe('one Super Admin, set up by the command only', () => {
  it('the command refuses a second Super Admin and only resets the existing one', async () => {
    await expect(upsertSuperAdmin(env.db, { ...OWNER, email: 'other@nexus.test' })).rejects.toThrow(/only one/);
    expect(await upsertSuperAdmin(env.db, OWNER)).toBe('updated');
    const n = await env.db.selectFrom('users').select((eb) => eb.fn.countAll<string>().as('n')).where('role', '=', 'SUPER_ADMIN').executeTakeFirstOrThrow();
    expect(Number(n.n)).toBe(1);
    const res = await client(env.app)('POST', '/api/auth/sign-in', { email: OWNER.email, password: OWNER.password });
    owner = client(env.app, sessionCookie(res));
  });

  it('the database refuses any other way to make, change or remove it', async () => {
    const db = env.db;
    await expect(
      db.insertInto('users').values({ email: 'x@nexus.test', name: 'X', employee_id: 'X1', role: 'SUPER_ADMIN', is_approved: true, password_hash: 'x' }).execute(),
    ).rejects.toThrow();
    const rootId = (await db.selectFrom('users').select('id').where('role', '=', 'ROOT').executeTakeFirstOrThrow()).id;
    await expect(db.updateTable('users').set({ role: 'SUPER_ADMIN' }).where('id', '=', rootId).execute()).rejects.toThrow();
    await expect(db.updateTable('users').set({ role: 'ROOT' }).where('id', '=', ownerId).execute()).rejects.toThrow();
    await expect(db.updateTable('users').set({ is_approved: false }).where('id', '=', ownerId).execute()).rejects.toThrow();
    await expect(db.updateTable('users').set({ email: 'moved@nexus.test' }).where('id', '=', ownerId).execute()).rejects.toThrow();
    await expect(db.deleteFrom('users').where('id', '=', ownerId).execute()).rejects.toThrow();
    // Even with the setup switch on, a second one breaks the one-account rule.
    await expect(
      db.transaction().execute(async (trx) => {
        await sql`SELECT set_config('nexus.super_admin_setup', 'on', true)`.execute(trx);
        await trx.updateTable('users').set({ role: 'SUPER_ADMIN' }).where('id', '=', rootId).execute();
      }),
    ).rejects.toThrow();
    expect((await db.selectFrom('users').select(['role', 'is_approved', 'email']).where('id', '=', ownerId).executeTakeFirstOrThrow())).toEqual({
      role: 'SUPER_ADMIN',
      is_approved: true,
      email: OWNER.email,
    });
  });

  it('seed-root cannot take over its email, and sign-up cannot reuse it', async () => {
    await expect(upsertRoot(env.db, { ...OWNER, password: 'Another-Lamp-Quiet-77' })).rejects.toThrow(/Super Admin/);
    const res = await client(env.app)('POST', '/api/auth/sign-up', {
      name: 'Copy Cat',
      employeeId: 'C1',
      email: OWNER.email,
      mobileNumber: '+91 98765 43210',
      password: 'Tidy-Lantern-4821-x',
    });
    // Sign-up answers the same for a taken email, so it reveals nothing; nothing changes.
    expect(res.statusCode).toBeLessThan(500);
    expect((await env.db.selectFrom('users').select('id').where('email', '=', OWNER.email).execute()).length).toBe(1);
    expect((await env.db.selectFrom('users').select('role').where('email', '=', OWNER.email).executeTakeFirstOrThrow()).role).toBe('SUPER_ADMIN');
  });

  it('a Root cannot see, change, suspend, remove or promote to it', async () => {
    const users = (await root('GET', '/api/users')).json().users as { id: string; role: string }[];
    expect(users.find((u) => u.id === ownerId)).toBeUndefined();
    expect(users.some((u) => u.role === 'SUPER_ADMIN')).toBe(false);
    expect((await root('PATCH', `/api/users/${ownerId}/role`, { role: 'ADMIN' })).statusCode).toBe(404);
    expect((await root('PATCH', `/api/users/${ownerId}/approval`, { approved: false })).statusCode).toBe(404);
    expect((await root('DELETE', `/api/users/${ownerId}`)).statusCode).toBe(404);
    const someone = users.find((u) => u.role === 'ADMIN')!;
    expect((await root('PATCH', `/api/users/${someone.id}/role`, { role: 'SUPER_ADMIN' })).statusCode).toBe(400);
    expect((await admin('GET', '/api/users')).statusCode).toBe(403);
    expect((await env.db.selectFrom('users').select('role').where('id', '=', ownerId).executeTakeFirstOrThrow()).role).toBe('SUPER_ADMIN');
  });
});

describe('Super Admin can do everything and leaves no trace for others', () => {
  it('has every Root power, and sees itself in the users list', async () => {
    const r = await submitRequest(env);
    expect((await owner('POST', `/api/requests/${r.id}/approve`)).statusCode).toBe(200);
    const unit = await addAsset(owner);
    expect((await owner('POST', `/api/requests/${r.id}/assign`, { assetId: unit.id })).statusCode).toBe(200);
    expect((await owner('POST', `/api/requests/${r.id}/return`, {})).statusCode).toBe(200);
    expect((await owner('POST', `/api/assets/${unit.id}/scrap`, { reason: 'Broken' })).statusCode).toBe(200);
    const users = (await owner('GET', '/api/users')).json().users as { id: string }[];
    expect(users.some((u) => u.id === ownerId)).toBe(true);
    // It can manage Roots, like a Root can.
    const a = await signInAdmin(env, root, 'Promoted Person');
    expect((await owner('PATCH', `/api/users/${a.id}/role`, { role: 'ROOT' })).statusCode).toBe(200);
  });

  it('its actions and account changes stay out of what Roots see; it still sees them', async () => {
    const unit = await addAsset(owner);
    await owner('POST', '/api/auth/password', { currentPassword: OWNER.password, newPassword: 'Brave-Window-Cedar-42' });
    await setPassword(env.db, OWNER.email, OWNER.password);
    await client(env.app)('POST', '/api/auth/password-reset/request', { email: OWNER.email });
    await deliverEmails(env);
    const res = await client(env.app)('POST', '/api/auth/sign-in', { email: OWNER.email, password: OWNER.password });
    owner = client(env.app, sessionCookie(res));

    const rootAudit = (await root('GET', '/api/audit?pageSize=200')).json().items;
    expect(rootAudit.length).toBeGreaterThan(0);
    expect(mentionsOwner(rootAudit)).toEqual([]);
    expect(mentionsOwner((await root('GET', '/api/audit?actor=Olive&pageSize=200')).json().items)).toEqual([]);
    expect(mentionsOwner((await root('GET', '/api/audit?entity=users&pageSize=200')).json().items)).toEqual([]);
    expect((await root('GET', `/api/reports/assets/${unit.id}/timeline`)).json().events).toEqual([]);
    expect(mentionsOwner((await root('GET', '/api/emails?pageSize=100')).json().items)).toEqual([]);

    const ownerAudit = (await owner('GET', '/api/audit?pageSize=200')).json().items;
    expect(mentionsOwner(ownerAudit).length).toBeGreaterThan(0);
    expect((await owner('GET', `/api/reports/assets/${unit.id}/timeline`)).json().events.length).toBeGreaterThan(0);
    expect(mentionsOwner((await owner('GET', '/api/emails?pageSize=100')).json().items).length).toBeGreaterThan(0);
  });

  it('sign-in and sign-out leave nothing in the activity log', async () => {
    const before = await env.db.selectFrom('audit_events').select((eb) => eb.fn.max('id').as('id')).executeTakeFirstOrThrow();
    const res = await client(env.app)('POST', '/api/auth/sign-in', { email: OWNER.email, password: OWNER.password });
    const c = client(env.app, sessionCookie(res));
    expect((await c('POST', '/api/auth/sign-out')).statusCode).toBeLessThan(300);
    const after = await env.db.selectFrom('audit_events').select((eb) => eb.fn.max('id').as('id')).executeTakeFirstOrThrow();
    expect(after.id).toBe(before.id);
  });

  it('an Admin gets the same 403 for Root-only pages as before', async () => {
    expect((await admin('GET', '/api/audit')).statusCode).toBe(403);
    expect((await admin('GET', '/api/emails')).statusCode).toBe(403);
  });
});
