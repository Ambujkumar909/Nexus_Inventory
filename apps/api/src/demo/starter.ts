/**
 * Starter data for a real-looking first install: exactly three people who can sign
 * in (a Root, an Admin and an employee), all three in the employee directory so
 * the Root and the Admin can also sign in as employees, and 10 to 15 units in each
 * category with real-looking serials, asset tags, purchase batches and loans.
 * Everything goes through the API's own routes, so the audit log and timelines are
 * genuine. For an empty database only.
 */
import type { FastifyInstance } from 'fastify';
import { todayInZone } from '@nexus/shared';
import type { Config } from '../config';
import type { Executor } from '../db/database';
import { createEmployeeSession, employeeCookieName } from '../modules/employees';
import { upsertRoot } from '../modules/identity';
import { caller, DemoSeedError, ok, signIn, type Call } from './seed';

// Real-looking addresses. Mail on the local stack goes to Mailpit, never out.
export const STARTER_DOMAIN = 'nexus.com';

export const STARTER_PEOPLE = {
  root: { email: `priya.sharma@${STARTER_DOMAIN}`, name: 'Priya Sharma', employeeId: 'NX-1001', department: 'IT', role: 'Root' },
  admin: { email: `rohit.verma@${STARTER_DOMAIN}`, name: 'Rohit Verma', employeeId: 'NX-1002', department: 'IT', role: 'Admin' },
  employee: { email: `ananya.iyer@${STARTER_DOMAIN}`, name: 'Ananya Iyer', employeeId: 'NX-1043', department: 'Engineering', role: 'Employee' },
} as const;

/** More employees: in the directory with the same starter password, no staff access, no requests yet. */
export const STARTER_TEAM = [
  { email: `karan.mehta@${STARTER_DOMAIN}`, name: 'Karan Mehta', employeeId: 'NX-1051', department: 'Sales' },
  { email: `sneha.reddy@${STARTER_DOMAIN}`, name: 'Sneha Reddy', employeeId: 'NX-1058', department: 'Finance' },
  { email: `arjun.nair@${STARTER_DOMAIN}`, name: 'Arjun Nair', employeeId: 'NX-1064', department: 'Engineering' },
  { email: `meera.joshi@${STARTER_DOMAIN}`, name: 'Meera Joshi', employeeId: 'NX-1072', department: 'Design' },
  { email: `vikram.singh@${STARTER_DOMAIN}`, name: 'Vikram Singh', employeeId: 'NX-1080', department: 'Operations' },
] as const;

// Deterministic, so every install gets the same serials.
function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(20240611);
const pick = (chars: string, n: number) => Array.from({ length: n }, () => chars[Math.floor(rand() * chars.length)]).join('');
const ALNUM = '0123456789BCDFGHJKLMNPQRSTVWXYZ';
const DIGITS = '0123456789';

/** Serial formats as the makers print them on the label. */
const SERIAL: Record<string, () => string> = {
  Dell: () => pick(ALNUM, 7),
  Lenovo: () => `PF${pick(ALNUM, 6)}`,
  Apple: () => pick(ALNUM, 10),
  HP: () => `5CG${pick(DIGITS, 3)}${pick(ALNUM, 4)}`,
  LG: () => `${pick(DIGITS, 3)}NT${pick(ALNUM, 2)}${pick(DIGITS, 5)}`,
  Logitech: () => `${pick(DIGITS, 4)}LZ${pick(ALNUM, 4)}`,
  Jabra: () => `05A${pick(DIGITS, 9)}`,
  Poly: () => `2Z${pick(ALNUM, 8)}`,
  Samsung: () => `R5C${pick(ALNUM, 8)}`,
};

