// Stress test: many staff and the public using every operation at once, on a large fleet.
//
//   docker run --rm --network host -v "$PWD/load:/load" \
//     -e BASE_URL=http://localhost:8080 -e STAFF_PASSWORD=... -e PROFILE=steady -e USERS=1000 \
//     grafana/k6 run /load/stress.js
//
// Needs the stress staff from load/seed-bulk.sql (20 Root and 100 Admin accounts,
// stress-root-N / stress-admin-N @example.test) and RATE_LIMIT_ENABLED=false, because
// all traffic comes from one address.
//
// PROFILE
//   steady     USERS staff browsing and working with 1 to 3 s think time, plus public traffic
//              and races, for DURATION (default 3m). Run it at rising USERS to find the knee.
//   breakpoint no think time: request rate climbs from 50/s to MAX_RATE/s; finds where it breaks.
//   soak       steady at USERS for DURATION (use 15m or more) to show leaks and pool exhaustion.
//
// Every race iteration fires the same change from several sessions at the same moment and
// checks that exactly one wins and the rest get 409, so lost updates and double
// assignments show up as failed checks, not just as slow requests.
import http from 'k6/http';
import { check, fail, sleep } from 'k6';
import { Counter, Rate } from 'k6/metrics';
import exec from 'k6/execution';

const BASE = __ENV.BASE_URL || 'http://localhost:8080';
const PROFILE = __ENV.PROFILE || 'steady';
const USERS = Number(__ENV.USERS || 500);
const DURATION = __ENV.DURATION || '3m';
const MAX_RATE = Number(__ENV.MAX_RATE || 1500);
const PASSWORD = __ENV.STAFF_PASSWORD || 'Stress-Pass-2026';
const H = { 'content-type': 'application/json', 'x-requested-with': 'nexus' };
const CATS = ['Laptop', 'Monitor', 'Keyboard', 'Mouse', 'PC', 'Mobiles', 'iMac'];
const BRANDS = ['Dell', 'HP', 'Lenovo', 'Apple', 'Asus', 'Acer', 'Logitech', 'Samsung'];

const raceWinners = new Rate('race_exactly_one_winner');
const raceLosersWrong = new Counter('race_loser_not_409');
const doubleWinners = new Counter('race_two_winners');
const publicCreated = new Counter('public_requests_created');
const assetsCreated = new Counter('assets_created');
const importedRows = new Counter('imported_rows');
const serverErrors = new Counter('server_errors_5xx');
// 500 means a bug. 502 and 503 are expected while the API or database restarts in a chaos run.
const internalErrors = new Counter('internal_errors_500');

const think = () => {
  if (PROFILE !== 'breakpoint') sleep(1 + Math.random() * 2);
};

function scenarios() {
  if (PROFILE === 'breakpoint') {
    return {
      climb: {
        executor: 'ramping-arrival-rate',
        exec: 'mixed',
        startRate: 50,
        timeUnit: '1s',
        preAllocatedVUs: 400,
        maxVUs: 3000,
        stages: [
          { target: Math.round(MAX_RATE / 4), duration: '1m' },
          { target: Math.round(MAX_RATE / 2), duration: '1m' },
          { target: MAX_RATE, duration: '2m' },
          { target: MAX_RATE, duration: '1m' },
        ],
      },
    };
  }
  const browse = Math.round(USERS * 0.7);
  const work = Math.max(1, Math.round(USERS * 0.2));
  const pub = Math.max(1, USERS - browse - work);
  return {
    browse: {
      executor: 'ramping-vus',
      exec: 'browse',
      startVUs: 0,
      stages: [
        { target: browse, duration: '45s' },
        { target: browse, duration: DURATION },
        { target: 0, duration: '15s' },
      ],
      gracefulRampDown: '30s',
    },
    work: {
      executor: 'ramping-vus',
      exec: 'work',
      startVUs: 0,
      stages: [
        { target: work, duration: '45s' },
        { target: work, duration: DURATION },
        { target: 0, duration: '15s' },
      ],
      gracefulRampDown: '30s',
    },
    public: {
      executor: 'ramping-vus',
      exec: 'publicUser',
      startVUs: 0,
      stages: [
        { target: pub, duration: '45s' },
        { target: pub, duration: DURATION },
        { target: 0, duration: '15s' },
      ],
      gracefulRampDown: '30s',
    },
    races: { executor: 'constant-vus', exec: 'races', vus: 8, duration: DURATION, startTime: '45s' },
    signIns: { executor: 'constant-arrival-rate', exec: 'signInOut', rate: 2, timeUnit: '1s', duration: DURATION, startTime: '45s', preAllocatedVUs: 20 },
  };
}

