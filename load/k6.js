// Load test for the main read and write paths, through nginx like real traffic.
//
//   docker run --rm --network host -v "$PWD/load:/load" \
//     -e BASE_URL=http://localhost:8080 -e ROOT_EMAIL=... -e ROOT_PASSWORD=... \
//     grafana/k6 run /load/k6.js
//
// The API must run with RATE_LIMIT_ENABLED=false (all traffic comes from one address).
// Setup imports SEED_UNITS units (default 5000) so lists and searches run on real volume.
import http from 'k6/http';
import { check, fail } from 'k6';
import { Counter } from 'k6/metrics';

const conflicts = new Counter('assign_conflicts');

const BASE = __ENV.BASE_URL || 'http://localhost:8080';
const SEED = Number(__ENV.SEED_UNITS || 5000);
const H = { 'content-type': 'application/json', 'x-requested-with': 'nexus' };
const CATS = ['Laptop', 'Monitor', 'Keyboard', 'Mouse', 'PC', 'Mobiles', 'iMac'];

export const options = {
  scenarios: {
    reads: { executor: 'constant-vus', exec: 'reads', vus: 20, duration: '60s' },
    tracking: { executor: 'constant-arrival-rate', exec: 'track', rate: 20, timeUnit: '1s', duration: '60s', preAllocatedVUs: 10 },
    lifecycle: { executor: 'constant-vus', exec: 'lifecycle', vus: 10, duration: '60s' },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{kind:list}': ['p(95)<300'],
    'http_req_duration{kind:dashboard}': ['p(95)<500'],
    'http_req_duration{kind:write}': ['p(95)<400'],
    'http_req_duration{kind:public}': ['p(95)<300'],
    checks: ['rate>0.99'],
  },
  summaryTrendStats: ['avg', 'p(50)', 'p(95)', 'p(99)', 'max'],
};

function signIn() {
  const res = http.post(`${BASE}/api/auth/sign-in`, JSON.stringify({ email: __ENV.ROOT_EMAIL, password: __ENV.ROOT_PASSWORD }), { headers: H });
  if (res.status !== 200) fail(`sign-in failed: ${res.status} ${res.body}`);
  return res.cookies.nexus_session[0].value;
}

export function setup() {
  const session = signIn();
  const jar = { cookies: { nexus_session: session } };
  const stamp = Date.now().toString(36).toUpperCase();
  const rows = ['brand,model,category,specification,serial number,service id,date of purchase'];
  for (let i = 0; i < SEED; i++) {
    const cat = CATS[i % CATS.length];
    rows.push(`Brand${i % 9},Model ${i},${cat},"${8 + (i % 4) * 8}GB RAM, ${256 * (1 + (i % 3))}GB SSD, i${3 + 2 * (i % 4)}",LS-${stamp}-${i},LT-${stamp}-${i},2024-0${1 + (i % 9)}-1${i % 9}`);
  }
  const imp = http.post(`${BASE}/api/assets/import`, JSON.stringify({ csv: rows.join('\n') }), { headers: H, ...jar, timeout: '120s' });
  if (imp.status !== 200) fail(`import failed: ${imp.status} ${imp.body}`);
  console.log(`seeded: ${JSON.parse(imp.body).report.successCount} units in ${imp.timings.duration.toFixed(0)} ms`);

  // Requests to track publicly.
  const tracked = [];
  for (let i = 0; i < 20; i++) {
    const emp = `LT-${stamp}-${i}`;
    const r = http.post(`${BASE}/api/public/requests`, JSON.stringify({ employeeId: emp, name: 'Load Test', email: `${emp.toLowerCase()}@example.test`, type: 'PERMANENT', category: 'Laptop', reason: 'load test' }), { headers: H });
    tracked.push({ id: JSON.parse(r.body).id, employeeId: emp });
  }
  return { session, stamp, tracked };
}

const auth = (data, kind) => ({ headers: H, cookies: { nexus_session: data.session }, tags: { kind } });

