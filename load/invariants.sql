-- Run after a stress test: every line must report 0.
--   docker compose exec -T db psql -U nexus -d nexus -f - < load/invariants.sql
SELECT 'units marked assigned with no open loan' AS problem, count(*) AS n FROM assets a
  WHERE a.status = 'ASSIGNED' AND NOT EXISTS (SELECT 1 FROM asset_requests r WHERE r.assigned_asset_id = a.id AND r.status = 'ASSIGNED')
    -- A linked accessory has no loan of its own: it goes out on its unit's loan.
    AND NOT EXISTS (SELECT 1 FROM asset_requests r WHERE r.assigned_asset_id = a.parent_asset_id AND r.status = 'ASSIGNED')
UNION ALL SELECT 'open loans on a unit not marked assigned', count(*) FROM asset_requests r JOIN assets a ON a.id = r.assigned_asset_id
  WHERE r.status = 'ASSIGNED' AND a.status <> 'ASSIGNED'
UNION ALL SELECT 'units on two open loans', count(*) FROM (SELECT assigned_asset_id FROM asset_requests WHERE status = 'ASSIGNED' GROUP BY 1 HAVING count(*) > 1) d
UNION ALL SELECT 'assigned unit names someone else', count(*) FROM asset_requests r JOIN assets a ON a.id = r.assigned_asset_id
  WHERE r.status = 'ASSIGNED' AND a.last_assigned_to IS DISTINCT FROM r.employee_id
UNION ALL SELECT 'unit not assigned but names a holder', count(*) FROM assets WHERE status <> 'ASSIGNED' AND last_assigned_to IS NOT NULL
UNION ALL SELECT 'approved with no approver or time', count(*) FROM asset_requests
  WHERE status IN ('APPROVED', 'ASSIGNED') AND (approved_at IS NULL OR approved_by_name IS NULL)
UNION ALL SELECT 'rejected with no rejecter, time or reason', count(*) FROM asset_requests
  WHERE status = 'REJECTED' AND (rejected_at IS NULL OR rejected_by_name IS NULL OR rejection_reason IS NULL)
UNION ALL SELECT 'assigned with no unit, time or assigner', count(*) FROM asset_requests
  WHERE status = 'ASSIGNED' AND (assigned_asset_id IS NULL OR assigned_at IS NULL OR assigned_by_name IS NULL)
UNION ALL SELECT 'returned loan with no return time or taker', count(*) FROM asset_requests
  WHERE status = 'RETURNED' AND assigned_asset_id IS NOT NULL AND (actual_return_date IS NULL OR return_approved_by_name IS NULL)
UNION ALL SELECT 'returned before it was handed over', count(*) FROM asset_requests
  WHERE actual_return_date < assigned_at
UNION ALL SELECT 'loan of a unit in a different category', count(*) FROM asset_requests r JOIN assets a ON a.id = r.assigned_asset_id
  WHERE r.status = 'ASSIGNED' AND r.category IS NOT NULL AND r.category <> a.category
UNION ALL SELECT 'scrapped with no time or who', count(*) FROM assets WHERE status = 'SCRAP' AND (scrapped_at IS NULL OR scrapped_by_name IS NULL)
UNION ALL SELECT 'in repair with no note or time', count(*) FROM assets WHERE status = 'MAINTENANCE' AND (maintenance_note IS NULL OR maintenance_at IS NULL)
UNION ALL SELECT 'reviewed edit with no reviewer', count(*) FROM asset_revisions
  WHERE status IN ('APPROVED', 'REJECTED') AND (reviewed_at IS NULL OR reviewed_by_name IS NULL)
UNION ALL SELECT 'edits pending on a scrapped unit', count(*) FROM asset_revisions v JOIN assets a ON a.id = v.asset_id
  WHERE v.status = 'PENDING' AND a.status = 'SCRAP'
UNION ALL SELECT 'duplicate serial or service ID', count(*) FROM (SELECT lower(serial_number) FROM assets GROUP BY 1 HAVING count(*) > 1
  UNION ALL SELECT lower(service_id) FROM assets GROUP BY 1 HAVING count(*) > 1) d