// [count, brand, model, specs, purchase date] per category; tag prefix first.
const CATALOG: [string, string, [number, string, string, string, string][]][] = [
  ['Laptop', 'LAP', [
    [4, 'Dell', 'Latitude 5440', 'Core i5-1345U, 16 GB, 512 GB SSD, 14" FHD', '2024-02-06'],
    [4, 'Lenovo', 'ThinkPad T14 Gen 4', 'Ryzen 7 PRO 7840U, 32 GB, 1 TB SSD, 14" WUXGA', '2024-09-18'],
    [3, 'Apple', 'MacBook Pro 14 (M3 Pro)', 'M3 Pro 11-core, 18 GB, 512 GB, Space Black', '2025-04-10'],
    [3, 'HP', 'EliteBook 840 G10', 'Core i7-1355U, 16 GB, 512 GB SSD, 14" WUXGA', '2023-08-14'],
  ]],
  ['Charger', 'CHG', [
    [5, 'Dell', '65W USB-C Adapter (DA65NM191)', 'USB-C, 1 m cable', '2024-02-06'],
    [4, 'Lenovo', '65W USB-C Adapter (GX20P92529)', 'USB-C, 1.8 m cable', '2024-09-18'],
    [3, 'Apple', '70W USB-C Power Adapter', 'USB-C, with MagSafe 3 cable', '2025-04-10'],
  ]],
  ['Dock', 'DCK', [
    [5, 'Dell', 'WD19S 130W', 'USB-C, 2x DP 1.4, HDMI 2.0, RJ45', '2024-02-06'],
    [5, 'Lenovo', 'ThinkPad Universal USB-C Dock', 'USB-C, 2x DP, HDMI, RJ45, 90W', '2024-09-18'],
  ]],
  ['Monitor', 'MON', [
    [8, 'Dell', 'P2723DE 27"', '2560x1440 IPS, USB-C 90W, RJ45', '2024-02-06'],
    [6, 'LG', '27UP850-W 27"', '3840x2160 IPS, USB-C 96W, HDR400', '2025-04-10'],
  ]],
  ['Mouse', 'MSE', [
    [7, 'Logitech', 'MX Master 3S', 'Bluetooth / Logi Bolt, graphite', '2024-09-18'],
    [5, 'Logitech', 'M720 Triathlon', 'Bluetooth / Unifying, 3 devices', '2023-08-14'],
  ]],
  ['Keyboard', 'KBD', [
    [6, 'Logitech', 'MX Keys S', 'Bluetooth / Logi Bolt, US layout, backlit', '2024-09-18'],
    [5, 'Logitech', 'K780 Multi-Device', 'Bluetooth / Unifying, US layout', '2023-08-14'],
  ]],
  ['Headset', 'HST', [
    [6, 'Jabra', 'Evolve2 65 UC Stereo', 'Bluetooth + Link380 USB-C dongle', '2024-02-06'],
    [4, 'Poly', 'Voyager Focus 2 UC', 'Bluetooth + BT700 USB-A, ANC', '2025-04-10'],
  ]],
  ['Mobiles', 'MOB', [
    [5, 'Apple', 'iPhone 15', '128 GB, Black, eSIM + nano-SIM', '2024-09-18'],
    [5, 'Samsung', 'Galaxy S24', '256 GB, Onyx Black, Knox enrolled', '2025-04-10'],
  ]],
  ['PC', 'PC', [
    [6, 'Dell', 'OptiPlex 7010 Tower', 'Core i7-13700, 32 GB, 1 TB SSD, Win 11 Pro', '2023-08-14'],
    [4, 'HP', 'Elite Mini 800 G9', 'Core i5-12500T, 16 GB, 512 GB SSD, Win 11 Pro', '2024-02-06'],
  ]],
  ['iMac', 'IMC', [
    [10, 'Apple', 'iMac 24" (M3)', 'M3 8-core, 16 GB, 512 GB, 4.5K Retina', '2025-04-10'],
  ]],
];

