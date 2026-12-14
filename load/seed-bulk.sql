-- Bulk data for stress tests: 20 Root and 100 Admin accounts, 100,000 units and
-- 1,000,000 requests. It EMPTIES the units, requests and edits first, so use it
-- only on a throwaway stack, never on real data.
--
--   HASH=$(docker compose exec -T api node -e "require('@node-rs/argon2').hash('Stress-Pass-2026',{memoryCost:19456,timeCost:2,parallelism:1}).then(console.log)")
--   docker compose exec -T db psql -U nexus -d nexus -v hash="$HASH" -f - < load/seed-bulk.sql
--
-- Takes about a minute and a half on 4 cores.
\set ON_ERROR_STOP on
SET synchronous_commit = off;
BEGIN;
TRUNCATE asset_revisions, asset_requests, assets RESTART IDENTITY CASCADE;
ALTER SEQUENCE asset_request_seq RESTART WITH 1;
DELETE FROM users WHERE email LIKE 'stress-%@example.test';

INSERT INTO users (email, name, employee_id, role, is_approved, password_hash)
SELECT format('stress-%s-%s@example.test', CASE WHEN g <= 20 THEN 'root' ELSE 'admin' END, g),
       format('Stress %s %s', CASE WHEN g <= 20 THEN 'Root' ELSE 'Admin' END, g),
       format('STF-%s', g),
       CASE WHEN g <= 20 THEN 'ROOT' ELSE 'ADMIN' END, true,
       :'hash'
FROM generate_series(1, 120) g;

CREATE TEMP TABLE cat(i int, name text);
INSERT INTO cat VALUES (0,'Laptop'),(1,'Mouse'),(2,'Keyboard'),(3,'Monitor'),(4,'iMac'),(5,'PC'),(6,'Mobiles');
CREATE TEMP TABLE br(i int, name text);
INSERT INTO br VALUES (0,'Dell'),(1,'HP'),(2,'Lenovo'),(3,'Apple'),(4,'Asus'),(5,'Acer'),(6,'Logitech'),(7,'Samsung');

-- 100k units: 30% assigned, 5% maintenance, 5% scrapped, the rest available.
INSERT INTO assets (serial_number, service_id, brand, model, specs, category, status, purchase_date,
                    scrapped_at, scrapped_by_name, maintenance_note, maintenance_at, registered_by_name, created_at)
SELECT format('SN-B%s', lpad(g::text, 7, '0')), format('SVC-B%s', lpad(g::text, 7, '0')),
       br.name, format('Model %s', g % 40), CASE WHEN g % 7 = 0 THEN '16GB,512GB,i7' ELSE '8GB,256GB,i5' END,
       cat.name,
       CASE WHEN g % 20 = 0 THEN 'SCRAP' WHEN g % 20 = 1 THEN 'MAINTENANCE' WHEN g % 10 IN (2,3,4) THEN 'ASSIGNED' ELSE 'AVAILABLE' END,
       date '2021-01-01' + (g % 1400),
       CASE WHEN g % 20 = 0 THEN now() - ((g % 300) || ' days')::interval END,
       CASE WHEN g % 20 = 0 THEN 'Seed' END,
       CASE WHEN g % 20 = 1 THEN 'Seeded maintenance' END,
       CASE WHEN g % 20 = 1 THEN now() END,
       'Seed', now() - ((g % 1000) || ' days')::interval - (g || ' seconds')::interval
FROM generate_series(1, 100000) g
JOIN cat ON cat.i = g % 7
JOIN br ON br.i = g % 8;

-- One open loan per assigned unit.
WITH a AS (SELECT id, category, row_number() OVER (ORDER BY id) AS n FROM assets WHERE status = 'ASSIGNED')
INSERT INTO asset_requests (employee_id, employee_name, employee_email, type, category, reason, status, requested_at,
  return_date, approved_by_name, approved_at, assigned_asset_id, assigned_at, assigned_by_name)