export const options = {
  scenarios: scenarios(),
  setupTimeout: '5m',
  teardownTimeout: '2m',
  thresholds: {
    internal_errors_500: ['count<1'],
    server_errors_5xx: [__ENV.CHAOS ? 'count>=0' : 'count<1'],
    http_req_failed: [__ENV.CHAOS ? 'rate<0.2' : 'rate<0.01'],
    race_exactly_one_winner: ['rate==1'],
    race_loser_not_409: ['count<1'],
    race_two_winners: ['count<1'],
    checks: [__ENV.CHAOS ? 'rate>0.8' : 'rate>0.99'],
    'http_req_duration{op:assets-list}': ['p(95)<2000'],
    'http_req_duration{op:assets-search}': ['p(95)<2000'],
    'http_req_duration{op:assets-filter}': ['p(95)<2000'],
    'http_req_duration{op:assets-scrapped}': ['p(95)<2000'],
    'http_req_duration{op:facets}': ['p(95)<2000'],
    'http_req_duration{op:asset-profile}': ['p(95)<2000'],
    'http_req_duration{op:queue}': ['p(95)<2000'],
    'http_req_duration{op:loans}': ['p(95)<2000'],
    'http_req_duration{op:history}': ['p(95)<2000'],
    'http_req_duration{op:requests-search}': ['p(95)<2000'],
    'http_req_duration{op:request-detail}': ['p(95)<2000'],
    'http_req_duration{op:dashboard}': ['p(95)<2000'],
    'http_req_duration{op:revisions}': ['p(95)<2000'],
    'http_req_duration{op:me}': ['p(95)<2000'],
    'http_req_duration{op:public-create}': ['p(95)<2000'],
    'http_req_duration{op:track}': ['p(95)<2000'],
    'http_req_duration{op:approve}': ['p(95)<2000'],
    'http_req_duration{op:assign}': ['p(95)<2000'],
    'http_req_duration{op:return}': ['p(95)<2000'],
    'http_req_duration{op:reject}': ['p(95)<2000'],
    'http_req_duration{op:maintenance}': ['p(95)<2000'],
    'http_req_duration{op:scrap}': ['p(95)<2000'],
    'http_req_duration{op:asset-create}': ['p(95)<2000'],
    'http_req_duration{op:revision-propose}': ['p(95)<2000'],
    'http_req_duration{op:revision-approve}': ['p(95)<2000'],
    'http_req_duration{op:import}': ['p(95)<2000'],
    'http_req_duration{op:export}': ['p(95)<2000'],
    'http_req_duration{op:sign-in}': ['p(95)<2000'],
  },
  summaryTrendStats: ['avg', 'p(50)', 'p(95)', 'p(99)', 'max'],
  discardResponseBodies: false,
};

// ---------- setup: sign in every stress account and collect ids to work with ----------

function signIn(email) {
  const res = http.post(`${BASE}/api/auth/sign-in`, JSON.stringify({ email, password: PASSWORD }), { headers: H, tags: { op: 'sign-in' } });
  if (res.status !== 200) fail(`sign-in ${email}: ${res.status} ${res.body}`);
  return res.cookies.nexus_session[0].value;
}

