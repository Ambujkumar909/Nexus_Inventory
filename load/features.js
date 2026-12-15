// Stress and soak test for the newer features: bulk actions, employee sign-in links and
// requests, offboarding, accessories and the audit log, all at once with many users.
//
//   docker run --rm --network host -v "$PWD/load:/load" \
//     -e BASE_URL=http://localhost:8080 -e MAILPIT_URL=http://localhost:8025 -e USERS=200 -e DURATION=3m \
//     grafana/k6 run /load/features.js
//
// Needs the stress staff and fleet from load/seed-bulk.sql, RATE_LIMIT_ENABLED=false (all
// traffic comes from one address), and the Mailpit mail catcher from docker-compose.e2e.yml,
// which is where employees read their sign-in links. Use DURATION=20m or more for a soak.
// Run load/invariants.sql afterwards: every data rule must hold.
//
// Every crossed action checks its own outcome, so lost updates show up as failed checks:
//   - two Roots bulk-approve the same 100 requests at once: exactly 100 approvals between them
//   - two Admins bulk-assign the same 100 requests to crossed units, with single assigns
//     racing them: no unit goes out twice, no request gets two units
//   - two Admins bulk-return the same loans, with single returns racing: each comes back once
//   - an offboarding can be completed only once everything is back or marked lost
//   - a used, guessed or someone else's sign-in link never works; nobody reaches another
//     person's requests
import http from 'k6/http';
import { check, fail, sleep } from 'k6';
import { Counter } from 'k6/metrics';
import exec from 'k6/execution';

const BASE = __ENV.BASE_URL || 'http://localhost:8080';
const MAIL = __ENV.MAILPIT_URL || 'http://localhost:8025';
const USERS = Number(__ENV.USERS || 200);
const DURATION = __ENV.DURATION || '3m';
const PASSWORD = __ENV.STAFF_PASSWORD || 'Stress-Pass-2026';
const H = { 'content-type': 'application/json', 'x-requested-with': 'nexus' };
const EMPLOYEES = Math.max(4, Math.round(USERS * 0.5));
// One directory person per VU across all scenarios, so no two VUs share a person (a new link replaces the last).
const PEOPLE = USERS + 20;

const serverErrors = new Counter('server_errors_5xx');
const internalErrors = new Counter('internal_errors_500');
const doubleAssign = new Counter('unit_out_twice');
const doubleApprove = new Counter('approved_twice_or_lost');
const doubleReturn = new Counter('returned_twice');
const badLinkWorked = new Counter('bad_link_worked');
// Rounds skipped because the shelf had no free units left (test data, not an app fault).
const noStock = new Counter('skipped_no_stock');
const otherPersonReached = new Counter('other_persons_request_reached');
const earlyComplete = new Counter('offboarding_closed_with_items_out');
const bulkItems = new Counter('bulk_items_done');

const phase = (exec, vus, extra = {}) => ({
  executor: 'ramping-vus',
  exec,
  startVUs: 0,
  stages: [
    { target: vus, duration: '30s' },
    { target: vus, duration: DURATION },
    { target: 0, duration: '10s' },
  ],
  gracefulRampDown: '60s',
  ...extra,
});

export const options = {
  scenarios: {
    bulk: phase('bulkFlow', Math.max(2, Math.round(USERS * 0.05))),
    employees: phase('employee', EMPLOYEES),
    offboarding: phase('offboarding', Math.max(2, Math.round(USERS * 0.05))),
    accessories: phase('accessories', Math.max(2, Math.round(USERS * 0.1))),
    audit: phase('audit', Math.max(2, Math.round(USERS * 0.1))),
    singles: phase('singles', Math.max(2, Math.round(USERS * 0.2))),
  },
  setupTimeout: '5m',
  thresholds: {
    internal_errors_500: ['count<1'],
    server_errors_5xx: ['count<1'],
    unit_out_twice: ['count<1'],
    approved_twice_or_lost: ['count<1'],
    returned_twice: ['count<1'],
    bad_link_worked: ['count<1'],
    other_persons_request_reached: ['count<1'],
    offboarding_closed_with_items_out: ['count<1'],
    checks: ['rate>0.99'],
    'http_req_duration{op:bulk-approve}': ['p(95)<15000'],
    'http_req_duration{op:bulk-assign}': ['p(95)<15000'],
    'http_req_duration{op:bulk-return}': ['p(95)<15000'],
    'http_req_duration{op:employee-me}': ['p(95)<2000'],
    'http_req_duration{op:employee-request}': ['p(95)<2000'],
    'http_req_duration{op:audit}': ['p(95)<2000'],
    'http_req_duration{op:timeline}': ['p(95)<2000'],
    'http_req_duration{op:offboarding}': ['p(95)<3000'],
  },
  summaryTrendStats: ['avg', 'p(50)', 'p(95)', 'p(99)', 'max'],
};

