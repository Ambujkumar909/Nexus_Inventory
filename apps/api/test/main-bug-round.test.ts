// Bugs found on main after the redesign merge (Dec 17 bug round). Each test failed before its fix.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { upsertSuperAdmin } from '../src/modules/identity';
import { addAsset, brokenRules, client, employeeCookie, sessionCookie, setup, signInAdmin, signInRoot, submitRequest, type Call, type TestEnv } from './helpers';

let env: TestEnv;
let root: Call;
let admin: Call;
let n = 0;
const PW = 'Quiet-Harbour-Lamp-58';
const ATTACKER_PW = 'Copper-Field-Nine-77';
const OWNER = { email: 'hidden.owner@corp.test', name: 'Olive Owner', employeeId: 'SA-1', password: 'Owner-Keeps-Quiet-31' };

const add = (who: Call, password?: string, email?: string) => {
  n += 1;
  return who('POST', '/api/employees', {
    employeeId: `BR-${n}`,
    name: `Person ${n}`,
    email: email ?? `round${n}@corp.test`,
    department: 'Ops',
    ...(password ? { password } : {}),
  });
};
const empSignIn = (email: string, password = PW) => client(env.app)('POST', '/api/public/employee/sign-in', { email, password });
const staffSignIn = (email: string, password = PW) => client(env.app)('POST', '/api/auth/sign-in', { email, password });
const signUp = (email: string, employeeId: string, password = ATTACKER_PW) =>
  client(env.app)('POST', '/api/auth/sign-up', { name: 'Mallory', employeeId, email, mobileNumber: '9876543210', password });

beforeAll(async () => {
  env = await setup();
  await upsertSuperAdmin(env.db, OWNER);
  root = await signInRoot(env);
  admin = (await signInAdmin(env, root, 'Ada Admin')).call;
});
afterAll(() => env.close());

describe('a public sign-up for someone in the directory can not take over their account', () => {
  it('a Root making them staff gives them their own password, not the sign-up password', async () => {
    const p = (await add(root, PW)).json().employee;
    expect((await signUp(p.email, 'MALLORY-1')).statusCode).toBe(201);
    expect((await root('POST', `/api/employees/${p.id}/access`, { access: 'ADMIN' })).statusCode).toBe(200);
    expect((await staffSignIn(p.email, ATTACKER_PW)).statusCode).toBe(401);
    expect((await empSignIn(p.email, ATTACKER_PW)).statusCode).toBe(401);
    expect((await staffSignIn(p.email)).statusCode).toBe(200);
    expect((await empSignIn(p.email)).statusCode).toBe(204);
  });

  it('a sign-up that took their employee ID does not stop a Root making them staff', async () => {
    const p = (await add(root, PW)).json().employee;
    expect((await signUp(`squatter${n}@corp.test`, p.employee_id)).statusCode).toBe(201);
    expect((await root('POST', `/api/employees/${p.id}/access`, { access: 'ADMIN' })).statusCode).toBe(200);
    expect((await staffSignIn(p.email)).statusCode).toBe(200);
  });

  it('making them an Employee does not hand them the sign-up password', async () => {
    const p = (await add(root)).json().employee;
    expect((await signUp(p.email, `MALLORY-${n}`)).statusCode).toBe(201);
    expect((await root('POST', `/api/employees/${p.id}/access`, { access: 'EMPLOYEE' })).statusCode).toBe(200);
    expect((await empSignIn(p.email, ATTACKER_PW)).statusCode).toBe(401);
    const row = await env.owner.query('select password_hash from employees where id = $1', [p.id]);
    expect(row.rows[0].password_hash).toBeNull();
  });
});