export function setup() {
  const roots = [];
  const admins = [];
  for (let i = 1; i <= 20; i++) roots.push(signIn(`stress-root-${i}@example.test`));
  for (let i = 21; i <= 120; i++) admins.push(signIn(`stress-admin-${i}@example.test`));
  const jar = { headers: H, cookies: { nexus_session: roots[0] } };
  const loans = JSON.parse(http.get(`${BASE}/api/reports/requests?view=loans&pageSize=200`, jar).body).items;
  const history = JSON.parse(http.get(`${BASE}/api/reports/requests?view=history&pageSize=200&page=37`, jar).body).items;
  const units = JSON.parse(http.get(`${BASE}/api/assets?pageSize=200&page=123`, jar).body).items;
  if (!loans.length || !history.length || !units.length) fail('the bulk seed is missing: run load/seed-bulk.sql first');
  const before = JSON.parse(http.get(`${BASE}/api/reports/dashboard?tz=Asia/Kolkata`, jar).body).cards;
  return {
    roots,
    admins,
    stamp: Date.now().toString(36).toUpperCase(),
    tracked: history.concat(loans).map((r) => ({ id: r.id, employeeId: r.employee_id })),
    requestIds: history.concat(loans).map((r) => r.id),
    unitIds: units.map((u) => u.id),
    before,
  };
}

// ---------- helpers ----------

const pick = (a) => a[Math.floor(Math.random() * a.length)];
const as = (session, op) => ({ headers: H, cookies: { nexus_session: session }, tags: { op } });
const allow = (session, op, ...codes) => ({ ...as(session, op), responseCallback: http.expectedStatuses(...codes) });

function ok(res, name, ...codes) {
  const want = codes.length ? codes : [200];
  if (res.status >= 500) serverErrors.add(1, { op: name });
  if (res.status === 500) internalErrors.add(1, { op: name });
  return check(res, { [`${name} ${want.join('/')}`]: (r) => want.includes(r.status) });
}

function json(res) {
  try {
    return JSON.parse(res.body);
  } catch {
    return null;
  }
}

function rootSession(data) {
  return data.roots[(exec.vu.idInTest - 1) % data.roots.length];
}
function adminSession(data) {
  return data.admins[(exec.vu.idInTest - 1) % data.admins.length];
}

function createRequest(data, type = 'PERMANENT', category = 'Laptop') {
  const emp = `ST-${data.stamp}-${exec.vu.idInTest}-${exec.vu.iterationInInstance}-${Math.floor(Math.random() * 1e6)}`;
  const body = { employeeId: emp, name: 'Stress User', email: `${emp.toLowerCase()}@example.test`, type, category, reason: 'stress test request' };
  if (type === 'TEMPORARY') {
    const d = new Date(Date.now() + 7 * 864e5);
    body.returnDate = d.toISOString().slice(0, 10);
  }
  if (type === 'REPLACEMENT') body.replacementServiceId = 'SVC-OLD-1';
  const res = http.post(`${BASE}/api/public/requests`, JSON.stringify(body), { headers: H, tags: { op: 'public-create' } });
  if (!ok(res, 'public create', 201)) return null;
  publicCreated.add(1);
  return { id: json(res).id, employeeId: emp };
}

function createUnit(data, session, category = 'Laptop') {
  const n = `${data.stamp}-${exec.vu.idInTest}-${exec.vu.iterationInInstance}-${Math.floor(Math.random() * 1e9)}`;
  const res = http.post(
    `${BASE}/api/assets`,
    JSON.stringify({ brand: pick(BRANDS), model: 'Stress', category, serialNumber: `SS-${n}`, serviceId: `SV-${n}`, specs: '16GB,512GB,i7', purchaseDate: '2025-01-15' }),
    as(session, 'asset-create'),
  );
  if (!ok(res, 'asset create', 201, 200)) return null;
  assetsCreated.add(1);
  return json(res).id ?? json(res).asset?.id;
}

// ---------- browsing: what Admins and Roots read all day ----------