// ---------- helpers ----------

const pick = (a) => a[Math.floor(Math.random() * a.length)];
const as = (session, op) => ({ headers: H, cookies: { nexus_session: session }, tags: { op, name: op } }); // name: one time series per action, not per URL
const allow = (session, op, ...codes) => ({ ...as(session, op), responseCallback: http.expectedStatuses(...codes) });
// A DELETE has no body, so no JSON content type either.
const allowDelete = (session, op, ...codes) => ({ ...allow(session, op, ...codes), headers: { 'x-requested-with': 'nexus' } });
const asEmployee = (cookie, op, ...codes) => ({ headers: H, cookies: { nexus_employee: cookie }, tags: { op, name: op }, responseCallback: http.expectedStatuses(...(codes.length ? codes : [200])) });
const json = (res) => {
  try {
    return JSON.parse(res.body);
  } catch {
    return null;
  }
};

function ok(res, name, ...codes) {
  const want = codes.length ? codes : [200];
  if (res.status >= 500) serverErrors.add(1, { op: name });
  if (res.status === 500) internalErrors.add(1, { op: name });
  const passed = check(res, { [`${name} ${want.join('/')}`]: (r) => want.includes(r.status) });
  // Say why, so a failed check can be traced to the API's own answer.
  if (!passed) console.warn(`${name}: ${res.status} ${String(res.body).slice(0, 200)}`);
  return passed;
}
const okAll = (responses, name, ...codes) => responses.forEach((r) => ok(r, name, ...codes));

function signIn(email) {
  const res = http.post(`${BASE}/api/auth/sign-in`, JSON.stringify({ email, password: PASSWORD }), { headers: H, tags: { op: 'sign-in' } });
  if (res.status !== 200) fail(`sign-in ${email}: ${res.status} ${res.body}`);
  return res.cookies.nexus_session[0].value;
}

let serial = 0;
const uid = (data, tag) => `${tag}-${data.stamp}-${exec.vu.idInTest}-${exec.vu.iterationInInstance}-${(serial += 1)}`;

/** n public requests from n different people (the public limits are per person). */
function submitMany(data, n, category, tag) {
  const bodies = [];
  for (let i = 0; i < n; i++) {
    const id = uid(data, tag);
    bodies.push({ method: 'POST', url: `${BASE}/api/public/requests`, body: JSON.stringify({ employeeId: id, name: `Load ${tag}`, email: `${id.toLowerCase()}@example.test`, type: 'PERMANENT', category, reason: 'Load test request' }), params: { headers: H, tags: { op: 'public-create' } } });
  }
  return http.batch(bodies).filter((r) => ok(r, 'public create', 201)).map((r) => json(r).id);
}

/** Up to n available units of one category, from a random page so VUs mostly pick different ones. */
function shelf(data, session, category, n) {
  const res = http.get(`${BASE}/api/assets?status=AVAILABLE&category=${category}&pageSize=${n}&page=${1 + Math.floor(Math.random() * 15)}`, as(session, 'shelf'));
  ok(res, 'shelf');
  const items = (json(res) || {}).items || [];
  return items.filter((u) => !u.parent_asset_id).map((u) => u.id);
}

const rootOf = (data) => pick(data.roots);
const adminOf = (data) => pick(data.admins);

// ---------- setup ----------

