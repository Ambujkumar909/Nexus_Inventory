-- Audit log: one append-only row for every change to an audited table, with who
-- made it, when, from where, and the fields before and after.
--
-- Rows are written by database triggers, so no code path can change a table
-- without leaving a record. Who acted comes from the session setting
-- nexus.actor, which the API sets on each connection from the request it is
-- serving (apps/api/src/db/database.ts). Changes made outside the API (psql,
-- command-line tools, jobs) are recorded as 'system'.
--
-- The triggers fire once per statement and read the changed rows from
-- transition tables, so a bulk import of 50,000 units costs one extra INSERT,
-- not 50,000 trigger calls.

CREATE TABLE audit_events (
  id          bigserial PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  actor_type  text NOT NULL CHECK (actor_type IN ('user', 'employee', 'public', 'system')),
  actor_id    text,
  actor_name  text,
  ip          text,
  action      text NOT NULL CHECK (action IN ('create', 'update', 'delete')),
  entity_type text NOT NULL,
  entity_id   text NOT NULL,
  -- For an update, only the fields that changed. Secrets are never stored.
  before      jsonb,
  after       jsonb
);
CREATE INDEX audit_events_entity_idx ON audit_events (entity_type, entity_id, id DESC);
CREATE INDEX audit_events_actor_idx ON audit_events (actor_id, id DESC) WHERE actor_id IS NOT NULL;

-- Append-only: no row can be changed or removed, and the table can't be emptied.
CREATE OR REPLACE FUNCTION nexus_audit_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only: rows cannot be changed or deleted'
    USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER audit_events_no_change BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION nexus_audit_append_only();
CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION nexus_audit_append_only();

-- Columns never written to the log: derived search columns, the touch stamp,
-- and secrets. A changed password is recorded as changed, without the hash.
CREATE OR REPLACE FUNCTION nexus_audit_skip() RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$ SELECT ARRAY['search_text', 'spec_tokens', 'updated_at'] $$;
CREATE OR REPLACE FUNCTION nexus_audit_secrets() RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$ SELECT ARRAY['password_hash', 'token_hash'] $$;

CREATE OR REPLACE FUNCTION nexus_audit_row() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  ctx jsonb;
BEGIN
  BEGIN
    ctx := nullif(current_setting('nexus.actor', true), '')::jsonb;
  EXCEPTION WHEN others THEN
    ctx := NULL;
  END;

  IF TG_OP = 'INSERT' THEN
    INSERT INTO audit_events (actor_type, actor_id, actor_name, ip, action, entity_type, entity_id, before, after)
    SELECT coalesce(ctx->>'t', 'system'), ctx->>'id', ctx->>'n', ctx->>'ip', 'create', TG_TABLE_NAME, n.row->>'id', NULL,
           n.row - nexus_audit_skip() - nexus_audit_secrets()
    FROM (SELECT to_jsonb(t) AS row FROM new_rows t) n;

  ELSIF TG_OP = 'UPDATE' THEN
    INSERT INTO audit_events (actor_type, actor_id, actor_name, ip, action, entity_type, entity_id, before, after)
    SELECT coalesce(ctx->>'t', 'system'), ctx->>'id', ctx->>'n', ctx->>'ip', 'update', TG_TABLE_NAME, d.id, d.before, d.after
    FROM (
      SELECT j.n->>'id' AS id,
             (SELECT jsonb_object_agg(k, CASE WHEN k = ANY (nexus_audit_secrets()) THEN to_jsonb('(hidden)'::text) ELSE j.o->k END)
                FROM jsonb_object_keys(j.n) k
               WHERE NOT (k = ANY (nexus_audit_skip())) AND (j.o->k) IS DISTINCT FROM (j.n->k)) AS before,
             (SELECT jsonb_object_agg(k, CASE WHEN k = ANY (nexus_audit_secrets()) THEN to_jsonb('(changed)'::text) ELSE j.n->k END)
                FROM jsonb_object_keys(j.n) k
               WHERE NOT (k = ANY (nexus_audit_skip())) AND (j.o->k) IS DISTINCT FROM (j.n->k)) AS after
      FROM (
        SELECT to_jsonb(o) AS o, to_jsonb(n) AS n
        FROM old_rows o JOIN new_rows n ON (to_jsonb(n)->>'id') = (to_jsonb(o)->>'id')
      ) j
    ) d
    WHERE d.after IS NOT NULL;

  ELSE
    INSERT INTO audit_events (actor_type, actor_id, actor_name, ip, action, entity_type, entity_id, before, after)
    SELECT coalesce(ctx->>'t', 'system'), ctx->>'id', ctx->>'n', ctx->>'ip', 'delete', TG_TABLE_NAME, o.row->>'id',
           o.row - nexus_audit_skip() - nexus_audit_secrets(), NULL
    FROM (SELECT to_jsonb(t) AS row FROM old_rows t) o;
  END IF;
  RETURN NULL;
END $$;

-- Attach the three statement triggers to a table. Used here and by later migrations.
CREATE OR REPLACE FUNCTION nexus_audit_table(tbl regclass) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  name text := (SELECT relname FROM pg_class WHERE oid = tbl);
BEGIN
  EXECUTE format('CREATE TRIGGER %I AFTER INSERT ON %s REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION nexus_audit_row()', name || '_audit_insert', tbl);
  EXECUTE format('CREATE TRIGGER %I AFTER UPDATE ON %s REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION nexus_audit_row()', name || '_audit_update', tbl);
  EXECUTE format('CREATE TRIGGER %I AFTER DELETE ON %s REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION nexus_audit_row()', name || '_audit_delete', tbl);
END $$;

SELECT nexus_audit_table('users');
SELECT nexus_audit_table('assets');
SELECT nexus_audit_table('asset_requests');
SELECT nexus_audit_table('asset_revisions');
