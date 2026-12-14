import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addAsset, setup, signInAdmin, signInRoot, submitRequest, type Call, type TestEnv } from './helpers';

let env: TestEnv;
let root: Call;
let admin: Call;

beforeAll(async () => {
  env = await setup();
  root = await signInRoot(env);
  admin = (await signInAdmin(env, root, 'Ari Accessory')).call;
});
afterAll(() => env.close());

const statusOf = async (id: string) => (await env.db.selectFrom('assets').select(['status', 'last_assigned_to', 'parent_asset_id']).where('id', '=', id).executeTakeFirstOrThrow());

async function approvedRequest(extra: Record<string, unknown> = {}) {
  const r = await submitRequest(env, extra);
  await root('POST', `/api/requests/${r.id}/approve`);
  return r;
}

describe('accessories linked to a laptop', () => {
  it('links a charger and a dock, and they go out and come back with the laptop', async () => {
    const laptop = await addAsset(root, 'Laptop');
    const charger = await addAsset(root, 'Charger');
    const dock = await addAsset(root, 'Dock');
    expect((await admin('POST', `/api/assets/${laptop.id}/accessories`, { accessoryId: charger.id })).statusCode).toBe(200);
    const linked = await admin('POST', `/api/assets/${laptop.id}/accessories`, { accessoryId: dock.id });
    expect(linked.json().accessories.map((a: { id: string }) => a.id).sort()).toEqual([charger.id, dock.id].sort());

    const r = await approvedRequest();
    const out = await admin('POST', `/api/requests/${r.id}/assign`, { assetId: laptop.id });
    expect(out.statusCode).toBe(200);
    expect(out.json().notes.join(' ')).toMatch(/Went out with it: .*Charger.*Dock|Went out with it: .*Dock.*Charger/);
    const employee = (await env.db.selectFrom('asset_requests').select('employee_id').where('id', '=', r.id).executeTakeFirstOrThrow()).employee_id;
    expect(await statusOf(charger.id)).toMatchObject({ status: 'ASSIGNED', last_assigned_to: employee, parent_asset_id: laptop.id });
    expect(await statusOf(dock.id)).toMatchObject({ status: 'ASSIGNED' });

    const back = await admin('POST', `/api/requests/${r.id}/return`, {});
    expect(back.json().notes.join(' ')).toMatch(/Back on the shelf with it/);
    expect(await statusOf(charger.id)).toMatchObject({ status: 'AVAILABLE', last_assigned_to: null, parent_asset_id: laptop.id });

    const profile = (await admin('GET', `/api/reports/assets/${laptop.id}`)).json();
    expect(profile.accessories).toHaveLength(2);
    const chargerProfile = (await admin('GET', `/api/reports/assets/${charger.id}`)).json();
    expect(chargerProfile.parent.id).toBe(laptop.id);
  });

  it('refuses to hand out a linked accessory on its own', async () => {
    const laptop = await addAsset(root, 'Laptop');
    const mouse = await addAsset(root, 'Mouse');
    await admin('POST', `/api/assets/${laptop.id}/accessories`, { accessoryId: mouse.id });
    const r = await approvedRequest({ category: 'Mouse' });
    const res = await admin('POST', `/api/requests/${r.id}/assign`, { assetId: mouse.id });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('LINKED_ACCESSORY');
  });

  it('checks what can be linked to what', async () => {
    const laptop = await addAsset(root, 'Laptop');
    const other = await addAsset(root, 'Laptop');
    const charger = await addAsset(root, 'Charger');
    const monitor = await addAsset(root, 'Monitor');
    expect((await admin('POST', `/api/assets/${laptop.id}/accessories`, { accessoryId: other.id })).statusCode).toBe(409);
    expect((await admin('POST', `/api/assets/${charger.id}/accessories`, { accessoryId: monitor.id })).statusCode).toBe(409);
    expect((await admin('POST', `/api/assets/${laptop.id}/accessories`, { accessoryId: laptop.id })).statusCode).toBe(409);
    expect((await admin('POST', `/api/assets/${laptop.id}/accessories`, { accessoryId: charger.id })).statusCode).toBe(200);
    // Linking twice to the same unit changes nothing; to another unit is refused.
    expect((await admin('POST', `/api/assets/${laptop.id}/accessories`, { accessoryId: charger.id })).statusCode).toBe(200);
    expect((await admin('POST', `/api/assets/${other.id}/accessories`, { accessoryId: charger.id })).statusCode).toBe(409);
    // An accessory that is out or in repair can't be linked.
    await admin('POST', `/api/assets/${monitor.id}/maintenance`, { note: 'Dead pixels' });
    expect((await admin('POST', `/api/assets/${laptop.id}/accessories`, { accessoryId: monitor.id })).statusCode).toBe(409);
  });

  it('no linking or unlinking while the laptop is out', async () => {
    const laptop = await addAsset(root, 'Laptop');
    const charger = await addAsset(root, 'Charger');
    const headset = await addAsset(root, 'Headset');
    await admin('POST', `/api/assets/${laptop.id}/accessories`, { accessoryId: charger.id });
    const r = await approvedRequest();
    await admin('POST', `/api/requests/${r.id}/assign`, { assetId: laptop.id });
    expect((await admin('POST', `/api/assets/${laptop.id}/accessories`, { accessoryId: headset.id })).statusCode).toBe(409);
    expect((await admin('DELETE', `/api/assets/${laptop.id}/accessories/${charger.id}`)).statusCode).toBe(409);
    await admin('POST', `/api/requests/${r.id}/return`, {});
    expect((await admin('DELETE', `/api/assets/${laptop.id}/accessories/${charger.id}`)).statusCode).toBe(200);
    expect((await statusOf(charger.id)).parent_asset_id).toBeNull();
  });

  it('scrapping the laptop brings its accessories back and unlinks them', async () => {
    const laptop = await addAsset(root, 'Laptop');
    const charger = await addAsset(root, 'Charger');
    await admin('POST', `/api/assets/${laptop.id}/accessories`, { accessoryId: charger.id });
    const r = await approvedRequest();
    await admin('POST', `/api/requests/${r.id}/assign`, { assetId: laptop.id });
    const res = await root('POST', `/api/assets/${laptop.id}/scrap`, { reason: 'Dropped' });
    expect(res.statusCode).toBe(200);
    expect(await statusOf(charger.id)).toMatchObject({ status: 'AVAILABLE', parent_asset_id: null });
  });

  it('an accessory in repair stays behind when the laptop goes out', async () => {
    const laptop = await addAsset(root, 'Laptop');
    const dock = await addAsset(root, 'Dock');
    await admin('POST', `/api/assets/${laptop.id}/accessories`, { accessoryId: dock.id });
    await admin('POST', `/api/assets/${dock.id}/maintenance`, { note: 'Port loose' });
    const r = await approvedRequest();
    const res = await admin('POST', `/api/requests/${r.id}/assign`, { assetId: laptop.id });
    expect(res.json().notes.join(' ')).toMatch(/is maintenance, so it did not go out/);
    expect((await statusOf(dock.id)).status).toBe('MAINTENANCE');
  });

  it('a replacement brings the old laptop’s accessories back to the shelf', async () => {
    const oldLaptop = await addAsset(root, 'Laptop');
    const charger = await addAsset(root, 'Charger');
    await admin('POST', `/api/assets/${oldLaptop.id}/accessories`, { accessoryId: charger.id });
    const first = await approvedRequest();
    await admin('POST', `/api/requests/${first.id}/assign`, { assetId: oldLaptop.id });
    const employeeId = (await env.db.selectFrom('asset_requests').select('employee_id').where('id', '=', first.id).executeTakeFirstOrThrow()).employee_id;
    const second = await approvedRequest({ type: 'REPLACEMENT', replacementServiceId: oldLaptop.service_id, employeeId });
    const newLaptop = await addAsset(root, 'Laptop');
    expect((await admin('POST', `/api/requests/${second.id}/assign`, { assetId: newLaptop.id })).statusCode).toBe(200);
    expect(await statusOf(charger.id)).toMatchObject({ status: 'AVAILABLE', parent_asset_id: oldLaptop.id });
  });

  it('an edit that would make a linked unit the wrong kind is refused', async () => {
    const laptop = await addAsset(root, 'Laptop');
    const charger = await addAsset(root, 'Charger');
    await admin('POST', `/api/assets/${laptop.id}/accessories`, { accessoryId: charger.id });
    const propose = await admin('POST', `/api/assets/${laptop.id}/revisions`, {
      brand: 'Dell', model: 'Latitude 5440', category: 'Monitor', serial_number: laptop.serial_number, service_id: laptop.service_id, specs: 'i5 / 16GB', purchase_date: '2024-03-31',
    });
    expect(propose.statusCode).toBe(201);
    const res = await root('POST', `/api/revisions/${propose.json().revision.id}/approve`);
    expect(res.statusCode).toBe(409);
  });

  it('race: hand-over and unlinking at the same moment never leave an accessory out but unlinked', async () => {
    for (let round = 0; round < 8; round++) {
      const laptop = await addAsset(root, 'Laptop');
      const charger = await addAsset(root, 'Charger');
      await admin('POST', `/api/assets/${laptop.id}/accessories`, { accessoryId: charger.id });
      const r = await approvedRequest();
      await Promise.all([
        admin('POST', `/api/requests/${r.id}/assign`, { assetId: laptop.id }),
        admin('DELETE', `/api/assets/${laptop.id}/accessories/${charger.id}`),
      ]);
      const c = await statusOf(charger.id);
      // Either it went out still linked, or it was unlinked first and stayed on the shelf.
      expect([`${c.status}:${c.parent_asset_id === laptop.id}`], `round ${round}`).toSatisfy(
        ([v]: string[]) => v === 'ASSIGNED:true' || v === 'AVAILABLE:false',
      );
    }
  });

  it('only signed-in staff can link, and the audit log says who did it', async () => {
    const events = await env.db
      .selectFrom('audit_events')
      .selectAll()
      .where('entity_type', '=', 'assets')
      .where('action', '=', 'update')
      .execute();
    const links = events.filter((e) => e.after && 'parent_asset_id' in e.after);
    expect(links.length).toBeGreaterThan(5);
    expect(links.every((e) => e.actor_type === 'user')).toBe(true);
  });
});