export function setup() {
  const roots = [];
  const admins = [];
  for (let i = 1; i <= 20; i++) roots.push(signIn(`stress-root-${i}@example.test`));
  for (let i = 21; i <= 120; i++) admins.push(signIn(`stress-admin-${i}@example.test`));
  const stamp = Date.now().toString(36).toUpperCase();
  const people = [];
  for (let i = 0; i < PEOPLE; i++) {
    const person = { employeeId: `LF-${stamp}-${i}`, name: `Load Person ${i}`, email: `lf-${stamp.toLowerCase()}-${i}@example.test` };
    const res = http.post(`${BASE}/api/employees`, JSON.stringify(person), as(roots[0], 'directory'));
    if (res.status !== 201) fail(`directory: ${res.status} ${res.body}`);
    people.push(person);
  }
  if (!shelf({}, roots[0], 'Laptop', 10).length) fail('the bulk seed is missing: run load/seed-bulk.sql first');
  return { roots, admins, stamp, people };
}

// ---------- bulk actions, crossed ----------

export function bulkFlow(data) {
  const N = 100;
  const ids = submitMany(data, N, 'Laptop', 'BK');
  if (ids.length < N) return;

  // Two Roots approve the same 100 at once, one in reverse order.
  const [a, b] = http.batch([
    { method: 'POST', url: `${BASE}/api/bulk/approve`, body: JSON.stringify({ requestIds: ids }), params: as(data.roots[0], 'bulk-approve') },
    { method: 'POST', url: `${BASE}/api/bulk/approve`, body: JSON.stringify({ requestIds: [...ids].reverse() }), params: as(data.roots[1], 'bulk-approve') },
  ]);
  if (!ok(a, 'bulk approve') || !ok(b, 'bulk approve')) return;
  const approvals = json(a).done + json(b).done;
  if (approvals !== N) doubleApprove.add(1);
  check(approvals, { 'bulk approve: each request approved exactly once': (n) => n === N });
  bulkItems.add(approvals);

  // Two Admins assign the same 100 to crossed units, while singles race them.
  const units = shelf(data, data.admins[0], 'Laptop', N);
  if (units.length < N) {
    noStock.add(1);
    return;
  }
  const itemsA = ids.map((requestId, i) => ({ requestId, assetId: units[i] }));
  const itemsB = ids.map((requestId, i) => ({ requestId, assetId: units[(i + 50) % N] })).reverse();
  const singles = [];
  for (let i = 0; i < 10; i++) singles.push({ requestId: ids[(i * 7) % N], assetId: units[(i * 13 + 25) % N] });
  const res = http.batch([
    { method: 'POST', url: `${BASE}/api/bulk/assign`, body: JSON.stringify({ items: itemsA }), params: as(adminOf(data), 'bulk-assign') },
    { method: 'POST', url: `${BASE}/api/bulk/assign`, body: JSON.stringify({ items: itemsB }), params: as(adminOf(data), 'bulk-assign') },
    ...singles.map((s) => ({ method: 'POST', url: `${BASE}/api/requests/${s.requestId}/assign`, body: JSON.stringify({ assetId: s.assetId }), params: allow(adminOf(data), 'assign', 200, 409) })),
  ]);
  if (!ok(res[0], 'bulk assign') || !ok(res[1], 'bulk assign')) return;
  okAll(res.slice(2), 'single assign racing bulk', 200, 409);
  const won = [];
  [json(res[0]).results, json(res[1]).results].forEach((list, k) => list.forEach((r) => r.ok && won.push((k === 0 ? itemsA : itemsB).find((x) => x.requestId === r.id))));
  singles.forEach((s, i) => res[2 + i].status === 200 && won.push(s));
  const unitsOut = new Set();
  const loans = new Set();
  for (const w of won) {
    if (unitsOut.has(w.assetId) || loans.has(w.requestId)) doubleAssign.add(1);
    unitsOut.add(w.assetId);
    loans.add(w.requestId);
  }
  check(won, { 'bulk assign: no unit or request twice': () => unitsOut.size === won.length && loans.size === won.length });
  bulkItems.add(won.length);

  // Two Admins bulk-return the same loans, with single returns racing.
  const out = [...loans];
  if (!out.length) return;
  const ret = http.batch([
    { method: 'POST', url: `${BASE}/api/bulk/return`, body: JSON.stringify({ requestIds: out, note: 'load return' }), params: as(adminOf(data), 'bulk-return') },
    { method: 'POST', url: `${BASE}/api/bulk/return`, body: JSON.stringify({ requestIds: [...out].reverse(), toRepair: true }), params: as(adminOf(data), 'bulk-return') },
    ...out.slice(0, 10).map((id) => ({ method: 'POST', url: `${BASE}/api/requests/${id}/return`, body: '{}', params: allow(adminOf(data), 'return', 200, 409) })),
  ]);
  if (!ok(ret[0], 'bulk return') || !ok(ret[1], 'bulk return')) return;
  okAll(ret.slice(2), 'single return racing bulk', 200, 409);
  const returns = json(ret[0]).done + json(ret[1]).done + ret.slice(2).filter((r) => r.status === 200).length;
  if (returns !== out.length) doubleReturn.add(1);
  check(returns, { 'bulk return: each loan returned exactly once': (n) => n === out.length });
  bulkItems.add(returns);
}

