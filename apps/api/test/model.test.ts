import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addAsset, brokenRules, client, deliverEmails, employeeCookie, linkToken, setup, signInAdmin, signInEmployee, signInRoot, type Call, type TestEnv } from './helpers';

/**
 * Model-based testing: fast-check generates long random sequences of real
 * actions (requests, approvals, single and bulk hand-overs, returns, scraps,
 * accessories, repairs, offboardings, people leaving), runs them against the
 * real API, sometimes several at once, and checks after every sequence that
 * nothing answered 500 and every data rule in load/invariants.sql holds.
 * A failure is shrunk by fast-check to the shortest sequence that breaks.
 */
let env: TestEnv;
let root: Call;
let admin: Call;
const people = ['M-ANA', 'M-BEN', 'M-CAI', 'M-DEV', 'M-EVE', 'M-FAY', 'M-GUS', 'M-HAL', 'M-IVY', 'M-JON'];
let employees: Call[];
const signedIn = people.slice(0, 2);

/** A signed-in employee call; signs them in again with a fresh link if their session ended (they left, for example). */
async function asEmployee(i: number, method: string, url: string, body?: unknown) {
  const n = i % employees.length;
  let res = await employees[n]!(method as never, url, body as never);
  if (res.statusCode !== 401) return res;
  const email = `${signedIn[n]!.toLowerCase()}@corp.test`;
  // Pretend 15 minutes passed, so the 3-links-per-15-minutes limit doesn't lock the model out.
  await env.db.deleteFrom('rate_limit_buckets' as never).execute();
  const ask = await client(env.app)('POST', '/api/public/employee/sign-in-link', { email });
  if (ask.statusCode !== 202) return res;
  const mail = (await deliverEmails(env)).find((m) => m.to === email && /token=/.test(m.text));
  if (!mail) return res; // they have left, so no link: 401 was right
  const s = await client(env.app)('POST', '/api/public/employee/session', { token: linkToken(mail.text) });
  if (s.statusCode >= 300) return s; // another step asked for a newer link at the same moment
  employees[n] = client(env.app, employeeCookie(s));
  res = await employees[n]!(method as never, url, body as never);
  return res;
}

beforeAll(async () => {
  env = await setup({ DB_POOL_MAX: '20', RATE_LIMIT_ENABLED: 'false' });
  root = await signInRoot(env);
  admin = (await signInAdmin(env, root, 'Model Admin')).call;
  employees = [];
  for (const id of people.slice(0, 2)) employees.push((await signInEmployee(env, root, { employeeId: id, email: `${id.toLowerCase()}@corp.test`, name: `Person ${id}` })).call);
});
afterAll(() => env.close());

const pick = <T>(items: T[], n: number): T | undefined => (items.length ? items[n % items.length] : undefined);
const someOf = <T>(items: T[], mask: number, max = 100) => items.filter((_, i) => (mask >> i % 31) & 1).slice(0, max);

async function ids(status: string, extra: (q: ReturnType<typeof base>) => ReturnType<typeof base> = (q) => q) {
  return (await extra(base()).where('status', '=', status as never).select('id').orderBy('id').execute()).map((r) => r.id as string);
}
const base = () => env.db.selectFrom('asset_requests');
async function unitIds(status: string, accessory?: boolean) {
  let q = env.db.selectFrom('assets').select(['id', 'category', 'parent_asset_id']).where('status', '=', status as never);
  if (accessory !== undefined) q = q.where('category', accessory ? 'in' : 'not in', ['Charger', 'Dock', 'Headset']);
  return (await q.orderBy('id').execute()) as { id: string; category: string; parent_asset_id: string | null }[];
}

type Op = { kind: string; a: number; b: number; c: number };
const op = fc.record({
  kind: fc.constantFrom(
    'submit', 'submit', 'submitSignedIn', 'editSignedIn', 'cancelSignedIn',
    'approve', 'bulkApprove', 'reject',
    'assign', 'assign', 'bulkAssign', 'return', 'bulkReturn',
    'scrap', 'bulkScrap', 'addUnit', 'addAccessory', 'link', 'unlink', 'repair', 'repairDone',
    'startOffboarding', 'markLost', 'markLost', 'addUnit', 'bulkAssign', 'completeOffboarding', 'cancelOffboarding', 'leave', 'rejoin',
  ),
  a: fc.nat(1000),
  b: fc.nat(1000),
  c: fc.nat(1 << 30),
});

const MAIN = ['Laptop', 'Monitor', 'Mouse'];
const SOON = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
const ACC = ['Charger', 'Dock', 'Headset'];

