-- While someone is being offboarded, their employee ID can't change. The
-- offboarding and its gate (migration 0013) go by the ID, so a new ID would
-- let new requests through for a person who is leaving.
--
-- The change takes the same per-person lock as a new request and an
-- offboarding start (lockEmployeeRequests), so a start running at the same
-- moment either finishes first (and this change is refused) or waits and
-- finds the ID gone (and the start is refused).
CREATE FUNCTION nexus_employee_id_change_gate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF lower(btrim(OLD.employee_id)) IS DISTINCT FROM lower(btrim(NEW.employee_id)) THEN
    PERFORM pg_advisory_xact_lock(1001, hashtext(lower(btrim(OLD.employee_id))));
    IF EXISTS (SELECT 1 FROM offboardings WHERE lower(employee_id) = lower(OLD.employee_id) AND status = 'OPEN') THEN
      RAISE EXCEPTION 'Employee % is being offboarded; their employee ID cannot change', OLD.employee_id
        USING ERRCODE = 'NX002', HINT = 'offboarding_open';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER employees_offboarding_keeps_id BEFORE UPDATE OF employee_id ON employees
  FOR EACH ROW EXECUTE FUNCTION nexus_employee_id_change_gate();