export function browse(data) {
  const s = Math.random() < 0.2 ? rootSession(data) : adminSession(data);
  const r = Math.random();
  let res;
  if (r < 0.2) {
    res = http.get(`${BASE}/api/assets?category=${pick(CATS)}&status=IN_SERVICE&page=${1 + Math.floor(Math.random() * 50)}&pageSize=50&tz=Asia/Kolkata`, as(s, 'assets-list'));
  } else if (r < 0.32) {
    res = http.get(`${BASE}/api/assets?q=${encodeURIComponent(pick(['sn-b00', 'svc-b01', 'employee 1', 'dell model 3', 'b0042']))}&pageSize=50`, as(s, 'assets-search'));
  } else if (r < 0.4) {
    res = http.get(`${BASE}/api/assets?ram=16GB&storage=512GB&cpu=i7&brand=${pick(BRANDS)}&sort=${pick(['newest', 'oldest', 'purchase_desc', 'purchase_asc'])}&pageSize=50`, as(s, 'assets-filter'));
  } else if (r < 0.45) {
    res = http.get(`${BASE}/api/assets?status=SCRAP&sort=scrapped_desc&scrappedFrom=2026-01-01&pageSize=50`, as(s, 'assets-scrapped'));
  } else if (r < 0.5) {
    res = http.get(`${BASE}/api/assets/facets`, as(s, 'facets'));
  } else if (r < 0.56) {
    const id = pick(data.unitIds);
    res = http.get(`${BASE}/api/reports/assets/${id}`, as(s, 'asset-profile'));
  } else if (r < 0.66) {
    res = http.get(`${BASE}/api/reports/requests?view=queue&pageSize=50&page=${1 + Math.floor(Math.random() * 20)}`, as(s, 'queue'));
  } else if (r < 0.74) {
    res = http.get(`${BASE}/api/reports/requests?view=loans&type=TEMPORARY&pageSize=50&page=${1 + Math.floor(Math.random() * 100)}`, as(s, 'loans'));
  } else if (r < 0.82) {
    res = http.get(
      `${BASE}/api/reports/requests?view=history&from=2025-06-01&to=2026-06-01&category=${pick(CATS)}&page=${1 + Math.floor(Math.random() * 200)}&pageSize=50&tz=Asia/Kolkata`,
      as(s, 'history'),
    );
  } else if (r < 0.86) {
    res = http.get(`${BASE}/api/reports/requests?view=all&q=${encodeURIComponent(pick(['emp-12', 'req-0004', 'employee 77']))}&pageSize=50`, as(s, 'requests-search'));
  } else if (r < 0.9) {
    res = http.get(`${BASE}/api/reports/requests/${pick(data.requestIds)}`, as(s, 'request-detail'));
  } else if (r < 0.97) {
    res = http.get(`${BASE}/api/reports/dashboard?tz=Asia/Kolkata`, as(s, 'dashboard'));
  } else if (r < 0.99) {
    res = http.get(`${BASE}/api/reports/revisions?view=pending`, as(s, 'revisions'));
  } else {
    res = http.get(`${BASE}/api/auth/me`, as(s, 'me'));
  }
  ok(res, 'browse');
  think();
}

// ---------- the public: new requests and tracking ----------

export function publicUser(data) {
  if (Math.random() < 0.35) {
    createRequest(data, pick(['PERMANENT', 'TEMPORARY', 'REPLACEMENT']), pick(CATS));
  } else {
    const t = pick(data.tracked);
    ok(http.post(`${BASE}/api/public/track`, JSON.stringify({ requestId: t.id, employeeId: t.employeeId }), { headers: H, tags: { op: 'track' } }), 'track');
    // A wrong guess must look exactly like an unknown ID.
    if (Math.random() < 0.1) {
      ok(
        http.post(`${BASE}/api/public/track`, JSON.stringify({ requestId: t.id, employeeId: 'NOT-THEM' }), {
          headers: H,
          tags: { op: 'track-wrong' },
          responseCallback: http.expectedStatuses(404),
        }),
        'track wrong',
        404,
      );
    }
  }
  think();
}

// ---------- staff work: every write path ----------