export function reads(data) {
  const pick = Math.random();
  let res;
  if (pick < 0.35) {
    const cat = CATS[Math.floor(Math.random() * CATS.length)];
    res = http.get(`${BASE}/api/assets?category=${cat}&status=IN_SERVICE&page=${1 + Math.floor(Math.random() * 5)}&pageSize=50`, auth(data, 'list'));
  } else if (pick < 0.55) {
    res = http.get(`${BASE}/api/assets?q=Model%20${Math.floor(Math.random() * SEED)}&pageSize=50`, auth(data, 'list'));
  } else if (pick < 0.7) {
    res = http.get(`${BASE}/api/assets?ram=16GB%20RAM&storage=512GB%20SSD&pageSize=50`, auth(data, 'list'));
  } else if (pick < 0.85) {
    res = http.get(`${BASE}/api/reports/requests?view=queue&pageSize=50`, auth(data, 'list'));
  } else {
    res = http.get(`${BASE}/api/reports/dashboard?tz=Asia/Kolkata`, auth(data, 'dashboard'));
  }
  check(res, { 'read 200': (r) => r.status === 200 });
}

export function track(data) {
  const t = data.tracked[Math.floor(Math.random() * data.tracked.length)];
  const res = http.post(`${BASE}/api/public/track`, JSON.stringify({ requestId: t.id, employeeId: t.employeeId }), { headers: H, tags: { kind: 'public' } });
  check(res, { 'track 200': (r) => r.status === 200 });
}

// A full request lifecycle: public request, approve, assign a free unit, return it.
// Ten of these run at once and all reach for the same few free laptops, so the locks get exercised.
export function lifecycle(data) {
  const emp = `LC-${data.stamp}-${__VU}-${__ITER}`;
  const cat = 'Laptop';
  const created = http.post(`${BASE}/api/public/requests`, JSON.stringify({ employeeId: emp, name: 'Load Cycle', email: `${emp.toLowerCase()}@example.test`, type: 'PERMANENT', category: cat, reason: 'load test' }), { headers: H, tags: { kind: 'public' } });
  if (!check(created, { 'request 201': (r) => r.status === 201 })) return;
  const id = JSON.parse(created.body).id;
  check(http.post(`${BASE}/api/requests/${id}/approve`, '{}', auth(data, 'write')), { 'approve 200': (r) => r.status === 200 });

  let assigned = false;
  for (let attempt = 0; attempt < 3 && !assigned; attempt++) {
    const free = http.get(`${BASE}/api/assets?category=${cat}&status=AVAILABLE&pageSize=10&sort=oldest`, auth(data, 'list'));
    for (const u of JSON.parse(free.body).items) {
      const r = http.post(`${BASE}/api/requests/${id}/assign`, JSON.stringify({ assetId: u.id }), {
        ...auth(data, 'write'),
        responseCallback: http.expectedStatuses(200, 409),
      });
      if (r.status === 200) {
        assigned = true;
        break;
      }
      // Another worker took this unit first: the API must say so with 409, never double-assign.
      conflicts.add(1);
      check(r, { 'lost race is 409': (x) => x.status === 409 });
    }
  }
  if (!check(assigned, { 'assigned a unit': (a) => a })) return;
  check(http.post(`${BASE}/api/requests/${id}/return`, JSON.stringify({ note: 'ok' }), auth(data, 'write')), { 'return 200': (r) => r.status === 200 });
}

// After the run: every unit marked assigned has exactly one open assignment, and the other way round.
export function teardown(data) {
  const dash = JSON.parse(http.get(`${BASE}/api/reports/dashboard`, auth(data, 'check')).body).cards;
  const page = JSON.parse(http.get(`${BASE}/api/reports/requests?view=all&status=ASSIGNED&pageSize=1`, auth(data, 'check')).body);
  // Totals past 10,000 are shown as "10,000+", which can't be compared exactly.
  if (page.capped) fail('more than 10,000 open assignments: compare with load/invariants.sql instead');
  const open = page.total;
  console.log(`assigned units: ${dash.assignedAssets}, open assignments: ${open}`);
  if (dash.assignedAssets !== open) fail(`mismatch: ${dash.assignedAssets} assigned units but ${open} open assignments`);
}