// ---------- employees: sign-in links and their own requests ----------

function linkFor(email) {
  for (let i = 0; i < 40; i++) {
    const res = http.get(`${MAIL}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}&limit=1`, { tags: { op: 'mailpit', name: 'mailpit-search' } });
    const m = ((json(res) || {}).messages || [])[0];
    if (m) {
      const body = json(http.get(`${MAIL}/api/v1/message/${m.ID}`, { tags: { op: 'mailpit', name: 'mailpit-message' } })) || {};
      http.del(`${MAIL}/api/v1/messages`, JSON.stringify({ IDs: [m.ID] }), { tags: { op: 'mailpit' } });
      const t = /token=([A-Za-z0-9_-]+)/.exec(body.Text || '');
      if (t) return t[1];
    }
    sleep(0.5);
  }
  return null;
}

const sessions = {};
// The app sends at most 3 sign-in links per address per 15 minutes and drops the rest silently.
let linksAsked = [];
const canAskLink = () => linksAsked.filter((t) => Date.now() - t < 15 * 60_000).length < 3;
function employeeSession(person) {
  if (sessions[person.email]) return sessions[person.email];
  linksAsked.push(Date.now());
  ok(http.post(`${BASE}/api/public/employee/sign-in-link`, JSON.stringify({ email: person.email }), { headers: H, tags: { op: 'link' } }), 'sign-in link', 202);
  const token = linkFor(person.email);
  if (!check(token, { 'sign-in email arrived': (t) => !!t })) return null;
  const res = http.post(`${BASE}/api/public/employee/session`, JSON.stringify({ token }), { headers: H, tags: { op: 'employee-session' } });
  if (!ok(res, 'employee session', 204)) return null;
  // The same link a second time never works.
  const again = http.post(`${BASE}/api/public/employee/session`, JSON.stringify({ token }), { headers: H, tags: { op: 'employee-session' }, responseCallback: http.expectedStatuses(400) });
  ok(again, 'used link refused', 400);
  if (again.status < 300) badLinkWorked.add(1);
  sessions[person.email] = res.cookies.nexus_employee[0].value;
  return sessions[person.email];
}