async function run(o: Op): Promise<number[]> {
  const who = people[o.a % people.length]!;
  switch (o.kind) {
    case 'submit': {
      const category = MAIN[o.b % MAIN.length]!;
      const r = await client(env.app)('POST', '/api/public/requests', {
        employeeId: who, name: `Person ${who}`, email: `${who.toLowerCase()}.${o.c % 7}@corp.test`, type: o.c % 2 ? 'PERMANENT' : 'TEMPORARY',
        category, reason: 'Needed for work, please', ...(o.c % 2 ? {} : { returnDate: SOON }),
      });
      return [r.statusCode];
    }
    case 'submitSignedIn': {
      const r = await asEmployee(o.a, 'POST', '/api/employee/requests', { type: 'PERMANENT', category: MAIN[o.b % MAIN.length], reason: 'Needed for work, please' });
      return [r.statusCode];
    }
    case 'editSignedIn': case 'cancelSignedIn': {
      const mine = await ids(o.kind === 'editSignedIn' ? 'PENDING' : 'APPROVED', (q) => q.where('employee_id', '=', signedIn[o.a % employees.length]!));
      const id = pick(mine, o.b);
      if (!id) return [];
      const r = o.kind === 'editSignedIn'
        ? await asEmployee(o.a, 'PATCH', `/api/employee/requests/${id}`, { type: 'PERMANENT', category: 'Monitor', reason: 'Changed my mind, a monitor' })
        : await asEmployee(o.a, 'POST', `/api/employee/requests/${id}/cancel`);
      return [r.statusCode];
    }
    case 'approve': case 'reject': {
      const id = pick(await ids('PENDING'), o.b);
      if (!id) return [];
      return [(await root('POST', `/api/requests/${id}/${o.kind}`, o.kind === 'reject' ? { reason: 'Not now' } : undefined)).statusCode];
    }
    case 'bulkApprove': {
      const list = someOf(await ids('PENDING'), o.c);
      if (!list.length) return [];
      return [(await root('POST', '/api/bulk/approve', { requestIds: list })).statusCode];
    }
    case 'assign': case 'bulkAssign': {
      const approved = await env.db.selectFrom('asset_requests').select(['id', 'category']).where('status', '=', 'APPROVED').orderBy('id').execute();
      const shelf = (await unitIds('AVAILABLE', false)).filter((u) => !u.parent_asset_id);
      if (!approved.length || !shelf.length) return [];
      if (o.kind === 'assign') {
        const r = pick(approved, o.b)!;
        // Mostly the right kind of unit; now and then a wrong one, which must be refused.
        const u = o.c % 5 === 0 ? pick(shelf, o.c)! : shelf.find((x) => x.category === r.category);
        if (!u) return [];
        return [(await admin('POST', `/api/requests/${r.id}/assign`, { assetId: u.id })).statusCode];
      }
      const used = new Set<string>();
      const items = someOf(approved, o.c).flatMap((r) => {
        const u = shelf.find((x) => x.category === r.category && !used.has(x.id));
        if (!u) return [];
        used.add(u.id);
        return [{ requestId: r.id, assetId: u.id }];
      });
      if (!items.length) return [];
      return [(await admin('POST', '/api/bulk/assign', { items })).statusCode];
    }
    case 'return': {
      const id = pick(await ids('ASSIGNED'), o.b);
      if (!id) return [];
      return [(await admin('POST', `/api/requests/${id}/return`, { toRepair: o.c % 4 === 0, note: 'Back' })).statusCode];
    }
    case 'bulkReturn': {
      const list = someOf(await ids('ASSIGNED'), o.c);
      if (!list.length) return [];
      return [(await admin('POST', '/api/bulk/return', { requestIds: list, toRepair: o.c % 3 === 0 })).statusCode];
    }
    case 'scrap': {
      const all = [...(await unitIds('AVAILABLE')), ...(await unitIds('ASSIGNED')), ...(await unitIds('MAINTENANCE'))];
      const u = pick(all, o.b);
      if (!u) return [];
      return [(await root('POST', `/api/assets/${u.id}/scrap`, { reason: 'Broken' })).statusCode];
    }
    case 'bulkScrap': {
      const all = [...(await unitIds('AVAILABLE')), ...(await unitIds('ASSIGNED'))];
      const list = someOf(all, o.c, 10).map((u) => u.id);
      if (!list.length) return [];
      return [(await root('POST', '/api/bulk/scrap', { assetIds: list })).statusCode];
    }
    case 'addUnit': return [(await root('POST', '/api/assets', unitBody(MAIN[o.b % MAIN.length]!))).statusCode];
    case 'addAccessory': return [(await root('POST', '/api/assets', unitBody(ACC[o.b % ACC.length]!))).statusCode];
    case 'link': {
      const parent = pick((await env.db.selectFrom('assets').select('id').where('category', 'in', ['Laptop', 'Monitor']).where('status', '!=', 'SCRAP').orderBy('id').execute()), o.b);
      const acc = pick(await unitIds('AVAILABLE', true), o.c);
      if (!parent || !acc) return [];
      return [(await admin('POST', `/api/assets/${parent.id}/accessories`, { accessoryId: acc.id })).statusCode];
    }
    case 'unlink': {
      const linked = await env.db.selectFrom('assets').select(['id', 'parent_asset_id']).where('parent_asset_id', 'is not', null).orderBy('id').execute();
      const acc = pick(linked, o.b);
      if (!acc) return [];
      return [(await admin('DELETE', `/api/assets/${acc.parent_asset_id}/accessories/${acc.id}`)).statusCode];
    }
    case 'repair': {
      const u = pick(await unitIds('AVAILABLE'), o.b);
      if (!u) return [];
      return [(await admin('POST', `/api/assets/${u.id}/maintenance`, { note: 'Needs a look' })).statusCode];
    }
    case 'repairDone': {
      const u = pick(await unitIds('MAINTENANCE'), o.b);
      if (!u) return [];
      return [(await admin('POST', `/api/assets/${u.id}/maintenance/complete`)).statusCode];
    }
    case 'startOffboarding': return [(await root('POST', '/api/offboardings', { employeeId: who, name: `Person ${who}` })).statusCode];
    case 'markLost': case 'completeOffboarding': case 'cancelOffboarding': {
      const open = await env.db.selectFrom('offboardings').select(['id', 'employee_id']).where('status', '=', 'OPEN').orderBy('id').execute();
      const o1 = pick(open, o.b);
      if (!o1) return [];
      if (o.kind === 'completeOffboarding') return [(await root('POST', `/api/offboardings/${o1.id}/complete`)).statusCode];
      if (o.kind === 'cancelOffboarding') return [(await root('POST', `/api/offboardings/${o1.id}/cancel`)).statusCode];
      const loan = pick(await ids('ASSIGNED', (q) => q.where('employee_id', '=', o1.employee_id)), o.c);
      if (!loan) return [];
      return [(await root('POST', `/api/offboardings/${o1.id}/items/${loan}/lost`, { note: 'Gone' })).statusCode];
    }
    case 'leave': case 'rejoin': {
      if (o.kind === 'leave' && o.c % 3) return []; // leaving is rarer than the rest
      const e = pick(await env.db.selectFrom('employees').select('id').orderBy('id').execute(), o.b);
      if (!e) return [];
      return [(await root('POST', `/api/employees/${e.id}/status`, { status: o.kind === 'leave' ? 'LEFT' : 'ACTIVE' })).statusCode];
    }
  }
  return [];
}

