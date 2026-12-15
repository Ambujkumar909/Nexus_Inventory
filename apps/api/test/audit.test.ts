import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeAuditEvent, type AuditAction } from '@nexus/shared';
import { runWithActor } from '../src/platform/context';
import { ROOT, addAsset, client, setup, signInAdmin, signInRoot, submitRequest, type Call, type TestEnv } from './helpers';

let env: TestEnv;
let root: Call;
let admin: { call: Call; id: string };
let rootId: string;

beforeAll(async () => {
  // One connection: every query reuses it, so a tag left over from one caller
  // would show up on the next caller's rows.
  env = await setup({ DB_POOL_MAX: '1' });
  root = await signInRoot(env);
  admin = await signInAdmin(env, root, 'Arjun Admin');
  rootId = (await root('GET', '/api/auth/me')).json().user.id;
});
afterAll(() => env.close());

type Row = { actor_type: string; actor_id: string | null; actor_name: string | null; ip: string | null; action: AuditAction; entity_type: string; entity_id: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null };
const eventsFor = (entity: string, id: string) =>
  env.db.selectFrom('audit_events').selectAll().where('entity_type', '=', entity).where('entity_id', '=', id).orderBy('id').execute() as Promise<Row[]>;

describe('audit log: who did what', () => {
  it('records a unit created by Root with their ID, name and address', async () => {
    const unit = await addAsset(root);
    const [e] = await eventsFor('assets', unit.id);
    expect(e).toMatchObject({ actor_type: 'user', actor_id: rootId, actor_name: ROOT.name, action: 'create' });
    expect(e!.ip).toBeTruthy();
    expect(e!.after).toMatchObject({ serial_number: unit.serial_number, status: 'AVAILABLE' });
    expect(e!.after).not.toHaveProperty('search_text');
    expect(e!.after).not.toHaveProperty('spec_tokens');
  });

  it('records the whole life of a request and its unit, each step by the person who did it', async () => {
    const unit = await addAsset(root);
    const r = await submitRequest(env);
    await root('POST', `/api/requests/${r.id}/approve`);
    expect((await admin.call('POST', `/api/requests/${r.id}/assign`, { assetId: unit.id })).statusCode).toBe(200);
    expect((await admin.call('POST', `/api/requests/${r.id}/return`, { note: 'All good' })).statusCode).toBe(200);

    const req = await eventsFor('asset_requests', r.id);
    expect(req.map((e) => [e.actor_type, e.actor_name, e.after?.status])).toEqual([
      ['public', null, 'PENDING'],
      ['user', ROOT.name, 'APPROVED'],
      ['user', 'Arjun Admin', 'ASSIGNED'],
      ['user', 'Arjun Admin', 'RETURNED'],
    ]);
    expect(req[1]!.before).toEqual({ status: 'PENDING', approved_at: null, approved_by_id: null, approved_by_name: null });
    expect(req.map(describeAuditEvent)).toEqual(['Request submitted for a Laptop', 'Request approved', 'Device handed over', 'Device returned: All good']);

    const unitEvents = (await eventsFor('assets', unit.id)).filter((e) => e.action === 'update');
    expect(unitEvents.map((e) => [e.actor_id, e.after?.status])).toEqual([
      [admin.id, 'ASSIGNED'],
      [admin.id, 'AVAILABLE'],
    ]);
  });

  it('stores only the fields that changed, and never a password hash', async () => {
    const res = await admin.call('POST', '/api/auth/password', { currentPassword: 'Tidy-Lantern-4821', newPassword: 'Brand-New-Lantern-77' });
    expect(res.statusCode).toBe(204);
    const events = await eventsFor('users', admin.id);
    const change = events.at(-1)!;
    expect(change.actor_id).toBe(admin.id);
    expect(change.before).toEqual({ password_hash: '(hidden)' });
    expect(change.after).toEqual({ password_hash: '(changed)' });
    const all = JSON.stringify(await env.db.selectFrom('audit_events').select(['before', 'after']).execute());
    expect(all).not.toMatch(/\$argon2/);
    expect(describeAuditEvent(change)).toBe('Password changed');
  });

  it('records a CSV import of many units in one statement, each unit with the importer', async () => {
    const lines = ['Brand,Model,Category,Specification,Serial Number,Service ID,Date of Purchase'];
    for (let i = 0; i < 500; i++) lines.push(`Dell,Latitude,Laptop,i5,AUD-SN-${i},AUD-TAG-${i},2024-01-01`);
    const res = await root('POST', '/api/assets/import', { csv: lines.join('\n') });
    expect(res.json().report.successCount).toBe(500);
    const { rows } = await sql<{ n: string; actors: string[] }>`
      SELECT count(*) AS n, array_agg(DISTINCT actor_id) AS actors FROM audit_events e
      JOIN assets a ON a.id::text = e.entity_id WHERE e.entity_type = 'assets' AND e.action = 'create' AND a.serial_number LIKE 'AUD-SN-%'`.execute(env.db);
    expect(Number(rows[0]!.n)).toBe(500);
    expect(rows[0]!.actors).toEqual([rootId]);
  });

  it('never carries one caller over to the next user of the same connection', async () => {
    const a = await addAsset(root);
    const b = await addAsset(root);
    // A background job, outside any request, on the connection Root just used.
    await runWithActor({ t: 'system' }, async () => {}, true);
    await env.db.updateTable('assets').set({ model: 'Changed by a job' }).where('id', '=', a.id).execute();
    // Then an Admin, then a public visitor, then a job again.
    await admin.call('POST', `/api/assets/${b.id}/maintenance`, { note: 'Fan noise' });
    await submitRequest(env);
    await env.db.updateTable('assets').set({ model: 'Changed by a job again' }).where('id', '=', b.id).execute();

    const ea = (await eventsFor('assets', a.id)).at(-1)!;
    expect(ea).toMatchObject({ actor_type: 'system', actor_id: null, actor_name: null, ip: null });
    const eb = await eventsFor('assets', b.id);
    expect(eb.at(-2)).toMatchObject({ actor_type: 'user', actor_id: admin.id });
    expect(eb.at(-1)).toMatchObject({ actor_type: 'system', actor_id: null });
  });

  it('tags each of many interleaved callers correctly', async () => {
    const units = await Promise.all(Array.from({ length: 16 }, () => addAsset(root)));
    const callers = [root, admin.call];
    const results = await Promise.all(units.map((u, i) => callers[i % 2]!('POST', `/api/assets/${u.id}/maintenance`, { note: `Note ${i}` })));
    expect(results.every((r) => r.statusCode === 200)).toBe(true);
    for (const [i, u] of units.entries()) {
      const last = (await eventsFor('assets', u.id)).at(-1)!;
      expect(last.after?.maintenance_note).toBe(`Note ${i}`);
      expect(last.actor_id).toBe(i % 2 === 0 ? rootId : admin.id);
    }
  });

  it('leaves no unattributed rows behind any signed-in or public write', async () => {
    const { rows } = await sql<{ n: string }>`
      SELECT count(*) AS n FROM audit_events
      WHERE actor_type = 'system' AND NOT (entity_type = 'assets' AND after ? 'model' AND after->>'model' LIKE 'Changed by a job%')
        AND NOT (entity_type = 'users' AND entity_id IN (SELECT id::text FROM users WHERE email = ${ROOT.email}))`.execute(env.db);
    expect(Number(rows[0]!.n)).toBe(0);
  });
});

