// Adding people, giving and taking staff access from the directory, and deleting
// people: who may do what, one password per person, and every change in the audit log.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addAsset, client, employeeCookie, sessionCookie, setup, signInAdmin, signInRoot, type Call, type TestEnv } from './helpers';

let env: TestEnv;
let root: Call;
let admin: Call;
let adminEmail: string;
let n = 0;
const PW = 'Quiet-Harbour-Lamp-58';

const add = (who: Call, password?: string) => {
  n += 1;
  return who('POST', '/api/employees', { employeeId: `AC-${n}`, name: `Person ${n}`, email: `person${n}@corp.test`, department: 'Ops', ...(password ? { password } : {}) });
};
const empSignIn = (email: string, password = PW) => client(env.app)('POST', '/api/public/employee/sign-in', { email, password });
const staffSignIn = (email: string, password = PW) => client(env.app)('POST', '/api/auth/sign-in', { email, password });
const roleOf = async (id: string) => ((await root('GET', '/api/employees?pageSize=100')).json().items as { id: string; role: string }[]).find((e) => e.id === id)?.role;

beforeAll(async () => {
  env = await setup();
  root = await signInRoot(env);
  const a = await signInAdmin(env, root, 'Ada Admin');
  admin = a.call;
  adminEmail = a.email;
});
afterAll(() => env.close());

describe('adding people', () => {
  it('an Admin adds someone with a first password, and they sign in at once', async () => {
    const res = await add(admin, PW);
    expect(res.statusCode).toBe(201);
    expect(JSON.stringify(res.json())).not.toMatch(/argon2|password/);
    expect((await empSignIn(res.json().employee.email)).statusCode).toBe(204);
  });

  it('a weak first password is refused and nobody is added', async () => {
    const before = (await root('GET', '/api/employees?pageSize=100')).json().total;
    expect((await add(admin, 'password1234')).statusCode).toBe(400);
    expect((await root('GET', '/api/employees?pageSize=100')).json().total).toBe(before);
  });

  it('without a password they are added and cannot sign in yet', async () => {
    const res = await add(admin);
    expect(res.statusCode).toBe(201);
    expect((await empSignIn(res.json().employee.email)).statusCode).toBe(401);
  });
});

describe('staff access from the directory', () => {
  it('an Admin makes an employee an Admin; they keep one password for both sign-ins', async () => {
    const p = (await add(admin, PW)).json().employee;
    expect((await admin('POST', `/api/employees/${p.id}/access`, { access: 'ADMIN' })).statusCode).toBe(200);
    expect(await roleOf(p.id)).toBe('ADMIN');
    expect((await staffSignIn(p.email)).statusCode).toBe(200);
    expect((await empSignIn(p.email)).statusCode).toBe(204);
    const row = await env.owner.query('select password_hash from employees where id = $1', [p.id]);
    expect(row.rows[0].password_hash).toBeNull();
  });

  it('an Admin cannot make a Root, change an existing staff account, or take access away', async () => {
    const p = (await add(admin, PW)).json().employee;
    expect((await admin('POST', `/api/employees/${p.id}/access`, { access: 'ROOT' })).statusCode).toBe(403);
    await root('POST', `/api/employees/${p.id}/access`, { access: 'ADMIN' });
    expect((await admin('POST', `/api/employees/${p.id}/access`, { access: 'ROOT' })).statusCode).toBe(403);
    expect((await admin('POST', `/api/employees/${p.id}/access`, { access: 'EMPLOYEE' })).statusCode).toBe(403);
    expect(await roleOf(p.id)).toBe('ADMIN');
  });

  it('a Root promotes to Root and demotes back to Employee; staff sign-in ends, the password stays', async () => {
    const p = (await add(root, PW)).json().employee;
    expect((await root('POST', `/api/employees/${p.id}/access`, { access: 'ROOT' })).statusCode).toBe(200);
    expect(await roleOf(p.id)).toBe('ROOT');
    const staff = client(env.app, sessionCookie(await staffSignIn(p.email)));
    expect((await staff('GET', '/api/users')).statusCode).toBe(200);

    expect((await root('POST', `/api/employees/${p.id}/access`, { access: 'EMPLOYEE' })).statusCode).toBe(200);
    expect(await roleOf(p.id)).toBe('EMPLOYEE');
    expect((await staff('GET', '/api/auth/me')).statusCode).toBe(401);
    expect((await staffSignIn(p.email)).statusCode).toBe(401);
    expect((await empSignIn(p.email)).statusCode).toBe(204);
  });

  it('nobody can give access before a password is set, change their own access, or touch someone who left', async () => {
    const noPw = (await add(root)).json().employee;
    expect((await root('POST', `/api/employees/${noPw.id}/access`, { access: 'ADMIN' })).statusCode).toBe(400);

    const self = (await root('POST', '/api/employees', { employeeId: 'ADA-1', name: 'Ada Admin', email: adminEmail })).json().employee;
    expect((await admin('POST', `/api/employees/${self.id}/access`, { access: 'EMPLOYEE' })).statusCode).toBe(403);
    expect((await root('POST', `/api/employees/${self.id}/access`, { access: 'ROOT' })).statusCode).toBe(200);

    const gone = (await add(root, PW)).json().employee;
    await root('POST', `/api/employees/${gone.id}/status`, { status: 'LEFT' });
    expect((await root('POST', `/api/employees/${gone.id}/access`, { access: 'ADMIN' })).statusCode).toBe(409);
  });

  it('every change is in the audit log with who made it, and no password is in it', async () => {
    const p = (await add(admin, PW)).json().employee;
    await root('POST', `/api/employees/${p.id}/access`, { access: 'ADMIN' });
    await root('POST', `/api/employees/${p.id}/access`, { access: 'EMPLOYEE' });
    const ev = await env.owner.query<{ action: string; entity_type: string; actor_type: string; actor_name: string; after: unknown; before: unknown }>(
      `select action, entity_type, actor_type, actor_name, after, before from audit_events
        where (entity_type = 'employees' and entity_id = $1) or (entity_type = 'users' and (after->>'email' = $2 or before->>'email' = $2))
        order by id`,
      [p.id, p.email],
    );
    const seen = ev.rows.map((r) => `${r.entity_type} ${r.action}`);
    expect(seen).toContain('employees create');
    expect(seen).toContain('users create');
    expect(seen).toContain('users delete');
    expect(ev.rows.every((r) => r.actor_type === 'user' && r.actor_name)).toBe(true);
    expect(JSON.stringify(ev.rows)).not.toMatch(/argon2/);
  });
});