function lifecycle(data) {
  const root = rootSession(data);
  const admin = adminSession(data);
  const req = createRequest(data, pick(['PERMANENT', 'TEMPORARY']), 'Laptop');
  if (!req) return;
  if (!ok(http.post(`${BASE}/api/requests/${req.id}/approve`, '{}', as(root, 'approve')), 'approve')) return;
  const unit = createUnit(data, root, 'Laptop');
  if (!unit) return;
  if (!ok(http.post(`${BASE}/api/requests/${req.id}/assign`, JSON.stringify({ assetId: unit }), as(admin, 'assign')), 'assign')) return;
  ok(http.post(`${BASE}/api/requests/${req.id}/return`, JSON.stringify({ note: 'stress return', toRepair: Math.random() < 0.2 }), as(admin, 'return')), 'return');
}

function rejectOne(data) {
  const req = createRequest(data, 'PERMANENT', pick(CATS));
  if (req) ok(http.post(`${BASE}/api/requests/${req.id}/reject`, JSON.stringify({ reason: 'stress reject' }), as(rootSession(data), 'reject')), 'reject');
}

function maintenanceCycle(data) {
  const root = rootSession(data);
  const admin = adminSession(data);
  const unit = createUnit(data, root, pick(CATS));
  if (!unit) return;
  if (!ok(http.post(`${BASE}/api/assets/${unit}/maintenance`, JSON.stringify({ note: 'screen flicker' }), as(admin, 'maintenance')), 'maintenance')) return;
  ok(http.post(`${BASE}/api/assets/${unit}/maintenance/complete`, '{}', as(admin, 'maintenance-done')), 'maintenance done');
  if (Math.random() < 0.3) ok(http.post(`${BASE}/api/assets/${unit}/scrap`, JSON.stringify({ reason: 'stress scrap' }), as(root, 'scrap')), 'scrap');
}

function revisionCycle(data) {
  const root = rootSession(data);
  const admin = adminSession(data);
  const unit = createUnit(data, root, 'Monitor');
  if (!unit) return;
  const n = `${data.stamp}-${exec.vu.idInTest}-${exec.vu.iterationInInstance}-${Math.floor(Math.random() * 1e9)}`;
  const p = http.post(
    `${BASE}/api/assets/${unit}/revisions`,
    JSON.stringify({ brand: 'Samsung', model: 'Edited', category: 'Monitor', serial_number: `SE-${n}`, service_id: `VE-${n}`, specs: '27in' }),
    as(admin, 'revision-propose'),
  );
  if (!ok(p, 'revision propose', 201, 200)) return;
  const rev = json(p);
  const id = rev.id ?? rev.revision?.id;
  if (Math.random() < 0.7) ok(http.post(`${BASE}/api/revisions/${id}/approve`, '{}', as(root, 'revision-approve')), 'revision approve');
  else ok(http.post(`${BASE}/api/revisions/${id}/reject`, JSON.stringify({ reason: 'not right' }), as(root, 'revision-reject')), 'revision reject');
}

function importBatch(data) {
  const rows = ['brand,model,category,specification,serial number,service id,date of purchase'];
  const n = `${data.stamp}-${exec.vu.idInTest}-${exec.vu.iterationInInstance}-${Math.floor(Math.random() * 1e9)}`;
  for (let i = 0; i < 50; i++) rows.push(`${pick(BRANDS)},Bulk ${i},${pick(CATS)},"8GB, 256GB",IS-${n}-${i},IV-${n}-${i},12-0${1 + (i % 9)}-2025`);
  // One duplicate row: it must be rejected, not saved twice.
  rows.push(rows[1]);
  const res = http.post(`${BASE}/api/assets/import`, JSON.stringify({ csv: rows.join('\n') }), { ...as(rootSession(data), 'import'), timeout: '60s' });
  if (ok(res, 'import')) {
    const rep = json(res).report;
    importedRows.add(rep.successCount);
    check(rep, { 'import saved 50 and refused the duplicate': (x) => x.successCount === 50 });
  }
}

function exportOnce(data) {
  const res = http.get(`${BASE}/api/reports/requests/export?view=history&from=2026-01-01&to=2026-03-31&category=Laptop`, { ...as(adminSession(data), 'export'), timeout: '60s' });
  ok(res, 'export');
}

