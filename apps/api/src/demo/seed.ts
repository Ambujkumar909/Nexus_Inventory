/**
 * Demo data for a made-up company, Kestrel Systems, so every screen has something
 * to show. Everything goes through the API's own routes (in-process, like the
 * tests), so the audit log, unit timelines and emails look exactly as they would
 * after real use. Meant for an empty database only.
 */
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { todayInZone } from '@nexus/shared';
import { sql } from 'kysely';
import type { Config } from '../config';
import type { Executor } from '../db/database';
import { createEmployeeSession, employeeCookieName } from '../modules/employees';
import { upsertRoot, upsertSuperAdmin } from '../modules/identity';

export const DEMO_DOMAIN = 'kestrel.test';
/** One password for every demo staff login. Local demo only. */
export const DEMO_PASSWORD = 'Harbor-Lamp-Quiet-26';

export const DEMO_LOGINS = {
  root: { email: `meera.kapoor@${DEMO_DOMAIN}`, name: 'Meera Kapoor', employeeId: 'KS-1001', role: 'Root' },
  admins: [
    { email: `rahul.mehta@${DEMO_DOMAIN}`, name: 'Rahul Mehta', employeeId: 'KS-1002', role: 'Admin' },
    { email: `sneha.iyer@${DEMO_DOMAIN}`, name: 'Sneha Iyer', employeeId: 'KS-1003', role: 'Admin' },
  ],
  /** Signs up but is left waiting for a Root to approve them. */
  pending: { email: `vikram.rao@${DEMO_DOMAIN}`, name: 'Vikram Rao', employeeId: 'KS-1004', role: 'Admin (waiting for approval)' },
  /** The platform owner. Made by the setup command, hidden from everyone else. */
  superAdmin: { email: `owner@${DEMO_DOMAIN}`, name: 'Platform Owner', employeeId: 'KS-1000', role: 'Super Admin' },
} as const;

const PEOPLE: [string, string, string][] = [
  ['KS-2001', 'Aarav Sharma', 'Engineering'],
  ['KS-2002', 'Ananya Gupta', 'Engineering'],
  ['KS-2003', 'Kabir Singh', 'Engineering'],
  ['KS-2004', 'Diya Patel', 'Design'],
  ['KS-2005', 'Ishaan Verma', 'Engineering'],
  ['KS-2006', 'Saanvi Reddy', 'Sales'],
  ['KS-2007', 'Arjun Nair', 'Sales'],
  ['KS-2008', 'Myra Joshi', 'Finance'],
  ['KS-2009', 'Vivaan Malhotra', 'Engineering'],
  ['KS-2010', 'Aditi Kulkarni', 'People'],
  ['KS-2011', 'Reyansh Das', 'Support'],
  ['KS-2012', 'Kiara Menon', 'Marketing'],
  ['KS-2013', 'Dhruv Bansal', 'Engineering'],
  ['KS-2014', 'Tara Chatterjee', 'Design'],
  ['KS-2015', 'Nikhil Agarwal', 'Support'],
  ['KS-2016', 'Pooja Pillai', 'Finance'],
  ['KS-2017', 'Rohan Saxena', 'Sales'],
  ['KS-2018', 'Zara Khan', 'Marketing'],
];
const emailOf = (name: string) => `${name.toLowerCase().replace(/\s+/g, '.')}@${DEMO_DOMAIN}`;
const person = (id: string) => {
  const p = PEOPLE.find(([pid]) => pid === id)!;
  return { employeeId: p[0], name: p[1], email: emailOf(p[1]) };
};

export type Call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) => Promise<LightMyRequestResponse>;

export interface DemoSummary {
  units: number;
  employees: number;
  requests: number;
  loans: number;
  dueSoon: string;
  overdue: string;
  offboarding: string;
}

export class DemoSeedError extends Error {
  constructor(message: string, readonly alreadySeeded = false) {
    super(message);
  }
}