describe('the hidden Super Admin answers like anyone else in the directory', () => {
  it('adding their email with a password is accepted like any new person, and the password does nothing', async () => {
    const res = await add(admin, PW, OWNER.email);
    expect(res.statusCode).toBe(201);
    // They still sign in with their own password only.
    expect((await empSignIn(OWNER.email, PW)).statusCode).toBe(401);
    expect((await empSignIn(OWNER.email, OWNER.password)).statusCode).toBe(204);
  });

  it('their directory row shows as an Employee and can be given a password or deleted like any other', async () => {
    const list = (await admin('GET', `/api/employees?q=${encodeURIComponent(OWNER.email)}`)).json().items as { id: string; role: string }[];
    expect(list).toHaveLength(1);
    expect(list[0]!.role).toBe('EMPLOYEE');
    const id = list[0]!.id;
    expect((await admin('POST', `/api/employees/${id}/password`, { password: 'Another-Plain-Pass-42' })).statusCode).toBe(204);
    expect((await root('POST', `/api/employees/${id}/access`, { access: 'EMPLOYEE' })).statusCode).toBe(200);
    expect((await admin('DELETE', `/api/employees/${id}`)).statusCode).toBe(204);
    // The Super Admin itself is untouched.
    expect((await staffSignIn(OWNER.email, OWNER.password)).statusCode).toBe(200);
  });
});

describe('one guess limit per person', () => {
  it('staff sign-in and employee sign-in share one bucket for the same password', async () => {
    const limited = await setup({ RATE_LIMIT_ENABLED: 'true' });
    try {
      const r = await signInRoot(limited);
      const p = (await r('POST', '/api/employees', { employeeId: 'BK-1', name: 'Bucket Person', email: 'bucket@corp.test', password: PW })).json().employee;
      await r('POST', `/api/employees/${p.id}/access`, { access: 'ROOT' });
      const codes: number[] = [];
      for (let i = 0; i < 6; i++) codes.push((await client(limited.app)('POST', '/api/auth/sign-in', { email: p.email, password: `wrong-${i}-guess` })).statusCode);
      for (let i = 0; i < 5; i++) codes.push((await client(limited.app)('POST', '/api/public/employee/sign-in', { email: p.email, password: `wrong-${i}-guess` })).statusCode);
      expect(codes.slice(0, 10)).toEqual(Array(10).fill(401));
      expect(codes[10]).toBe(429);
    } finally {
      await limited.close();
    }
  });
});

describe('staff password changes end employee-portal sign-ins made with the old one', () => {
  const makeStaff = async () => {
    const p = (await add(root, PW)).json().employee;
    await root('POST', `/api/employees/${p.id}/access`, { access: 'ADMIN' });
    const emp = client(env.app, employeeCookie(await empSignIn(p.email)));
    expect((await emp('GET', '/api/employee/me')).statusCode).toBe(200);
    return { p, emp };
  };

  it('changing the staff password', async () => {
    const { p, emp } = await makeStaff();
    const staff = client(env.app, sessionCookie(await staffSignIn(p.email)));
    expect((await staff('POST', '/api/auth/password', { currentPassword: PW, newPassword: 'Fresh-Copper-Field-63' })).statusCode).toBe(204);
    expect((await emp('GET', '/api/employee/me')).statusCode).toBe(401);
  });

  it('suspending the staff account', async () => {
    const { p, emp } = await makeStaff();
    const id = (await env.db.selectFrom('users').select('id').where('email', '=', p.email).executeTakeFirstOrThrow()).id;
    expect((await root('PATCH', `/api/users/${id}/approval`, { approved: false })).statusCode).toBe(200);
    expect((await emp('GET', '/api/employee/me')).statusCode).toBe(401);
  });
});

describe('removing a staff account from the Users page keeps the person’s password', () => {
  it('they still sign in as an employee with it', async () => {
    const p = (await add(root, PW)).json().employee;
    await root('POST', `/api/employees/${p.id}/access`, { access: 'ADMIN' });
    const id = (await env.db.selectFrom('users').select('id').where('email', '=', p.email).executeTakeFirstOrThrow()).id;
    expect((await root('DELETE', `/api/users/${id}`)).statusCode).toBe(204);
    expect((await empSignIn(p.email)).statusCode).toBe(204);
  });
});