export interface StarterSummary {
  units: number;
  categories: number;
  requests: number;
}

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export async function seedStarter(
  app: FastifyInstance,
  db: Executor,
  config: Pick<Config, 'APP_TIME_ZONE' | 'COOKIE_SECURE'>,
  password: string,
): Promise<StarterSummary> {
  const existing = await db.selectFrom('assets').select((eb) => eb.fn.countAll<string>().as('n')).executeTakeFirstOrThrow();
  if (Number(existing.n) > 0) throw new DemoSeedError('This database already has devices. Starter data is only for an empty stack.', true);
  const today = todayInZone(config.APP_TIME_ZONE);
  const { root: R, admin: A, employee: E } = STARTER_PEOPLE;

  // Staff: the Root from the setup command, the Admin signs up and the Root approves.
  await upsertRoot(db, { email: R.email, name: R.name, employeeId: R.employeeId, password });
  const root = await signIn(app, R.email, password);
  await ok(caller(app)('POST', '/api/auth/sign-up', { name: A.name, employeeId: A.employeeId, email: A.email, mobileNumber: '+91 98450 31277', password }), 'Admin sign-up');
  const { users } = await ok<{ users: { id: string; email: string }[] }>(root('GET', '/api/users'), 'Listing users');
  await ok(root('PATCH', `/api/users/${users.find((u) => u.email === A.email)!.id}/approval`, { approved: true }), 'Approving the Admin');
  const admin = await signIn(app, A.email, password);

  // The directory: all three, so the Root and the Admin can sign in as employees too.
  for (const p of [R, A, E]) {
    await ok(root('POST', '/api/employees', { employeeId: p.employeeId, name: p.name, email: p.email, department: p.department }), `Adding ${p.name}`);
  }
  const dir: Record<string, string> = {};
  for (const r of await db.selectFrom('employees').select(['id', 'employee_id']).execute()) dir[r.employee_id] = r.id;
  // The employee signs in with the same starter password; the Root and the Admin use their staff one.
  await ok(root('POST', `/api/employees/${dir[E.employeeId]}/password`, { password }), `Setting ${E.name}'s password`, [204]);
  for (const p of STARTER_TEAM) {
    await ok(root('POST', '/api/employees', { employeeId: p.employeeId, name: p.name, email: p.email, department: p.department, password }), `Adding ${p.name}`);
  }
  const asEmployee = async (p: { employeeId: string }) =>
    caller(app, `${employeeCookieName(config)}=${await createEmployeeSession(db, dir[p.employeeId], { userAgent: 'starter seed' })}`);

  // Units, tagged NX-<type>-<number> in purchase order.
  const units: Record<string, string[]> = {};
  let count = 0;
  for (const [category, prefix, lines] of CATALOG) {
    let n = 0;
    for (const [qty, brand, model, specs, purchaseDate] of lines) {
      for (let i = 0; i < qty; i++) {
        n++;
        const body = { brand, model, category, serialNumber: SERIAL[brand](), serviceId: `NX-${prefix}-${String(n).padStart(4, '0')}`, specs, purchaseDate };
        const res = await ok<{ asset?: { id: string }; id?: string }>(root('POST', '/api/assets', body), `Adding ${brand} ${model}`);
        (units[category] ??= []).push((res.asset?.id ?? res.id)!);
        count++;
      }
    }
  }
  const u = (category: string, i: number) => units[category][i];

  // Every laptop has its own charger; the first few Dell and Lenovo laptops also have a dock.
  const link = (main: string, acc: string) => ok(root('POST', `/api/assets/${main}/accessories`, { accessoryId: acc }), 'Linking an accessory');
  for (let i = 0; i < 4; i++) await link(u('Laptop', i), u('Charger', i)); // Dell
  for (let i = 0; i < 4; i++) await link(u('Laptop', 4 + i), u('Charger', 5 + i)); // Lenovo
  for (let i = 0; i < 3; i++) await link(u('Laptop', 8 + i), u('Charger', 9 + i)); // Apple
  for (let i = 0; i < 2; i++) await link(u('Laptop', i), u('Dock', i));
  for (let i = 0; i < 2; i++) await link(u('Laptop', 4 + i), u('Dock', 5 + i));
  await link(u('PC', 0), u('Monitor', 6));
  await link(u('PC', 0), u('Keyboard', 6));

  // Requests from each person as an employee, handled by the IT team.
  let requests = 0;
  const send = async (who: Call, body: Record<string, unknown>) => {
    const res = await ok<{ id?: string; request?: { id: string } }>(who('POST', '/api/employee/requests', body), 'Employee request');
    requests++;
    return (res.request?.id ?? res.id)!;
  };
  const issue = async (who: Call, body: Record<string, unknown>, unit: string, by: Call) => {
    const id = await send(who, body);
    await ok(by('POST', `/api/requests/${id}/approve`, {}), 'Approving');
    await ok(by('POST', `/api/requests/${id}/assign`, { assetId: unit }), 'Handing over');
    return id;
  };
  const ananya = await asEmployee(E);
  const rohit = await asEmployee(A);
  const priya = await asEmployee(R);

  // Ananya (Engineering): ThinkPad with charger and dock, a second screen, a headset she gave back, one rejected and one waiting.
  await issue(ananya, { type: 'PERMANENT', category: 'Laptop', reason: 'Joining the payments team; need a dev machine with 32 GB for local Kubernetes.' }, u('Laptop', 4), admin);
  await issue(ananya, { type: 'PERMANENT', category: 'Monitor', reason: 'Second screen for code review and dashboards.' }, u('Monitor', 0), admin);
  const headset = await issue(ananya, { type: 'TEMPORARY', category: 'Headset', reason: 'Customer onboarding calls this week.', returnDate: addDays(today, 5) }, u('Headset', 0), admin);
  await ok(admin('POST', `/api/requests/${headset}/return`, {}), 'Returning the headset');
  const imac = await send(ananya, { type: 'PERMANENT', category: 'iMac', reason: 'Would prefer a bigger screen at my desk.' });
  await ok(root('POST', `/api/requests/${imac}/reject`, { reason: 'Engineering is on laptops. You already have a 27" monitor; ask for a second one if you need it.' }), 'Rejecting');
  await send(ananya, { type: 'PERMANENT', category: 'Keyboard', reason: 'The ThinkPad keyboard is hard on my wrists over long days; would like an MX Keys.' });

  // Rohit (IT Admin): Latitude with charger and dock, a work phone for on-call.
  await issue(rohit, { type: 'PERMANENT', category: 'Laptop', reason: 'IT admin laptop.' }, u('Laptop', 0), root);
  await issue(rohit, { type: 'PERMANENT', category: 'Mobiles', reason: 'On-call phone for the IT rota.' }, u('Mobiles', 0), root);

  // Priya (Head of IT): MacBook Pro, a phone, a headset due back soon, and a dock she no longer needs.
  await issue(priya, { type: 'PERMANENT', category: 'Laptop', reason: 'Head of IT laptop.' }, u('Laptop', 8), admin);
  await issue(priya, { type: 'PERMANENT', category: 'Mobiles', reason: 'Work phone for vendor and escalation calls.' }, u('Mobiles', 5), admin);
  await issue(priya, { type: 'TEMPORARY', category: 'Headset', reason: 'Vendor review calls; my own headset is in for repair.', returnDate: addDays(today, 2) }, u('Headset', 6), admin);
  const dock = await send(priya, { type: 'PERMANENT', category: 'Dock', reason: 'Dock for the home office.' });
  await ok(priya('POST', `/api/employee/requests/${dock}/cancel`, {}), 'Cancelling');

  // Wear and tear: two units out for repair, two written off.
  await ok(admin('POST', `/api/assets/${u('Laptop', 12)}/maintenance`, { note: 'Battery swelling, lifting the touchpad. Sent to HP Care under warranty.' }), 'Repair');
  await ok(admin('POST', `/api/assets/${u('Monitor', 3)}/maintenance`, { note: 'Flickers on USB-C input. Dell warranty case opened.' }), 'Repair');
  await ok(root('POST', `/api/assets/${u('Laptop', 13)}/scrap`, { reason: 'Motherboard failure; repair quote above the value of the unit.' }), 'Scrapping');
  await ok(root('POST', `/api/assets/${u('Mouse', 11)}/scrap`, { reason: 'Scroll wheel failed, out of warranty.' }), 'Scrapping');

  return { units: count, categories: CATALOG.length, requests };
}