export function employee(data) {
  const me = data.people[(exec.vu.idInTest - 1) % data.people.length];
  if (!sessions[me.email] && !canAskLink()) return sleep(5);
  const cookie = employeeSession(me);
  if (!cookie) return sleep(5);
  const mine = http.get(`${BASE}/api/employee/me`, asEmployee(cookie, 'employee-me', 200, 401));
  if (mine.status === 401) {
    delete sessions[me.email];
    return;
  }
  ok(mine, 'employee me');
  const list = (json(mine) || {}).requests || [];
  const r = Math.random();
  if (r < 0.4) {
    ok(http.post(`${BASE}/api/employee/requests`, JSON.stringify({ type: 'PERMANENT', category: pick(['Laptop', 'Monitor', 'Mouse']), reason: 'Load test request' }), asEmployee(cookie, 'employee-request', 201, 429)), 'employee request', 201, 429);
  } else if (r < 0.55) {
    const p = list.find((x) => x.status === 'PENDING');
    if (p) ok(http.patch(`${BASE}/api/employee/requests/${p.id}`, JSON.stringify({ type: 'PERMANENT', category: 'Monitor', reason: 'Changed to a monitor' }), asEmployee(cookie, 'employee-request', 200, 409)), 'employee edit', 200, 409);
  } else if (r < 0.7) {
    const p = list.find((x) => x.status === 'PENDING' || x.status === 'APPROVED');
    if (p) ok(http.post(`${BASE}/api/employee/requests/${p.id}/cancel`, '{}', asEmployee(cookie, 'employee-request', 200, 409)), 'employee cancel', 200, 409);
  } else if (r < 0.8) {
    // Someone else's request: always the same 404 as one that doesn't exist.
    const other = data.people[(exec.vu.idInTest + 1) % data.people.length];
    const theirs = sessions[other.email] ? ((json(http.get(`${BASE}/api/employee/me`, asEmployee(sessions[other.email], 'employee-me', 200, 401))) || {}).requests || [])[0] : null;
    if (theirs) {
      const res = http.patch(`${BASE}/api/employee/requests/${theirs.id}`, JSON.stringify({ type: 'PERMANENT', category: 'Laptop', reason: 'Not mine at all' }), asEmployee(cookie, 'employee-probe', 404));
      ok(res, 'other persons request hidden', 404);
      if (res.status < 300) otherPersonReached.add(1);
      const cancel = http.post(`${BASE}/api/employee/requests/${theirs.id}/cancel`, '{}', asEmployee(cookie, 'employee-probe', 404));
      ok(cancel, 'other persons cancel hidden', 404);
      if (cancel.status < 300) otherPersonReached.add(1);
    }
  } else if (r < 0.9) {
    // A guessed link never works.
    const guess = Array.from({ length: 43 }, () => pick('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'.split(''))).join('');
    const res = http.post(`${BASE}/api/public/employee/session`, JSON.stringify({ token: guess }), { headers: H, tags: { op: 'employee-probe' }, responseCallback: http.expectedStatuses(400) });
    ok(res, 'guessed link refused', 400);
    if (res.status < 300) badLinkWorked.add(1);
    // Staff routes never take an employee session.
    ok(http.get(`${BASE}/api/audit`, asEmployee(cookie, 'employee-probe', 401)), 'employee kept out of audit', 401);
  } else if (r < 0.93 && canAskLink()) {
    ok(http.post(`${BASE}/api/employee/sign-out`, '{}', asEmployee(cookie, 'employee-sign-out', 204)), 'employee sign out', 204);
    delete sessions[me.email];
  }
  sleep(1 + Math.random() * 2);
}

// ---------- offboarding ----------

