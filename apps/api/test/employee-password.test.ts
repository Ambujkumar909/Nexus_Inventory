// Password sign-in for the employee directory: one password per person, the
// same guess limit as staff, and roles shown from staff accounts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { client, employeeCookie, ROOT, setup, signInAdmin, signInRoot, type Call, type TestEnv } from './helpers';

let env: TestEnv;
let root: Call;
let maya: { id: string };
const signIn = (email: string, password: string) => client(env.app)('POST', '/api/public/employee/sign-in', { email, password });

beforeAll(async () => {
  env = await setup({ RATE_LIMIT_ENABLED: 'true' });
  root = await signInRoot(env);
  maya = (await root('POST', '/api/employees', { employeeId: 'E-77', name: 'Maya Rao', email: 'maya.rao@nexus.test', department: 'Finance' })).json().employee;
  await root('POST', '/api/employees', { employeeId: ROOT.employeeId, name: ROOT.name, email: ROOT.email });
});
afterAll(() => env.close());

describe('employee passwords', () => {
  it('nobody signs in before a password is set, and the answer is the same as for a stranger', async () => {
    const noPassword = await signIn('maya.rao@nexus.test', 'Anything-at-all-1');
    const stranger = await signIn('nobody@nexus.test', 'Anything-at-all-1');
    expect([noPassword.statusCode, stranger.statusCode]).toEqual([401, 401]);
    expect(noPassword.json().message).toBe(stranger.json().message);
  });

  it('a Root sets a password; weak ones are refused; the employee then signs in', async () => {
    expect((await root('POST', `/api/employees/${maya.id}/password`, { password: 'short' })).statusCode).toBe(400);
    expect((await root('POST', `/api/employees/${maya.id}/password`, { password: 'password1234' })).statusCode).toBe(400);
    expect((await root('POST', `/api/employees/${maya.id}/password`, { password: 'Copper-Kettle-Rain-42' })).statusCode).toBe(204);
    const res = await signIn('Maya.Rao@nexus.test', 'Copper-Kettle-Rain-42');
    expect(res.statusCode).toBe(204);
    const me = await client(env.app, employeeCookie(res))('GET', '/api/employee/me');
    expect(me.json().employee.employeeId).toBe('E-77');
  });

  it('an Admin can set an employee password too, but not a staff one, and an employee cannot', async () => {
    const { call: admin } = await signInAdmin(env, root, 'Ada Admin');
    const other = (await root('POST', '/api/employees', { employeeId: 'E-78', name: 'Omar Shah', email: 'omar.shah@nexus.test' })).json().employee;
    expect((await admin('POST', `/api/employees/${other.id}/password`, { password: 'Copper-Kettle-Rain-43' })).statusCode).toBe(204);
    expect((await signIn('omar.shah@nexus.test', 'Copper-Kettle-Rain-43')).statusCode).toBe(204);
    const rootRow = (await root('GET', '/api/employees?q=rita')).json().items[0];
    expect((await admin('POST', `/api/employees/${rootRow.id}/password`, { password: 'Copper-Kettle-Rain-45' })).statusCode).toBe(400);
    const emp = client(env.app, employeeCookie(await signIn('omar.shah@nexus.test', 'Copper-Kettle-Rain-43')));
    expect((await emp('POST', `/api/employees/${maya.id}/password`, { password: 'Copper-Kettle-Rain-46' })).statusCode).toBe(401);
  });

  it('staff in the directory use their staff password, and theirs cannot be set here', async () => {
    expect((await signIn(ROOT.email, ROOT.password)).statusCode).toBe(204);
    const rootRow = (await root('GET', '/api/employees?q=rita')).json().items[0];
    expect(rootRow).toMatchObject({ role: 'ROOT', has_password: true });
    expect((await root('POST', `/api/employees/${rootRow.id}/password`, { password: 'Copper-Kettle-Rain-44' })).statusCode).toBe(400);
  });

  it('the list shows roles and who can sign in, never a hash', async () => {
    const body = (await root('GET', '/api/employees')).json();
    const m = body.items.find((e: { email: string }) => e.email === 'maya.rao@nexus.test');
    expect(m).toMatchObject({ role: 'EMPLOYEE', has_password: true });
    expect(JSON.stringify(body)).not.toMatch(/argon2|password_hash/);
  });

  it('an employee changes their password; other sessions end, this one stays', async () => {
    const a = client(env.app, employeeCookie(await signIn('maya.rao@nexus.test', 'Copper-Kettle-Rain-42')));
    const b = client(env.app, employeeCookie(await signIn('maya.rao@nexus.test', 'Copper-Kettle-Rain-42')));
    expect((await a('POST', '/api/employee/password', { currentPassword: 'wrong-one', newPassword: 'Silver-Lantern-Moss-9' })).statusCode).toBe(400);
    expect((await a('POST', '/api/employee/password', { currentPassword: 'Copper-Kettle-Rain-42', newPassword: 'Silver-Lantern-Moss-9' })).statusCode).toBe(204);
    expect((await a('GET', '/api/employee/me')).statusCode).toBe(200);
    expect((await b('GET', '/api/employee/me')).statusCode).toBe(401);
    expect((await signIn('maya.rao@nexus.test', 'Copper-Kettle-Rain-42')).statusCode).toBe(401);
    expect((await signIn('maya.rao@nexus.test', 'Silver-Lantern-Moss-9')).statusCode).toBe(204);
  });

  it('someone who has left cannot sign in', async () => {
    await root('POST', `/api/employees/${maya.id}/status`, { status: 'LEFT' });
    expect((await signIn('maya.rao@nexus.test', 'Silver-Lantern-Moss-9')).statusCode).toBe(401);
    await root('POST', `/api/employees/${maya.id}/status`, { status: 'ACTIVE' });
  });

  it('guesses stop after 10, then a token comes back with time', async () => {
    await env.pool.query('DELETE FROM rate_limit_buckets');
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) codes.push((await signIn('maya.rao@nexus.test', `guess-${i}-wrong`)).statusCode);
    expect(codes.slice(0, 10)).toEqual(Array(10).fill(401));
    expect(codes[10]).toBe(429);
    await env.pool.query("UPDATE rate_limit_buckets SET updated_at = updated_at - interval '91 seconds' WHERE key = 'account maya.rao@nexus.test'");
    expect((await signIn('maya.rao@nexus.test', 'Silver-Lantern-Moss-9')).statusCode).toBe(204);
  });
});
