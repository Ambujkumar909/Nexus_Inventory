-- Nexus Inventory: initial schema for self-hosted PostgreSQL 16.
-- Each table is owned by one module of the API (see apps/api/src/modules).

-- ---------------------------------------------------------------- helpers
CREATE OR REPLACE FUNCTION nexus_touch_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

-- One notification per changed table per statement. The API turns these into
-- live updates for signed-in browsers. Payloads carry no data, only the table.
CREATE OR REPLACE FUNCTION nexus_notify_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('nexus_changes', json_build_object('table', TG_TABLE_NAME, 'op', TG_OP)::text);
  RETURN NULL;
END $$;

-- ---------------------------------------------------------------- identity
CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL CHECK (email = lower(btrim(email)) AND length(email) BETWEEN 3 AND 254),
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  employee_id   text NOT NULL CHECK (length(btrim(employee_id)) BETWEEN 1 AND 40),
  mobile_number text,
  role          text NOT NULL DEFAULT 'ADMIN' CHECK (role IN ('ADMIN', 'ROOT')),
  is_approved   boolean NOT NULL DEFAULT false,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  -- A Root account is always approved.
  CHECK (role <> 'ROOT' OR is_approved)
);
CREATE UNIQUE INDEX users_email_key ON users (email);
CREATE UNIQUE INDEX users_employee_id_key ON users (lower(employee_id));

CREATE TABLE sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash   bytea NOT NULL UNIQUE,
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  ip           text,
  user_agent   text
);
CREATE INDEX sessions_user_id_idx ON sessions (user_id);
CREATE INDEX sessions_expires_at_idx ON sessions (expires_at);

-- ---------------------------------------------------------------- assets
CREATE TABLE assets (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  serial_number       text NOT NULL CHECK (length(btrim(serial_number)) BETWEEN 1 AND 80),
  service_id          text NOT NULL CHECK (length(btrim(service_id)) BETWEEN 1 AND 80),
  brand               text NOT NULL CHECK (length(btrim(brand)) BETWEEN 1 AND 80),
  model               text NOT NULL DEFAULT '',
  specs               text NOT NULL DEFAULT '',
  category            text NOT NULL CHECK (category IN ('Laptop', 'Mouse', 'Keyboard', 'Monitor', 'iMac', 'PC', 'Mobiles')),
  status              text NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE', 'ASSIGNED', 'MAINTENANCE', 'SCRAP')),
  last_assigned_to    text,
  purchase_date       date,
  registered_by_id    uuid REFERENCES users (id) ON DELETE SET NULL,
  registered_by_name  text,
  scrapped_by_id      uuid REFERENCES users (id) ON DELETE SET NULL,
  scrapped_by_name    text,
  scrapped_at         timestamptz,
  maintenance_note    text,
  maintenance_at      timestamptz,
  maintenance_by_id   uuid REFERENCES users (id) ON DELETE SET NULL,
  maintenance_by_name text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'SCRAP' OR scrapped_at IS NOT NULL),
  CHECK (status = 'ASSIGNED' OR last_assigned_to IS NULL)
);
-- Serials and service tags are unique regardless of case (fixes duplicate imports and edits).
CREATE UNIQUE INDEX assets_serial_number_key ON assets (lower(serial_number));
CREATE UNIQUE INDEX assets_service_id_key ON assets (lower(service_id));
CREATE INDEX assets_status_idx ON assets (status);

-- ---------------------------------------------------------------- requests
-- Request IDs are numbered by the database, so they can never clash.
-- Six digits keeps them apart from the old app's random four-digit IDs.
CREATE SEQUENCE asset_request_seq;