describe('set password racing a grant of staff access', () => {
  it('never answers 204 for a password that then does not work', async () => {
    for (let round = 0; round < 8; round++) {
      const p = (await add(root, PW)).json().employee;
      const next = `Racing-Pass-Word-${round}9`;
      const [grant, set] = await Promise.all([
        root('POST', `/api/employees/${p.id}/access`, { access: 'ADMIN' }),
        admin('POST', `/api/employees/${p.id}/password`, { password: next }),
      ]);
      expect(grant.statusCode).toBe(200);
      const row = await env.owner.query('select password_hash from employees where id = $1', [p.id]);
      expect(row.rows[0].password_hash, `round ${round}: stray employee password`).toBeNull();
      if (set.statusCode === 204) {
        // The set won the race: the grant took the new password to the staff account.
        expect((await staffSignIn(p.email, next)).statusCode).toBe(200);
      } else {
        expect(set.statusCode).toBe(400);
      }
    }
  });
});

describe('two Roots changing each other at once', () => {
  it('both get a real answer, never a busy error', async () => {
    for (let round = 0; round < 6; round++) {
      const a = (await add(root, PW)).json().employee;
      const b = (await add(root, PW)).json().employee;
      await root('POST', `/api/employees/${a.id}/access`, { access: 'ROOT' });
      await root('POST', `/api/employees/${b.id}/access`, { access: 'ROOT' });
      const callA = client(env.app, sessionCookie(await staffSignIn(a.email)));
      const callB = client(env.app, sessionCookie(await staffSignIn(b.email)));
      const codes = (
        await Promise.all([
          callA('POST', `/api/employees/${b.id}/access`, { access: 'ADMIN' }),
          callB('POST', `/api/employees/${a.id}/access`, { access: 'ADMIN' }),
        ])
      ).map((r) => r.statusCode);
      expect(codes.every((c) => c === 200 || c === 403), `round ${round}: ${codes}`).toBe(true);
      expect(codes).toContain(200);
    }
  });
});

describe('deleting someone with a request still open', () => {
  it('is refused, so no device can go out to someone who is no longer in the directory', async () => {
    const p = (await add(root, PW)).json().employee;
    const emp = client(env.app, employeeCookie(await empSignIn(p.email)));
    const req = (await emp('POST', '/api/employee/requests', { type: 'PERMANENT', category: 'Laptop', reason: 'Laptop for work' })).json();
    expect((await admin('POST', `/api/requests/${req.id}/approve`)).statusCode).toBe(200);
    const res = await admin('DELETE', `/api/employees/${p.id}`);
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/still open/);
    const unit = await addAsset(root, 'Laptop');
    expect((await admin('POST', `/api/requests/${req.id}/assign`, { assetId: unit.id })).statusCode).toBe(200);
  });
});

describe('staff entries in the directory', () => {
  const staffer = async () => {
    const p = (await add(root, PW)).json().employee;
    await root('POST', `/api/employees/${p.id}/access`, { access: 'ADMIN' });
    return p;
  };

  it('can not be marked as left while they keep the admin console', async () => {
    const p = await staffer();
    const res = await root('POST', `/api/employees/${p.id}/status`, { status: 'LEFT' });
    expect(res.statusCode).toBe(409);
    expect((await staffSignIn(p.email)).statusCode).toBe(200);
  });

  it('can not have their email changed away from their staff sign-in', async () => {
    const p = await staffer();
    const res = await root('PATCH', `/api/employees/${p.id}`, { employeeId: p.employee_id, name: p.name, email: `moved${n}@corp.test`, department: 'Ops' });
    expect(res.statusCode).toBe(409);
    // Other fields still change.
    expect((await root('PATCH', `/api/employees/${p.id}`, { employeeId: p.employee_id, name: 'Renamed Person', email: p.email, department: 'Ops' })).statusCode).toBe(200);
  });
});