SELECT format('EMP-%s', n), format('Employee %s', n), format('emp%s@example.test', n),
       CASE WHEN n % 4 = 0 THEN 'TEMPORARY' ELSE 'PERMANENT' END, category, 'Seeded open loan', 'ASSIGNED',
       now() - ((n % 700) || ' days')::interval,
       CASE WHEN n % 4 = 0 THEN current_date + ((n % 60) - 10)::int END,
       'Seed', now() - ((n % 700) || ' days')::interval, id, now() - ((n % 700) || ' days')::interval, 'Seed'
FROM a;
UPDATE assets a SET last_assigned_to = r.employee_id
FROM asset_requests r WHERE r.assigned_asset_id = a.id AND r.status = 'ASSIGNED';

-- The rest of the 1M: returned loans, rejected, approved and a pending queue.
WITH av AS (SELECT array_agg(id) AS ids FROM assets WHERE status <> 'ASSIGNED')
INSERT INTO asset_requests (employee_id, employee_name, employee_email, type, category, reason, status, requested_at,
  return_date, replacement_service_id, approved_by_name, approved_at, rejected_by_name, rejected_at, rejection_reason,
  assigned_asset_id, assigned_at, assigned_by_name, actual_return_date, return_approved_by_name, return_note)
SELECT format('EMP-%s', g % 50000), format('Employee %s', g % 50000), format('emp%s@example.test', g % 50000),
       t.type, (ARRAY['Laptop','Mouse','Keyboard','Monitor','iMac','PC','Mobiles'])[1 + g % 7],
       'Seeded history', s.status, ts,
       CASE WHEN t.type = 'TEMPORARY' THEN (ts + interval '20 days')::date END,
       CASE WHEN t.type = 'REPLACEMENT' THEN format('SVC-B%s', lpad((1 + g % 100000)::text, 7, '0')) END,
       CASE WHEN s.status IN ('APPROVED','RETURNED') THEN 'Seed' END,
       CASE WHEN s.status IN ('APPROVED','RETURNED') THEN ts + interval '1 hour' END,
       CASE WHEN s.status = 'REJECTED' THEN 'Seed' END,
       CASE WHEN s.status = 'REJECTED' THEN ts + interval '1 hour' END,
       CASE WHEN s.status = 'REJECTED' THEN 'Seeded rejection' END,
       CASE WHEN s.status = 'RETURNED' THEN av.ids[1 + g % array_length(av.ids, 1)] END,
       CASE WHEN s.status = 'RETURNED' THEN ts + interval '2 hours' END,
       CASE WHEN s.status = 'RETURNED' THEN 'Seed' END,
       CASE WHEN s.status = 'RETURNED' THEN ts + interval '10 days' END,
       CASE WHEN s.status = 'RETURNED' THEN 'Seed' END,
       CASE WHEN s.status = 'RETURNED' THEN 'Seeded return' END
FROM av, generate_series(1, 1000000 - (SELECT count(*) FROM asset_requests)) g
CROSS JOIN LATERAL (SELECT now() - ((g % 1095) || ' days')::interval - ((g % 86400) || ' seconds')::interval AS ts) x
CROSS JOIN LATERAL (SELECT (ARRAY['PERMANENT','TEMPORARY','REPLACEMENT'])[1 + g % 3] AS type) t
CROSS JOIN LATERAL (SELECT CASE WHEN g % 200 = 0 THEN 'PENDING' WHEN g % 200 = 1 THEN 'APPROVED'
                               WHEN g % 10 = 2 THEN 'REJECTED' ELSE 'RETURNED' END AS status) s;
COMMIT;
VACUUM ANALYZE assets;
VACUUM ANALYZE asset_requests;
SELECT status, count(*) FROM asset_requests GROUP BY 1 ORDER BY 1;
SELECT status, count(*) FROM assets GROUP BY 1 ORDER BY 1;
SELECT count(*) AS staff FROM users WHERE email LIKE 'stress-%';