export function caller(app: FastifyInstance, cookie?: string): Call {
  return (method, url, body) =>
    app.inject({ method, url, payload: body as never, headers: { 'x-requested-with': 'nexus', ...(cookie ? { cookie } : {}) } });
}

export async function ok<T = unknown>(res: Promise<LightMyRequestResponse>, what: string, expected = [200, 201]): Promise<T> {
  const r = await res;
  if (!expected.includes(r.statusCode)) throw new DemoSeedError(`${what} failed (${r.statusCode}): ${r.body}`);
  return (r.body ? r.json() : undefined) as T;
}

export async function signIn(app: FastifyInstance, email: string, password = DEMO_PASSWORD): Promise<Call> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/sign-in',
    payload: { email, password },
    headers: { 'x-requested-with': 'nexus' },
  });
  const c = res.cookies.find((x) => x.name === 'nexus_session');
  if (!c) throw new DemoSeedError(`Signing in as ${email} failed (${res.statusCode}): ${res.body}`);
  return caller(app, `nexus_session=${c.value}`);
}

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Fills an empty database with the demo company: about 100 units in every state
 * and requests of every type at every step. The app must be built with rate
 * limits off (the seed sends many requests from one place).
 */
export async function seedDemo(app: FastifyInstance, db: Executor, config: Pick<Config, 'APP_TIME_ZONE' | 'COOKIE_SECURE'>): Promise<DemoSummary> {
  const existing = await db.selectFrom('assets').select((eb) => eb.fn.countAll<string>().as('n')).executeTakeFirstOrThrow();
  if (Number(existing.n) > 0) {
    throw new DemoSeedError('This database already has devices. The demo data is only for an empty stack: start again with scripts/demo.sh --reset.', true);
  }
  const today = todayInZone(config.APP_TIME_ZONE);
  const anon = caller(app);

  // People who run the app.
  await upsertSuperAdmin(db, { ...DEMO_LOGINS.superAdmin, password: DEMO_PASSWORD });
  await upsertRoot(db, { ...DEMO_LOGINS.root, password: DEMO_PASSWORD });
  const root = await signIn(app, DEMO_LOGINS.root.email);
  for (const a of [...DEMO_LOGINS.admins, DEMO_LOGINS.pending]) {
    await ok(anon('POST', '/api/auth/sign-up', { name: a.name, employeeId: a.employeeId, email: a.email, mobileNumber: '+91 98200 00000', password: DEMO_PASSWORD }), `Sign-up for ${a.name}`);
  }
  const { users } = await ok<{ users: { id: string; email: string }[] }>(root('GET', '/api/users'), 'Listing users');
  for (const a of DEMO_LOGINS.admins) {
    const u = users.find((x) => x.email === a.email)!;
    await ok(root('PATCH', `/api/users/${u.id}/approval`, { approved: true }), `Approving ${a.name}`);
  }
  const rahul = await signIn(app, DEMO_LOGINS.admins[0].email);
  const sneha = await signIn(app, DEMO_LOGINS.admins[1].email);

  // Employee directory: most added by CSV import, a few by hand.
  const csv = ['Employee ID,Name,Email,Department', ...PEOPLE.slice(0, 14).map(([id, name, dept]) => `${id},${name},${emailOf(name)},${dept}`)].join('\n');
  await ok(root('POST', '/api/employees/import', { csv }), 'Importing the employee directory');
  const directoryIds: Record<string, string> = {};
  for (const [id, name, dept] of PEOPLE.slice(14)) {
    await ok(root('POST', '/api/employees', { employeeId: id, name, email: emailOf(name), department: dept }), `Adding ${name}`);
  }
  for (const r of await db.selectFrom('employees').select(['id', 'employee_id']).execute()) directoryIds[r.employee_id] = r.id;

  // 100 units.
  const ids: Record<string, string> = {};
  let serial = 0;
  const unit = async (key: string, category: string, brand: string, model: string, specs: string, purchaseDate: string) => {
    serial += 1;
    const n = String(serial).padStart(4, '0');
    const body = { brand, model, category, serialNumber: `KS${category.slice(0, 2).toUpperCase()}${n}`, serviceId: `TAG-${n}`, specs, purchaseDate };
    const res = await ok<{ asset?: { id: string }; id?: string }>(root('POST', '/api/assets', body), `Adding ${brand} ${model}`);
    ids[key] = (res.asset?.id ?? res.id)!;
  };
  const laptops: [string, string, string, string][] = [
    ['Dell', 'Latitude 7440', 'i7-1365U, 16GB, 512GB SSD', '2024-04-12'],
    ['Lenovo', 'ThinkPad T14 Gen 4', 'Ryzen 7 Pro, 32GB, 1TB SSD', '2024-07-03'],
    ['Apple', 'MacBook Pro 14 M3', 'M3 Pro, 18GB, 512GB', '2024-01-22'],
    ['HP', 'EliteBook 840 G10', 'i5-1345U, 16GB, 512GB SSD', '2023-11-08'],
    ['Apple', 'MacBook Air 13 M2', 'M2, 16GB, 256GB', '2023-09-15'],
    ['Lenovo', 'ThinkPad X1 Carbon Gen 11', 'i7-1365U, 32GB, 1TB SSD', '2024-09-30'],
  ];
  for (let i = 1; i <= 30; i++) {
    const [brand, model, specs, bought] = laptops[i % laptops.length];
    await unit(`laptop${i}`, 'Laptop', brand, model, specs, bought);
  }
  for (let i = 1; i <= 20; i++) await unit(`charger${i}`, 'Charger', i % 3 === 0 ? 'Apple' : 'Dell', i % 3 === 0 ? '70W USB-C' : '65W USB-C', 'USB-C', '2024-04-12');
  for (let i = 1; i <= 8; i++) await unit(`dock${i}`, 'Dock', i % 2 ? 'Dell' : 'Lenovo', i % 2 ? 'WD19S' : 'ThinkPad USB-C Dock Gen 2', 'USB-C, 2x DisplayPort, HDMI', '2024-02-10');
  for (let i = 1; i <= 12; i++) await unit(`monitor${i}`, 'Monitor', i % 2 ? 'Dell' : 'LG', i % 2 ? 'P2723DE 27"' : '27UP850 27" 4K', 'USB-C', '2023-06-01');
  for (let i = 1; i <= 6; i++) await unit(`mouse${i}`, 'Mouse', 'Logitech', 'MX Master 3S', 'Bluetooth', '2024-05-20');
  for (let i = 1; i <= 5; i++) await unit(`keyboard${i}`, 'Keyboard', 'Logitech', 'MX Keys', 'Bluetooth', '2024-05-20');
  for (let i = 1; i <= 5; i++) await unit(`headset${i}`, 'Headset', 'Jabra', 'Evolve2 65', 'USB-C, Bluetooth', '2024-03-02');
  for (let i = 1; i <= 8; i++) await unit(`phone${i}`, 'Mobiles', i % 2 ? 'Samsung' : 'Apple', i % 2 ? 'Galaxy S23' : 'iPhone 14', '128GB', '2023-12-01');
  for (let i = 1; i <= 4; i++) await unit(`pc${i}`, 'PC', 'Dell', 'OptiPlex 7010', 'i7-13700, 32GB, 1TB SSD', '2023-08-14');
  for (let i = 1; i <= 2; i++) await unit(`imac${i}`, 'iMac', 'Apple', 'iMac 24 M3', 'M3, 16GB, 512GB', '2024-02-28');

  // Accessories that belong to a unit: a charger for 20 laptops, a dock for 8, a monitor and keyboard for two PCs.
  const link = (main: string, acc: string) => ok(root('POST', `/api/assets/${ids[main]}/accessories`, { accessoryId: ids[acc] }), `Linking ${acc} to ${main}`);
  for (let i = 1; i <= 20; i++) await link(`laptop${i}`, `charger${i}`);
  for (let i = 1; i <= 8; i++) await link(`laptop${i}`, `dock${i}`);
  await link('pc1', 'monitor1');
  await link('pc1', 'keyboard1');
  await link('pc2', 'monitor2');

  // Requests.
  let reqCount = 0;
  const ask = async (id: string, category: string, reason: string, extra: Record<string, unknown> = {}) => {
    const p = person(id);
    const res = await ok<{ id: string }>(anon('POST', '/api/public/requests', { ...p, type: 'PERMANENT', category, reason, ...extra }), `Request from ${p.name}`);
    reqCount++;
    return res.id;
  };
  const approve = (rid: string, by: Call = root) => ok(by('POST', `/api/requests/${rid}/approve`, {}), `Approving ${rid}`);
  const assign = (rid: string, key: string, by: Call) => ok(by('POST', `/api/requests/${rid}/assign`, { assetId: ids[key] }), `Assigning ${key} to ${rid}`);
  const loan = async (who: string, category: string, key: string, reason: string, by: Call, extra: Record<string, unknown> = {}) => {
    const rid = await ask(who, category, reason, extra);
    await approve(rid, by);
    await assign(rid, key, by);
    return rid;
  };

  // Permanent loans, one at a time by two admins. Laptops 1 to 8 go out with a charger and a dock.
  const permanent: [string, string, string, string][] = [
    ['KS-2001', 'Laptop', 'laptop1', 'New joiner on the platform team'],
    ['KS-2002', 'Laptop', 'laptop2', 'Replacing my personal machine for work'],
    ['KS-2003', 'Laptop', 'laptop3', 'Backend development'],
    ['KS-2004', 'Laptop', 'laptop5', 'Design work, needs a Mac'],
    ['KS-2005', 'Laptop', 'laptop4', 'QA automation'],
    ['KS-2006', 'Laptop', 'laptop6', 'Client demos on the road'],
    ['KS-2008', 'Laptop', 'laptop8', 'Month-end close'],
    ['KS-2009', 'Laptop', 'laptop9', 'Data pipeline work'],
    ['KS-2010', 'Laptop', 'laptop10', 'HR systems'],
    ['KS-2007', 'Laptop', 'laptop7', 'Sales calls and CRM'],
    ['KS-2006', 'Mobiles', 'phone1', 'Field sales phone'],
    ['KS-2008', 'Mobiles', 'phone2', 'Finance approvals on the go'],
    ['KS-2016', 'PC', 'pc1', 'Finance desk workstation'],
    ['KS-2014', 'iMac', 'imac1', 'Video editing for campaigns'],
    ['KS-2003', 'Monitor', 'monitor3', 'Second screen'],
  ];
  let loanCount = 0;
  for (const [who, category, key, reason] of permanent) {
    await loan(who, category, key, reason, loanCount % 2 ? sneha : rahul);
    loanCount++;
  }

  // Bulk: approve three requests at once, then hand two of them out at once.
  const bulkIds = [
    await ask('KS-2011', 'Laptop', 'Support tooling, needs a faster machine'),
    await ask('KS-2012', 'Laptop', 'Marketing analytics'),
    await ask('KS-2015', 'Headset', 'Customer calls all day'),
  ];
  await ok(root('POST', '/api/bulk/approve', { requestIds: bulkIds }), 'Bulk approving');
  await ok(rahul('POST', '/api/bulk/assign', { items: [{ requestId: bulkIds[0], assetId: ids.laptop21 }, { requestId: bulkIds[1], assetId: ids.laptop22 }] }), 'Bulk assigning');
  await assign(bulkIds[2], 'headset1', sneha);
  loanCount += 3;

  // Temporary loans: one due back in two days (it gets a reminder email), one overdue, one later.
  const dueSoon = await loan('KS-2013', 'Laptop', 'laptop11', 'Loaner while my laptop is in repair', sneha, { type: 'TEMPORARY', returnDate: addDays(today, 2) });
  const overdue = await loan('KS-2018', 'Laptop', 'laptop12', 'Conference week', rahul, { type: 'TEMPORARY', returnDate: today });
  // The form only takes dates from today on, so this loan is moved back to show an overdue one.
  await sql`update asset_requests set return_date = ${addDays(today, -3)}::date where id = ${overdue}`.execute(db);
  await loan('KS-2012', 'Laptop', 'laptop23', 'Offsite workshop next week', rahul, { type: 'TEMPORARY', returnDate: addDays(today, 9) });
  loanCount += 3;

  // A replacement: Kabir's old laptop comes back into repair and he gets another.
  const repl = await ask('KS-2003', 'Laptop', 'Screen cracked on my laptop', { type: 'REPLACEMENT', replacementServiceId: 'TAG-0003' });
  await approve(repl);
  await assign(repl, 'laptop24', sneha);
  loanCount++;

  // Closed loans: returned to the shelf, one returned into repair, two returned in bulk.
  const r1 = await loan('KS-2013', 'Laptop', 'laptop13', 'Hackathon week', rahul);
  await ok(rahul('POST', `/api/requests/${r1}/return`, {}), 'Returning a loan');
  const r2 = await loan('KS-2014', 'Laptop', 'laptop14', 'Temporary design machine', sneha);
  await ok(sneha('POST', `/api/requests/${r2}/return`, { toRepair: true, note: 'Keyboard keys sticking' }), 'Returning a loan into repair');
  const r3 = await loan('KS-2009', 'Monitor', 'monitor4', 'Home office setup', rahul);
  const r4 = await loan('KS-2010', 'Keyboard', 'keyboard2', 'Wrist strain, need an ergonomic keyboard', rahul);
  await ok(sneha('POST', '/api/bulk/return', { requestIds: [r3, r4] }), 'Bulk returning');

  // Rejected.
  const rj1 = await ask('KS-2015', 'iMac', 'Would like a bigger screen');
  await ok(root('POST', `/api/requests/${rj1}/reject`, { reason: 'Support uses laptops with a monitor; please ask for a monitor instead.' }), 'Rejecting');
  const rj2 = await ask('KS-2016', 'Mobiles', 'Second phone for travel');
  await ok(root('POST', `/api/requests/${rj2}/reject`, { reason: 'One work phone per person.' }), 'Rejecting');

  // Requests an employee sent after signing in with an emailed link: one edited, one cancelled.
  const empSession = await createEmployeeSession(db, directoryIds['KS-2005'], { userAgent: 'demo seed' });
  const ishaan = caller(app, `${employeeCookieName(config)}=${empSession}`);
  const mine = await ok<{ id?: string; request?: { id: string } }>(ishaan('POST', '/api/employee/requests', { type: 'PERMANENT', category: 'Monitor', reason: 'Second screen for test dashboards' }), 'Employee request');
  const mineId = (mine.request?.id ?? mine.id)!;
  await ok(ishaan('PATCH', `/api/employee/requests/${mineId}`, { type: 'PERMANENT', category: 'Monitor', reason: 'Second 27-inch screen for test dashboards' }), 'Employee edit');
  const cancel = await ok<{ id?: string; request?: { id: string } }>(ishaan('POST', '/api/employee/requests', { type: 'PERMANENT', category: 'Headset', reason: 'Headset for stand-ups' }), 'Employee request');
  await ok(ishaan('POST', `/api/employee/requests/${(cancel.request?.id ?? cancel.id)!}/cancel`, {}), 'Employee cancel');
  reqCount += 2;

  // Approved and waiting for a unit (assign one live in the demo).
  await approve(await ask('KS-2015', 'Laptop', 'Faster machine for the support console'));
  await approve(await ask('KS-2018', 'Monitor', 'Second screen for campaign work'));

  // New requests waiting for approval (approve one, or several in bulk, live).
  await ask('KS-2001', 'Headset', 'Lots of customer calls');
  await ask('KS-2009', 'PC', 'Build server for local testing');
  await ask('KS-2002', 'Laptop', 'My laptop screen is cracked', { type: 'REPLACEMENT', replacementServiceId: 'TAG-0002' });
  await ask('KS-2004', 'Laptop', 'Need a second machine for the design offsite', { type: 'TEMPORARY', returnDate: addDays(today, 14) });
  await ask('KS-2011', 'Mouse', 'Mouse stopped working');

  // Units in repair, scrapped (one by one and in bulk), and edits proposed by admins.
  await ok(rahul('POST', `/api/assets/${ids.laptop15}/maintenance`, { note: 'Battery swelling, sent to Dell service' }), 'Sending a unit for repair');
  await ok(sneha('POST', `/api/assets/${ids.monitor5}/maintenance`, { note: 'Dead pixels, under warranty claim' }), 'Sending a unit for repair');
  await ok(root('POST', `/api/assets/${ids.laptop16}/scrap`, { reason: 'Water damage, not worth repairing' }), 'Scrapping a unit');
  await ok(root('POST', '/api/bulk/scrap', { assetIds: [ids.monitor11, ids.mouse6], reason: 'Damaged in the office move' }), 'Bulk scrapping');
  const proposal = (n: string, specs: string) => ({ brand: 'Lenovo', model: 'ThinkPad T14 Gen 4', category: 'Laptop', serial_number: `KSLA${n}`, service_id: `TAG-${n}`, specs, purchase_date: '2024-07-03' });
  await ok(sneha('POST', `/api/assets/${ids.laptop25}/revisions`, proposal('0025', 'Ryzen 7 Pro, 32GB, 1TB SSD (RAM checked)')), 'Proposing an edit');
  const editA = await ok<{ revision?: { id: string }; id?: string }>(rahul('POST', `/api/assets/${ids.laptop19}/revisions`, proposal('0019', 'Ryzen 7 Pro, 64GB, 1TB SSD (RAM upgraded)')), 'Proposing an edit');
  await ok(root('POST', `/api/revisions/${(editA.revision?.id ?? editA.id)!}/approve`, {}), 'Approving an edit');

  // Rohan (Sales) left last week: laptop returned, headset reported lost, offboarding completed.
  const rohanLaptop = await loan('KS-2017', 'Laptop', 'laptop26', 'Sales laptop', rahul);
  const rohanHeadset = await loan('KS-2017', 'Headset', 'headset2', 'Calls', rahul);
  void rohanLaptop;
  // KS-2017 is Rohan Saxena.
  const done = await ok<{ offboarding?: { id: string }; id?: string }>(root('POST', '/api/offboardings', { employeeId: 'KS-2017', lastDay: today, note: 'Last day today.' }), 'Starting an offboarding');
  const doneId = (done.offboarding?.id ?? done.id)!;
  await ok(rahul('POST', `/api/requests/${rohanLaptop}/return`, {}), 'Returning on the last day');
  await ok(root('POST', `/api/offboardings/${doneId}/items/${rohanHeadset}/lost`, { note: 'Left in a taxi, reported to the driver company' }), 'Marking a unit lost');
  await ok(root('POST', `/api/offboardings/${doneId}/complete`, {}), 'Completing an offboarding');

  // Arjun (Sales) is leaving in three days: his laptop, charger and dock are still out, so the checklist stays open.
  await approve(await ask('KS-2007', 'Headset', 'For client calls'));
  const ob = await ok<{ offboarding?: { id: string }; id?: string }>(
    root('POST', '/api/offboardings', { employeeId: 'KS-2007', lastDay: addDays(today, 3), note: 'Moving to a partner company. Collect the laptop, charger and dock on the last day.' }),
    'Starting an offboarding',
  );

  return {
    units: serial,
    employees: PEOPLE.length,
    requests: reqCount,
    loans: loanCount,
    dueSoon,
    overdue,
    offboarding: (ob.offboarding?.id ?? ob.id)!,
  };
}