export function offboarding(data) {
  const root = rootOf(data);
  const admin = adminOf(data);
  const id = uid(data, 'OB');
  const email = `${id.toLowerCase()}@example.test`;
  const loans = [];
  const units = shelf(data, admin, 'Laptop', 30);
  if (!units.length) {
    noStock.add(1);
    return;
  }
  for (let k = 0; k < 3; k++) {
    const res = http.post(`${BASE}/api/public/requests`, JSON.stringify({ employeeId: id, name: 'Leaving Person', email, type: 'PERMANENT', category: 'Laptop', reason: 'Load test request' }), { headers: H, tags: { op: 'public-create' } });
    if (!ok(res, 'public create', 201)) return;
    const rid = json(res).id;
    if (!ok(http.post(`${BASE}/api/requests/${rid}/approve`, '{}', as(root, 'approve')), 'approve')) return;
    // Another VU may take the same unit first; try a few.
    for (let t = 0; t < 5; t++) {
      const a = http.post(`${BASE}/api/requests/${rid}/assign`, JSON.stringify({ assetId: pick(units) }), allow(admin, 'assign', 200, 409));
      ok(a, 'assign', 200, 409);
      if (a.status === 200) {
        loans.push(rid);
        break;
      }
    }
  }
  if (!loans.length) return;

  // Two Roots start the same offboarding at once: one wins.
  const starts = http.batch([0, 1].map((i) => ({ method: 'POST', url: `${BASE}/api/offboardings`, body: JSON.stringify({ employeeId: id, name: 'Leaving Person' }), params: allow(data.roots[i], 'offboarding', 201, 409) })));
  okAll(starts, 'offboarding start', 201, 409);
  const winner = starts.find((r) => r.status === 201);
  if (!check(starts, { 'offboarding start: exactly one wins': (s) => s.filter((r) => r.status === 201).length === 1 }) || !winner) return;
  const ob = json(winner).offboarding.id;
  // Take the loans from the checklist: another VU may have assigned one of these requests first.
  const listed = (json(http.get(`${BASE}/api/offboardings/${ob}`, as(root, 'offboarding'))) || {}).items || [];
  loans.length = 0;
  for (const i of listed) if (i.state === 'OUT') loans.push(i.request_id);
  if (!loans.length) return;

  // Bulk return, a single return, marking one lost and an early complete, all at once.
  const [lost, ...rest] = loans;
  const batch = http.batch([
    { method: 'POST', url: `${BASE}/api/offboardings/${ob}/complete`, body: '{}', params: allow(root, 'offboarding', 200, 409) },
    ...(rest.length ? [{ method: 'POST', url: `${BASE}/api/bulk/return`, body: JSON.stringify({ requestIds: rest }), params: as(admin, 'bulk-return') }] : []),
    ...rest.map((rid) => ({ method: 'POST', url: `${BASE}/api/requests/${rid}/return`, body: '{}', params: allow(adminOf(data), 'return', 200, 409) })),
    { method: 'POST', url: `${BASE}/api/offboardings/${ob}/items/${lost}/lost`, body: JSON.stringify({ note: 'Left it on a train' }), params: allow(root, 'offboarding', 200, 409) },
    { method: 'POST', url: `${BASE}/api/offboardings/${ob}/complete`, body: '{}', params: allow(rootOf(data), 'offboarding', 200, 409) },
  ]);
  okAll(batch, 'offboarding race', 200, 409);
  // Whatever won, it can close now (or is already closed).
  const done = http.post(`${BASE}/api/offboardings/${ob}/complete`, '{}', allow(root, 'offboarding', 200, 409));
  ok(done, 'offboarding complete', 200, 409);
  const after = json(http.get(`${BASE}/api/offboardings/${ob}`, as(root, 'offboarding'))) || {};
  const stillOut = (after.items || []).filter((i) => i.state === 'OUT').length;
  if (after.offboarding && after.offboarding.status === 'COMPLETED' && stillOut > 0) earlyComplete.add(1);
  if (!check(after, { 'offboarding: closed and nothing out': (a) => a.offboarding && a.offboarding.status === 'COMPLETED' && stillOut === 0 })) {
    console.warn(`offboarding left ${after.offboarding && after.offboarding.status} with ${stillOut} out; race: ${batch.map((r) => `${r.status} ${String(r.body).slice(0, 160)}`).join(' | ')}; final: ${done.status} ${String(done.body).slice(0, 160)}`);
  }
}

// ---------- accessories ----------

let tag = 0;
function newUnit(data, category) {
  tag += 1;
  const sn = `${data.stamp}-${exec.vu.idInTest}-${tag}`;
  const res = http.post(
    `${BASE}/api/assets`,
    JSON.stringify({ brand: 'Dell', model: 'Load', category, serialNumber: `ACC-SN-${sn}`, serviceId: `ACC-TAG-${sn}`, specs: 'i5 / 16GB', purchaseDate: '2025-01-15' }),
    as(rootOf(data), 'asset-create'),
  );
  return ok(res, 'asset create', 201) ? json(res).asset.id : null;
}