describe('audit log: append-only', () => {
  it('refuses to change, delete or empty recorded rows, for the API and for the database owner', async () => {
    await expect(sql`UPDATE audit_events SET actor_name = 'someone else'`.execute(env.db)).rejects.toThrow(/permission denied/);
    await expect(sql`DELETE FROM audit_events`.execute(env.db)).rejects.toThrow(/permission denied/);
    await expect(sql`TRUNCATE audit_events`.execute(env.db)).rejects.toThrow(/permission denied/);
    await expect(env.owner.query("UPDATE audit_events SET actor_name = 'someone else'")).rejects.toThrow(/append-only/);
    await expect(env.owner.query('DELETE FROM audit_events')).rejects.toThrow(/append-only/);
    await expect(env.owner.query('TRUNCATE audit_events')).rejects.toThrow(/append-only/);
  });
});

describe('audit log: who can read it', () => {
  it('lets Root list and filter the log, and refuses Admins and visitors', async () => {
    expect((await admin.call('GET', '/api/audit')).statusCode).toBe(403);
    expect((await client(env.app)('GET', '/api/audit')).statusCode).toBe(401);
    const res = await root('GET', '/api/audit?entity=asset_requests&action=create&pageSize=5');
    expect(res.statusCode).toBe(200);
    const page = res.json();
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.items.every((e: Row) => e.entity_type === 'asset_requests' && e.action === 'create')).toBe(true);
    const byActor = (await root('GET', '/api/audit?actor=arjun')).json();
    expect(byActor.items.every((e: Row) => e.actor_name === 'Arjun Admin')).toBe(true);
    expect((await root('GET', '/api/audit?entity=passwords')).statusCode).toBe(400);
  });

  it('gives any signed-in admin a unit timeline, newest first, without IP addresses', async () => {
    const unit = await addAsset(root);
    const r = await submitRequest(env);
    await root('POST', `/api/requests/${r.id}/approve`);
    await admin.call('POST', `/api/requests/${r.id}/assign`, { assetId: unit.id });
    await admin.call('POST', `/api/assets/${unit.id}/revisions`, { brand: 'Dell', model: 'Latitude 9999', category: 'Laptop', serial_number: unit.serial_number, service_id: unit.service_id, specs: 'i5 / 16GB', purchase_date: '2024-03-31' });
    const res = await admin.call('GET', `/api/reports/assets/${unit.id}/timeline`);
    expect(res.statusCode).toBe(200);
    const events = res.json().events as Row[];
    expect(events.map(describeAuditEvent)).toEqual([
      'Edit proposed',
      // One transaction: the request is updated after the unit, so its row comes later.
      'Device handed over',
      'Handed out to ' + (await env.db.selectFrom('asset_requests').select('employee_id').where('id', '=', r.id).executeTakeFirstOrThrow()).employee_id,
      'Request approved',
      'Request submitted for a Laptop',
      'Device added',
    ]);
    expect(events.every((e) => !('ip' in e))).toBe(true);
    expect((await admin.call('GET', '/api/reports/assets/00000000-0000-0000-0000-000000000000/timeline')).statusCode).toBe(404);
  });
});