CREATE TABLE asset_requests (
  id                      text PRIMARY KEY DEFAULT ('REQ-' || lpad(nextval('asset_request_seq')::text, 6, '0')),
  employee_id             text NOT NULL CHECK (length(btrim(employee_id)) BETWEEN 1 AND 40),
  employee_name           text NOT NULL CHECK (length(btrim(employee_name)) BETWEEN 1 AND 120),
  employee_email          text,
  type                    text NOT NULL CHECK (type IN ('PERMANENT', 'TEMPORARY', 'REPLACEMENT')),
  category                text CHECK (category IS NULL OR category IN ('Laptop', 'Mouse', 'Keyboard', 'Monitor', 'iMac', 'PC', 'Mobiles')),
  reason                  text NOT NULL,
  status                  text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'ASSIGNED', 'RETURNED')),
  requested_at            timestamptz NOT NULL DEFAULT now(),
  return_date             date,
  replacement_service_id  text,
  approved_by_id          uuid REFERENCES users (id) ON DELETE SET NULL,
  approved_by_name        text,
  approved_at             timestamptz,
  rejected_by_id          uuid REFERENCES users (id) ON DELETE SET NULL,
  rejected_by_name        text,
  rejected_at             timestamptz,
  rejection_reason        text,
  assigned_asset_id       uuid REFERENCES assets (id) ON DELETE RESTRICT,
  assigned_at             timestamptz,
  assigned_by_id          uuid REFERENCES users (id) ON DELETE SET NULL,
  assigned_by_name        text,
  actual_return_date      timestamptz,
  return_approved_by_id   uuid REFERENCES users (id) ON DELETE SET NULL,
  return_approved_by_name text,
  return_note             text,
  submitted_ip            text,
  CHECK (status <> 'ASSIGNED' OR (assigned_asset_id IS NOT NULL AND assigned_at IS NOT NULL))
);
-- A unit can be on only one open loan at a time, even if two admins click at once.
CREATE UNIQUE INDEX asset_requests_one_open_loan ON asset_requests (assigned_asset_id) WHERE status = 'ASSIGNED';
CREATE INDEX asset_requests_employee_idx ON asset_requests (lower(employee_id));
CREATE INDEX asset_requests_email_idx ON asset_requests (lower(employee_email), requested_at);
CREATE INDEX asset_requests_status_idx ON asset_requests (status);

-- ---------------------------------------------------------------- revisions
CREATE TABLE asset_revisions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id         uuid NOT NULL REFERENCES assets (id) ON DELETE CASCADE,
  proposed_by_id   uuid REFERENCES users (id) ON DELETE SET NULL,
  proposed_by_name text,
  requested_at     timestamptz NOT NULL DEFAULT now(),
  old_values       jsonb NOT NULL DEFAULT '{}'::jsonb,
  new_values       jsonb NOT NULL,
  status           text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'STALE')),
  reviewed_by_id   uuid REFERENCES users (id) ON DELETE SET NULL,
  reviewed_by_name text,
  reviewed_at      timestamptz,
  rejection_reason text
);
CREATE INDEX asset_revisions_asset_idx ON asset_revisions (asset_id);
CREATE INDEX asset_revisions_status_idx ON asset_revisions (status);

-- ---------------------------------------------------------------- triggers
CREATE TRIGGER users_touch BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION nexus_touch_updated_at();
CREATE TRIGGER assets_touch BEFORE UPDATE ON assets FOR EACH ROW EXECUTE FUNCTION nexus_touch_updated_at();

CREATE TRIGGER users_notify AFTER INSERT OR UPDATE OR DELETE ON users FOR EACH STATEMENT EXECUTE FUNCTION nexus_notify_change();
CREATE TRIGGER assets_notify AFTER INSERT OR UPDATE OR DELETE ON assets FOR EACH STATEMENT EXECUTE FUNCTION nexus_notify_change();
CREATE TRIGGER asset_requests_notify AFTER INSERT OR UPDATE OR DELETE ON asset_requests FOR EACH STATEMENT EXECUTE FUNCTION nexus_notify_change();
CREATE TRIGGER asset_revisions_notify AFTER INSERT OR UPDATE OR DELETE ON asset_revisions FOR EACH STATEMENT EXECUTE FUNCTION nexus_notify_change();