export function accessories(data) {
  const admin = adminOf(data);
  // A PC: no other scenario picks PCs off the shelf, so nobody else can hand this one out first.
  const laptop = newUnit(data, 'PC');
  const chargers = [newUnit(data, 'Charger'), newUnit(data, 'Charger')];
  if (!laptop || chargers.some((c) => !c)) return;
  // Link both at once, from two Admins.
  okAll(http.batch(chargers.map((c) => ({ method: 'POST', url: `${BASE}/api/assets/${laptop}/accessories`, body: JSON.stringify({ accessoryId: c }), params: as(adminOf(data), 'accessory-link') }))), 'link accessory');

  const id = uid(data, 'AC');
  const req = http.post(`${BASE}/api/public/requests`, JSON.stringify({ employeeId: id, name: 'Accessory Person', email: `${id.toLowerCase()}@example.test`, type: 'PERMANENT', category: 'PC', reason: 'Load test request' }), { headers: H, tags: { op: 'public-create' } });
  if (!ok(req, 'public create', 201)) return;
  const rid = json(req).id;
  if (!ok(http.post(`${BASE}/api/requests/${rid}/approve`, '{}', as(rootOf(data), 'approve')), 'approve')) return;

  // Assign the laptop while someone tries to unlink a charger and someone scraps the other.
  const race1 = http.batch([
    { method: 'POST', url: `${BASE}/api/requests/${rid}/assign`, body: JSON.stringify({ assetId: laptop }), params: allow(admin, 'assign', 200, 409) },
    { method: 'DELETE', url: `${BASE}/api/assets/${laptop}/accessories/${chargers[0]}`, body: null, params: allowDelete(adminOf(data), 'accessory-unlink', 200, 409) },
    { method: 'POST', url: `${BASE}/api/bulk/scrap`, body: JSON.stringify({ assetIds: [chargers[1]] }), params: as(rootOf(data), 'bulk-scrap') },
  ]);
  okAll(race1, 'assign vs unlink vs scrap', 200, 409);
  if (race1[0].status !== 200) return;

  // Return while a bulk scrap of the laptop and its charger and an unlink race it.
  const race2 = http.batch([
    { method: 'POST', url: `${BASE}/api/requests/${rid}/return`, body: '{}', params: allow(admin, 'return', 200, 409) },
    { method: 'POST', url: `${BASE}/api/bulk/scrap`, body: JSON.stringify({ assetIds: [laptop, ...chargers] }), params: as(rootOf(data), 'bulk-scrap') },
    { method: 'DELETE', url: `${BASE}/api/assets/${laptop}/accessories/${chargers[1]}`, body: null, params: allowDelete(adminOf(data), 'accessory-unlink', 200, 404, 409) },
  ]);
  okAll(race2, 'return vs scrap vs unlink', 200, 404, 409);
  const bulk = json(race2[1]) || {};
  // A bulk scrap never closes someone's loan: if the return lost the race, the laptop was refused.
  check(bulk, { 'bulk scrap never closes a loan': (b) => race2[0].status === 200 || !(b.results || []).some((r) => r.id === laptop && r.ok) });
}

// ---------- audit log and timelines ----------

const ENTITIES = ['assets', 'asset_requests', 'asset_revisions', 'users', 'employees', 'offboardings'];
export function audit(data) {
  const root = rootOf(data);
  const r = Math.random();
  if (r < 0.5) {
    ok(http.get(`${BASE}/api/audit?entity=${pick(ENTITIES)}&pageSize=50&page=${1 + Math.floor(Math.random() * 20)}`, as(root, 'audit')), 'audit list');
  } else if (r < 0.7) {
    ok(http.get(`${BASE}/api/audit?actor=${encodeURIComponent(pick(['Stress', 'Root', 'Admin', 'Load']))}&pageSize=50`, as(root, 'audit')), 'audit by actor');
  } else if (r < 0.9) {
    const units = shelf(data, root, pick(['Laptop', 'Monitor']), 20);
    if (units.length) ok(http.get(`${BASE}/api/reports/assets/${pick(units)}/timeline`, as(root, 'timeline')), 'unit timeline');
  } else {
    // Admins can't read the audit log, and nobody can write or delete it through the API.
    ok(http.get(`${BASE}/api/audit`, allow(adminOf(data), 'audit-probe', 403)), 'admin kept out of audit', 403);
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) ok(http.request(m, `${BASE}/api/audit`, '{}', allow(root, 'audit-probe', 404, 405)), `audit ${m} refused`, 404, 405);
  }
  sleep(0.5 + Math.random());
}

// ---------- single actions on the same requests the bulk flow uses ----------

export function singles(data) {
  const root = rootOf(data);
  const res = http.get(`${BASE}/api/reports/requests?view=queue&status=APPROVED&pageSize=20&page=1`, as(root, 'queue'));
  ok(res, 'queue');
  const reqs = ((json(res) || {}).items || []).filter((x) => x.category === 'Laptop');
  if (reqs.length && Math.random() < 0.5) {
    const units = shelf(data, root, 'Laptop', 20);
    if (units.length) ok(http.post(`${BASE}/api/requests/${pick(reqs).id}/assign`, JSON.stringify({ assetId: pick(units) }), allow(adminOf(data), 'assign', 200, 409)), 'single assign', 200, 409);
  } else {
    const loans = ((json(http.get(`${BASE}/api/reports/requests?view=loans&pageSize=20&page=1`, as(root, 'loans'))) || {}).items || []);
    if (loans.length) ok(http.post(`${BASE}/api/requests/${pick(loans).id}/return`, '{}', allow(adminOf(data), 'return', 200, 409)), 'single return', 200, 409);
  }
  sleep(0.5 + Math.random());
}