export function work(data) {
  const r = Math.random();
  if (r < 0.45) lifecycle(data);
  else if (r < 0.6) rejectOne(data);
  else if (r < 0.75) maintenanceCycle(data);
  else if (r < 0.9) revisionCycle(data);
  else if (r < 0.97) importBatch(data);
  else exportOnce(data);
  think();
}

// ---------- races: the same change from several sessions at the same moment ----------

function exactlyOne(responses, name) {
  const wins = responses.filter((r) => r.status === 200).length;
  const wrong = responses.filter((r) => r.status !== 200 && r.status !== 409 && !(__ENV.CHAOS && (r.status === 502 || r.status === 503 || r.status === 0)));
  for (const w of wrong) {
    raceLosersWrong.add(1, { race: name });
    if (w.status >= 500) serverErrors.add(1, { op: name });
    if (w.status === 500) internalErrors.add(1, { op: name });
  }
  if (wins > 1) doubleWinners.add(1, { race: name });
  // During a chaos run a loser may get 502/503 instead of 409; two winners is never fine.
  raceWinners.add(wins === 1 || (!!__ENV.CHAOS && wins === 0), { race: name });
  if (wins !== 1 || wrong.length) console.error(`race ${name}: ${wins} winners, codes ${responses.map((r) => r.status).join(',')}`);
}

const batchOf = (data, n, method, url, body, name) =>
  Array.from({ length: n }, (_, i) => ({
    method,
    url,
    body,
    params: allow(data.roots[i % data.roots.length], name, 200, 409),
  }));

export function races(data) {
  const r = Math.random();
  const root = rootSession(data);
  if (r < 0.25) {
    // Ten Roots approve the same request.
    const req = createRequest(data);
    if (req) exactlyOne(http.batch(batchOf(data, 10, 'POST', `${BASE}/api/requests/${req.id}/approve`, '{}', 'race-approve')), 'approve');
  } else if (r < 0.5) {
    // Six approved requests all grab the same unit: one loan, never two.
    const unit = createUnit(data, root, 'Laptop');
    const reqs = [];
    for (let i = 0; i < 6; i++) {
      const q = createRequest(data);
      if (q && ok(http.post(`${BASE}/api/requests/${q.id}/approve`, '{}', as(root, 'approve')), 'approve')) reqs.push(q.id);
    }
    if (!unit || reqs.length < 2) return;
    exactlyOne(
      http.batch(reqs.map((id, i) => ({ method: 'POST', url: `${BASE}/api/requests/${id}/assign`, body: JSON.stringify({ assetId: unit }), params: allow(data.roots[i], 'race-assign', 200, 409) }))),
      'assign-unit',
    );
    // Clear the approved leftovers so the queue doesn't grow without end.
    for (const id of reqs) http.post(`${BASE}/api/requests/${id}/reject`, JSON.stringify({ reason: 'race leftover' }), allow(root, 'cleanup', 200, 409));
  } else if (r < 0.7) {
    // One request, five units, five Admins assigning at once: the request gets one unit.
    const q = createRequest(data);
    if (!q || !ok(http.post(`${BASE}/api/requests/${q.id}/approve`, '{}', as(root, 'approve')), 'approve')) return;
    const units = [];
    for (let i = 0; i < 5; i++) units.push(createUnit(data, root, 'Laptop'));
    // During a chaos run a unit can fail to be created; racing with a missing unit only tests validation.
    if (units.some((u) => !u)) return;
    exactlyOne(
      http.batch(units.map((u, i) => ({ method: 'POST', url: `${BASE}/api/requests/${q.id}/assign`, body: JSON.stringify({ assetId: u }), params: allow(data.admins[i], 'race-assign', 200, 409) }))),
      'assign-request',
    );
    // And five returns of that loan: one return.
    exactlyOne(http.batch(batchOf(data, 5, 'POST', `${BASE}/api/requests/${q.id}/return`, '{}', 'race-return')), 'return');
  } else if (r < 0.85) {
    // Maintenance, then scrap, each from five sessions at once.
    const unit = createUnit(data, root, 'Mouse');
    if (!unit) return;
    exactlyOne(http.batch(batchOf(data, 5, 'POST', `${BASE}/api/assets/${unit}/maintenance`, JSON.stringify({ note: 'race' }), 'race-maintenance')), 'maintenance');
    exactlyOne(http.batch(batchOf(data, 5, 'POST', `${BASE}/api/assets/${unit}/maintenance/complete`, '{}', 'race-maintenance-done')), 'maintenance-done');
    exactlyOne(http.batch(batchOf(data, 5, 'POST', `${BASE}/api/assets/${unit}/scrap`, '{}', 'race-scrap')), 'scrap');
  } else {
    // An edit proposal reviewed by five Roots at once, half approving and half rejecting.
    const unit = createUnit(data, root, 'Keyboard');
    if (!unit) return;
    const n = `${data.stamp}-${exec.vu.idInTest}-${exec.vu.iterationInInstance}-${Math.floor(Math.random() * 1e9)}`;
    const p = http.post(
      `${BASE}/api/assets/${unit}/revisions`,
      JSON.stringify({ brand: 'Logitech', model: 'Race', category: 'Keyboard', serial_number: `SR-${n}`, service_id: `VR-${n}`, specs: '' }),
      as(adminSession(data), 'revision-propose'),
    );
    if (!ok(p, 'revision propose', 201, 200)) return;
    const id = json(p).id ?? json(p).revision?.id;
    exactlyOne(
      http.batch(
        Array.from({ length: 6 }, (_, i) => ({
          method: 'POST',
          url: `${BASE}/api/revisions/${id}/${i % 2 ? 'reject' : 'approve'}`,
          body: i % 2 ? JSON.stringify({ reason: 'race' }) : '{}',
          params: allow(data.roots[i], 'race-review', 200, 409),
        })),
      ),
      'review',
    );
  }
}