describe('edit approvals', () => {
  const edit = (unit: { serial_number: string; service_id: string }, changes: Record<string, unknown>) => ({
    brand: 'Dell',
    model: 'Latitude 5440',
    category: 'Laptop',
    serial_number: unit.serial_number,
    service_id: unit.service_id,
    specs: 'i5 / 16GB',
    purchase_date: '2024-03-31',
    ...changes,
  });
  const loanOut = async (unit: { id: string }) => {
    const r = await submitRequest(env);
    expect((await root('POST', `/api/requests/${r.id}/approve`, {})).statusCode).toBe(200);
    expect((await root('POST', `/api/requests/${r.id}/assign`, { assetId: unit.id })).statusCode).toBe(200);
  };

  it('a device out on loan keeps its category: the edit is refused when proposed and when applied', async () => {
    const unit = await addAsset(root);
    const early = (await admin('POST', `/api/assets/${unit.id}/revisions`, edit(unit, { category: 'Monitor' }))).json().revision;
    await loanOut(unit);
    const late = await admin('POST', `/api/assets/${unit.id}/revisions`, edit(unit, { category: 'Monitor' }));
    expect(late.statusCode).toBe(409);
    expect(late.json().message).toMatch(/out on loan as a Laptop/);
    const apply = await root('POST', `/api/revisions/${early.id}/approve`);
    expect(apply.statusCode).toBe(409);
    expect((await root('GET', `/api/assets/${unit.id}`)).json().asset.category).toBe('Laptop');
    // Other fields still change while it is out.
    const specs = (await admin('POST', `/api/assets/${unit.id}/revisions`, edit(unit, { specs: 'i7 / 32GB' }))).json().revision;
    expect((await root('POST', `/api/revisions/${specs.id}/approve`)).statusCode).toBe(200);
    expect(await brokenRules(env)).toEqual([]);
  });

  it('a device on the shelf still changes category, and a rejected edit keeps its reason and changes nothing', async () => {
    const unit = await addAsset(root);
    const move = (await admin('POST', `/api/assets/${unit.id}/revisions`, edit(unit, { category: 'Monitor' }))).json().revision;
    expect((await root('POST', `/api/revisions/${move.id}/approve`)).statusCode).toBe(200);
    expect((await root('GET', `/api/assets/${unit.id}`)).json().asset.category).toBe('Monitor');

    const wrong = (await admin('POST', `/api/assets/${unit.id}/revisions`, edit(unit, { category: 'Monitor', specs: 'Made up' }))).json().revision;
    const rejected = await root('POST', `/api/revisions/${wrong.id}/reject`, { reason: 'Specs not checked' });
    expect(rejected.statusCode).toBe(200);
    expect(rejected.json().revision).toMatchObject({ status: 'REJECTED', rejection_reason: 'Specs not checked', reviewed_by_name: expect.any(String) });
    expect((await root('POST', `/api/revisions/${wrong.id}/reject`, { reason: 'Again' })).statusCode).toBe(409);
    expect((await root('POST', `/api/revisions/${wrong.id}/approve`)).statusCode).toBe(409);
    expect((await root('GET', `/api/assets/${unit.id}`)).json().asset.specs).not.toBe('Made up');
  });

  it('scrapping a device, alone or in bulk, closes the edits still waiting on it', async () => {
    const one = await addAsset(root);
    const two = await addAsset(root);
    const waiting = await Promise.all([
      root('POST', `/api/assets/${one.id}/revisions`, edit(one, { specs: 'Root edit' })),
      admin('POST', `/api/assets/${one.id}/revisions`, edit(one, { specs: 'Admin edit' })),
      admin('POST', `/api/assets/${two.id}/revisions`, edit(two, { specs: 'Admin edit' })),
    ]);
    expect((await root('POST', `/api/assets/${one.id}/scrap`, { reason: 'Broken screen' })).statusCode).toBe(200);
    expect((await root('POST', '/api/bulk/scrap', { assetIds: [two.id], reason: 'Water damage' })).statusCode).toBe(200);
    for (const w of waiting) {
      const again = await root('POST', `/api/revisions/${w.json().revision.id}/approve`);
      expect(again.statusCode).toBe(409);
      expect(again.json().message).toMatch(/already stale/);
    }
    expect(await brokenRules(env)).toEqual([]);
  });
});
