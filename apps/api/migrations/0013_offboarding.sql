-- Offboarding: when someone leaves, a checklist of every unit they still hold.
-- The checklist itself is worked out from the loans, so it can never drift
-- from what the inventory says; this table records the case and its outcome.
CREATE TABLE offboardings (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id       text NOT NULL CHECK (length(btrim(employee_id)) BETWEEN 1 AND 40),
  employee_name     text NOT NULL CHECK (length(btrim(employee_name)) BETWEEN 1 AND 120),
  last_day          date,
  note              text CHECK (note IS NULL OR length(note) <= 2000),
  status            text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'COMPLETED', 'CANCELLED')),
  started_by_id     uuid REFERENCES users (id) ON DELETE SET NULL,
  started_by_name   text,
  started_at        timestamptz NOT NULL DEFAULT now(),
  closed_by_id      uuid REFERENCES users (id) ON DELETE SET NULL,
  closed_by_name    text,
  closed_at         timestamptz,
  CHECK (status = 'OPEN' OR closed_at IS NOT NULL)
);
-- Only one open offboarding per person, even if two admins start one at once.
CREATE UNIQUE INDEX offboardings_one_open ON offboardings (lower(employee_id)) WHERE status = 'OPEN';
CREATE INDEX offboardings_started_idx ON offboardings (started_at DESC);
CREATE TRIGGER offboardings_notify AFTER INSERT OR UPDATE OR DELETE ON offboardings FOR EACH STATEMENT EXECUTE FUNCTION nexus_notify_change();
SELECT nexus_audit_table('offboardings');

-- While someone is being offboarded, nothing new goes out to them: a request
-- for them can't be submitted, approved or handed a unit. Checked in the
-- database, so every path (the form, the queue, bulk actions) obeys it.
-- Starting an offboarding also rejects their pending and approved requests,
-- under the same row locks, so an approval racing the start is caught either way.
CREATE FUNCTION nexus_offboarding_gate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM offboardings WHERE lower(employee_id) = lower(NEW.employee_id) AND status = 'OPEN') THEN
    RAISE EXCEPTION 'Employee % is being offboarded', NEW.employee_id
      USING ERRCODE = 'NX001', HINT = 'offboarding_open';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER asset_requests_offboarding_insert BEFORE INSERT ON asset_requests
  FOR EACH ROW WHEN (NEW.status IN ('PENDING', 'APPROVED', 'ASSIGNED')) EXECUTE FUNCTION nexus_offboarding_gate();
CREATE TRIGGER asset_requests_offboarding_update BEFORE UPDATE OF status ON asset_requests
  FOR EACH ROW WHEN (NEW.status IN ('APPROVED', 'ASSIGNED') AND OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION nexus_offboarding_gate();
