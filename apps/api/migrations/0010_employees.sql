-- The employee directory, and email sign-in for employees, so a request is tied
-- to a verified person instead of an employee ID anyone could type.

CREATE TABLE employees (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id text NOT NULL CHECK (length(btrim(employee_id)) BETWEEN 1 AND 40),
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  email       text NOT NULL CHECK (email = lower(btrim(email)) AND length(email) BETWEEN 3 AND 254),
  department  text CHECK (department IS NULL OR length(department) <= 120),
  status      text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'LEFT')),
  left_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'LEFT' OR left_at IS NOT NULL)
);
CREATE UNIQUE INDEX employees_employee_id_key ON employees (lower(employee_id));
CREATE UNIQUE INDEX employees_email_key ON employees (email);
CREATE INDEX employees_name_idx ON employees (lower(name));
CREATE TRIGGER employees_touch BEFORE UPDATE ON employees FOR EACH ROW EXECUTE FUNCTION nexus_touch_updated_at();
CREATE TRIGGER employees_notify AFTER INSERT OR UPDATE OR DELETE ON employees FOR EACH STATEMENT EXECUTE FUNCTION nexus_notify_change();
SELECT nexus_audit_table('employees');

-- One-time sign-in links. Only a SHA-256 hash of the link's secret is stored.
CREATE TABLE employee_sign_in_tokens (
  token_hash  bytea PRIMARY KEY,
  employee_id uuid NOT NULL REFERENCES employees (id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  ip          text
);
CREATE INDEX employee_sign_in_tokens_employee_idx ON employee_sign_in_tokens (employee_id, created_at DESC);

CREATE TABLE employee_sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash   bytea NOT NULL UNIQUE,
  employee_id  uuid NOT NULL REFERENCES employees (id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  ip           text,
  user_agent   text
);
CREATE INDEX employee_sessions_employee_idx ON employee_sessions (employee_id);
CREATE INDEX employee_sessions_expires_idx ON employee_sessions (expires_at);

-- Requests: who sent it (verified = sent by a signed-in employee), and a new
-- CANCELLED status for requests the employee withdraws before a unit is handed over.
ALTER TABLE asset_requests ADD COLUMN verified boolean NOT NULL DEFAULT false;
ALTER TABLE asset_requests ADD COLUMN cancelled_at timestamptz;
ALTER TABLE asset_requests DROP CONSTRAINT asset_requests_status_check;
ALTER TABLE asset_requests ADD CONSTRAINT asset_requests_status_check
  CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'ASSIGNED', 'RETURNED', 'CANCELLED'));
ALTER TABLE asset_requests ADD CONSTRAINT asset_requests_cancelled_check
  CHECK (status <> 'CANCELLED' OR cancelled_at IS NOT NULL);