// ---------- sign-in and sign-out traffic (Argon2id is the expensive part) ----------

export function signInOut() {
  const i = 21 + Math.floor(Math.random() * 100);
  const res = http.post(`${BASE}/api/auth/sign-in`, JSON.stringify({ email: `stress-admin-${i}@example.test`, password: PASSWORD }), { headers: H, tags: { op: 'sign-in' } });
  if (!ok(res, 'sign-in')) return;
  const s = res.cookies.nexus_session[0].value;
  ok(http.get(`${BASE}/api/auth/me`, as(s, 'me')), 'me');
  ok(http.post(`${BASE}/api/auth/sign-out`, '{}', as(s, 'sign-out')), 'sign-out', 200, 204);
  // A wrong password must fail the same way every time.
  ok(
    http.post(`${BASE}/api/auth/sign-in`, JSON.stringify({ email: `stress-admin-${i}@example.test`, password: 'wrong-password-x' }), {
      headers: H,
      tags: { op: 'sign-in-wrong' },
      responseCallback: http.expectedStatuses(401),
    }),
    'wrong password',
    401,
  );
}

// ---------- breakpoint: one weighted mix with no think time ----------

export function mixed(data) {
  const r = Math.random();
  if (r < 0.7) browse(data);
  else if (r < 0.85) publicUser(data);
  else if (r < 0.97) work(data);
  else races(data);
}

// ---------- after the run: the books must balance ----------

export function teardown(data) {
  const jar = { headers: H, cookies: { nexus_session: data.roots[0] }, tags: { op: 'check' } };
  const after = JSON.parse(http.get(`${BASE}/api/reports/dashboard?tz=Asia/Kolkata`, jar).body).cards;
  console.log(`dashboard before: ${JSON.stringify(data.before)}`);
  console.log(`dashboard after:  ${JSON.stringify(after)}`);
  // Lists count only up to 10,000, so compare where the count is exact; load/invariants.sql
  // checks the whole database after the run.
  const open = JSON.parse(http.get(`${BASE}/api/reports/requests?view=all&status=ASSIGNED&pageSize=1`, jar).body);
  if (!open.capped && after.assignedAssets !== open.total) fail(`mismatch: ${after.assignedAssets} assigned units but ${open.total} open loans`);
}