const tally: Record<string, number> = {};
let serial = 0;
function unitBody(category: string) {
  serial += 1;
  return { brand: 'Dell', model: 'M', category, serialNumber: `MODEL-SN-${serial}`, serviceId: `MODEL-TAG-${serial}`, specs: 'i5 / 16GB', purchaseDate: '2024-03-31' };
}

describe('random sequences of real actions', () => {
  it('never a 500, and every data rule holds after every sequence (some steps run at the same time)', async () => {
    for (let i = 0; i < 6; i++) await addAsset(root, 'Laptop');
    const failures: string[] = [];
    // What broke is printed even when fast-check throws first; MODEL_SEED replays a failing run.
    try {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.array(op, { minLength: 1, maxLength: 3 }), { minLength: 5, maxLength: 25 }), async (steps) => {
        for (const batch of steps) {
          // A batch of one to three steps runs at the same time.
          const codes = (await Promise.all(batch.map(async (o) => { const c = await run(o); for (const x of c) tally[`${o.kind} ${x}`] = (tally[`${o.kind} ${x}`] ?? 0) + 1; return c; }))).flat();
          const bad = codes.filter((c) => c >= 500);
          if (bad.length) {
            failures.push(`${JSON.stringify(batch)} -> ${bad.join(',')}`);
            return false;
          }
        }
        const broken = await brokenRules(env);
        if (broken.length) failures.push(`${JSON.stringify(steps)} broke ${JSON.stringify(broken)}`);
        return broken.length === 0;
      }),
      { numRuns: Number(process.env.MODEL_RUNS ?? 150), endOnFailure: true, ...(process.env.MODEL_SEED ? { seed: Number(process.env.MODEL_SEED) } : {}) },
    );
    } finally {
      if (failures.length) console.error(`model failures:\n${failures.join('\n')}`);
    }
    if (process.env.MODEL_TALLY) (await import("node:fs")).writeFileSync(process.env.MODEL_TALLY, Object.entries(tally).sort().map((e) => e.join(" ")).join("\n"));
    expect(failures).toEqual([]);
  }, 600_000);
});