UNION ALL SELECT 'request IDs out of the REQ-nnnnnn form', count(*) FROM asset_requests WHERE id !~ '^REQ-[0-9]{6,}$'
UNION ALL SELECT 'sessions of removed or unapproved users', count(*) FROM sessions s JOIN users u ON u.id = s.user_id WHERE NOT u.is_approved
UNION ALL SELECT 'accessory linked to a scrapped unit or another accessory', count(*) FROM assets c JOIN assets p ON p.id = c.parent_asset_id
  WHERE p.status = 'SCRAP' OR p.parent_asset_id IS NOT NULL
UNION ALL SELECT 'linked accessory out on its own, apart from its unit', count(*) FROM asset_requests r JOIN assets c ON c.id = r.assigned_asset_id
  WHERE r.status = 'ASSIGNED' AND c.parent_asset_id IS NOT NULL
UNION ALL SELECT 'unit out while its linked accessory stays on the shelf', count(*) FROM assets c JOIN assets p ON p.id = c.parent_asset_id
  JOIN asset_requests r ON r.assigned_asset_id = p.id AND r.status = 'ASSIGNED'
  WHERE p.status = 'ASSIGNED' AND c.status = 'AVAILABLE'
    -- Fine if it came back on the shelf after the unit went out (it was in repair then).
    AND NOT EXISTS (SELECT 1 FROM audit_events e WHERE e.entity_type = 'assets' AND e.entity_id = c.id::text
                     AND e.action = 'update' AND e.after->>'status' = 'AVAILABLE' AND e.at >= r.assigned_at)
UNION ALL SELECT 'linked accessory out with someone other than its unit''s holder', count(*) FROM assets c JOIN assets p ON p.id = c.parent_asset_id
  WHERE c.status = 'ASSIGNED' AND (p.status <> 'ASSIGNED' OR c.last_assigned_to IS DISTINCT FROM p.last_assigned_to)
UNION ALL SELECT 'cancelled with no time, or holding a unit', count(*) FROM asset_requests
  WHERE status = 'CANCELLED' AND (cancelled_at IS NULL OR assigned_asset_id IS NOT NULL)
UNION ALL SELECT 'open request for someone being offboarded', count(*) FROM asset_requests r JOIN offboardings o ON lower(o.employee_id) = lower(r.employee_id)
  WHERE o.status = 'OPEN' AND r.status IN ('PENDING', 'APPROVED')
UNION ALL SELECT 'offboarding completed while a unit is still out', count(*) FROM offboardings o JOIN asset_requests r ON lower(r.employee_id) = lower(o.employee_id)
  WHERE o.status = 'COMPLETED' AND r.status = 'ASSIGNED' AND r.assigned_at < o.closed_at
UNION ALL SELECT 'more than one open offboarding per person', count(*) FROM (SELECT lower(employee_id) FROM offboardings WHERE status = 'OPEN' GROUP BY 1 HAVING count(*) > 1) d
UNION ALL SELECT 'sign-in sessions of people who have left', count(*) FROM employee_sessions s JOIN employees e ON e.id = s.employee_id WHERE e.status = 'LEFT'
UNION ALL SELECT 'secret link kept in a sent or failed email', count(*) FROM email_outbox WHERE sensitive AND status IN ('SENT', 'FAILED') AND body <> ''
UNION ALL SELECT 'email stuck sending past its lease', count(*) FROM email_outbox WHERE status = 'SENDING' AND lease_until < now() - interval '5 minutes'
UNION ALL SELECT 'unit count groups that differ from a full recount', count(*) FROM (
  SELECT category, status, brand, month, sum(n) AS n FROM (
    SELECT category, status, brand, month, n FROM asset_counts
    UNION ALL SELECT category, status, brand, month, n FROM asset_count_deltas
    UNION ALL SELECT category, status, brand, date_trunc('month', purchase_date)::date, -1 FROM assets
  ) x GROUP BY 1, 2, 3, 4 HAVING sum(n) <> 0) d;