describe('deleting people', () => {
  it('an Admin deletes an employee; their sign-in ends', async () => {
    const p = (await add(admin, PW)).json().employee;
    const emp = client(env.app, employeeCookie(await empSignIn(p.email)));
    expect((await admin('DELETE', `/api/employees/${p.id}`)).statusCode).toBe(204);
    expect((await emp('GET', '/api/employee/me')).statusCode).toBe(401);
    expect((await empSignIn(p.email)).statusCode).toBe(401);
  });

  it('staff must be made an Employee first, and someone holding a device stays', async () => {
    const staffer = (await add(root, PW)).json().employee;
    await root('POST', `/api/employees/${staffer.id}/access`, { access: 'ADMIN' });
    expect((await admin('DELETE', `/api/employees/${staffer.id}`)).statusCode).toBe(409);

    const holder = (await add(root, PW)).json().employee;
    const emp = client(env.app, employeeCookie(await empSignIn(holder.email)));
    const req = (await emp('POST', '/api/employee/requests', { type: 'PERMANENT', category: 'Laptop', reason: 'Laptop for the new role' })).json();
    const unit = await addAsset(root, 'Laptop');
    expect((await admin('POST', `/api/requests/${req.id}/approve`)).statusCode).toBe(200);
    expect((await admin('POST', `/api/requests/${req.id}/assign`, { assetId: unit.id })).statusCode).toBe(200);
    const res = await admin('DELETE', `/api/employees/${holder.id}`);
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/still with this person/);
  });
});

describe('only people in the employee list can sign in as employees', () => {
  const linkFor = (email: string) => client(env.app)('POST', '/api/public/employee/sign-in-link', { email });
  const outboxTo = async (email: string) =>
    Number((await env.owner.query<{ n: string }>('select count(*) as n from email_outbox where lower(to_address) = lower($1)', [email])).rows[0]!.n);

  it('an email not in the list gets the same answer, no email, and no sign-in', async () => {
    const stranger = 'not.in.directory@corp.test';
    const known = (await add(root, PW)).json().employee;
    const a = await linkFor(stranger);
    const b = await linkFor(known.email);
    expect([a.statusCode, b.statusCode]).toEqual([202, 202]);
    expect(a.json()).toEqual(b.json());
    expect(await outboxTo(stranger)).toBe(0);
    expect(await outboxTo(known.email)).toBe(1);
    for (const password of [PW, 'Any-Other-Pass-2026', '']) {
      const res = await empSignIn(stranger, password);
      expect([400, 401]).toContain(res.statusCode);
      expect(res.cookies.find((c) => c.name === 'nexus_employee')).toBeUndefined();
    }
  });

  it('a staff account that is not in the list cannot sign in as an employee', async () => {
    const other = await signInAdmin(env, root, 'Otto Other');
    expect((await empSignIn(other.email, 'Tidy-Lantern-4821')).statusCode).toBe(401);
    await linkFor(other.email);
    expect(await outboxTo(other.email)).toBe(0);
  });

  it('someone deleted or marked as left gets no link and no sign-in', async () => {
    const gone = (await add(root, PW)).json().employee;
    const left = (await add(root, PW)).json().employee;
    await admin('DELETE', `/api/employees/${gone.id}`);
    await root('POST', `/api/employees/${left.id}/status`, { status: 'LEFT' });
    for (const p of [gone, left]) {
      await linkFor(p.email);
      expect(await outboxTo(p.email)).toBe(0);
      expect((await empSignIn(p.email)).statusCode).toBe(401);
    }
  });
});

describe('a sign-in racing a removal never gets a confusing answer', () => {
  it('staff sign-in at the moment of a demotion: signed in or refused, never a conflict', async () => {
    for (let i = 0; i < 10; i++) {
      const p = (await add(root, PW)).json().employee;
      await root('POST', `/api/employees/${p.id}/access`, { access: 'ADMIN' });
      const [a, b, demote] = await Promise.all([staffSignIn(p.email), staffSignIn(p.email), root('POST', `/api/employees/${p.id}/access`, { access: 'EMPLOYEE' })]);
      expect(demote.statusCode).toBe(200);
      for (const r of [a, b]) expect([200, 401], r.body).toContain(r.statusCode);
    }
  });

  it('employee sign-in at the moment of a delete: signed in or refused, never a conflict', async () => {
    for (let i = 0; i < 10; i++) {
      const p = (await add(root, PW)).json().employee;
      const [a, b, del] = await Promise.all([empSignIn(p.email), empSignIn(p.email), admin('DELETE', `/api/employees/${p.id}`)]);
      expect(del.statusCode).toBe(204);
      for (const r of [a, b]) expect([204, 401], r.body).toContain(r.statusCode);
    }
  });
});
