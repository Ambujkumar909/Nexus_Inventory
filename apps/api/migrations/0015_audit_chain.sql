-- Tamper evidence for the audit log, and a database role for the app that
-- cannot change it.
--
-- 1. A hash chain. Every audit event is sealed into audit_chain, in the order
--    it was sealed: each link holds sha256(previous link's hash + the event's
--    content). An event changed or removed after it was sealed no longer
--    matches its link, and nexus_audit_verify() reports which one. The chain lives in
--    the same database, so someone who can write to it as the owner could
--    rebuild it from the point they changed; keep a copy of the latest link
--    (npm run audit-verify prints it) somewhere they can't reach, and checking
--    against that copy catches a rebuilt chain too.
--
-- 2. Events are queued for sealing by a trigger, in the transaction that wrote
--    them, so one that commits late is still sealed. Sealing runs in the API
--    every few seconds through nexus_audit_seal().
--
-- 3. The nexus_app role: what the API should connect as, while the owner
--    keeps running the migrations.
--    It can read audit events but not add, change, delete or empty them (the
--    triggers write them with the owner's rights), can't touch the chain
--    except through nexus_audit_seal(), and as it owns no table it can't
--    switch triggers off. docker-compose.yml sets this up; see the README.

CREATE TABLE audit_chain (
  seq       bigint PRIMARY KEY,
  event_id  bigint NOT NULL UNIQUE,
  hash      bytea NOT NULL CHECK (length(hash) = 32),
  sealed_at timestamptz NOT NULL DEFAULT now()
);

-- Events written but not sealed yet.
CREATE TABLE audit_unsealed (event_id bigint PRIMARY KEY);
INSERT INTO audit_unsealed (event_id) SELECT id FROM audit_events;

CREATE TRIGGER audit_chain_no_change BEFORE UPDATE OR DELETE ON audit_chain
  FOR EACH ROW EXECUTE FUNCTION nexus_audit_append_only();
CREATE TRIGGER audit_chain_no_truncate BEFORE TRUNCATE ON audit_chain
  FOR EACH STATEMENT EXECUTE FUNCTION nexus_audit_append_only();

-- What is hashed for one event: every column, in a fixed text form that does
-- not depend on the session's time zone or date style.
CREATE FUNCTION nexus_audit_digest(e audit_events) RETURNS bytea
LANGUAGE sql IMMUTABLE AS $$
  SELECT convert_to(jsonb_build_array(
    e.id, to_char(e.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'), e.actor_type, e.actor_id, e.actor_name,
    e.ip, e.action, e.entity_type, e.entity_id, e.before, e.after)::text, 'UTF8')
$$;

CREATE FUNCTION nexus_audit_queue_seal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO audit_unsealed (event_id) SELECT id FROM new_rows;
  RETURN NULL;
END $$;
CREATE TRIGGER audit_events_queue_seal AFTER INSERT ON audit_events
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION nexus_audit_queue_seal();

-- Seals up to max_rows queued events, oldest first, and returns how many.
-- One sealer at a time; a second caller waits for the first.
CREATE FUNCTION nexus_audit_seal(max_rows integer DEFAULT 5000) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  last_seq  bigint;
  last_hash bytea;
  ev        audit_events;
  n         integer := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(1006);
  SELECT seq, hash INTO last_seq, last_hash FROM audit_chain ORDER BY seq DESC LIMIT 1;
  last_seq := coalesce(last_seq, 0);
  last_hash := coalesce(last_hash, sha256(convert_to('nexus audit chain', 'UTF8')));
  FOR ev IN
    SELECT e.* FROM audit_events e
    WHERE e.id IN (SELECT u.event_id FROM audit_unsealed u JOIN audit_events x ON x.id = u.event_id ORDER BY u.event_id LIMIT max_rows)
    ORDER BY e.id
  LOOP
    last_seq := last_seq + 1;
    last_hash := sha256(last_hash || nexus_audit_digest(ev));
    INSERT INTO audit_chain (seq, event_id, hash) VALUES (last_seq, ev.id, last_hash);
    n := n + 1;
  END LOOP;
  -- Queue entries whose event is gone are left for verify to report.
  DELETE FROM audit_unsealed u WHERE u.event_id IN (SELECT event_id FROM audit_chain WHERE seq > last_seq - n);
  RETURN n;
END $$;

-- Walks the whole chain and lists every problem; no rows means intact.
-- With head_seq and head_hash (a copy of an earlier latest link) it also
-- checks that link is still there unchanged, which catches a rebuilt chain.
CREATE FUNCTION nexus_audit_verify(head_seq bigint DEFAULT NULL, head_hash bytea DEFAULT NULL)
RETURNS TABLE (problem text, seq bigint, event_id bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  prev     bytea := sha256(convert_to('nexus audit chain', 'UTF8'));
  expected bigint := 1;
  c        record;
BEGIN
  FOR c IN
    SELECT ch.seq, ch.event_id, ch.hash, e AS ev, e.id IS NOT NULL AS found
    FROM audit_chain ch LEFT JOIN audit_events e ON e.id = ch.event_id
    ORDER BY ch.seq
  LOOP
    IF c.seq <> expected THEN
      problem := format('links %s to %s are missing', expected, c.seq - 1); seq := expected; event_id := NULL; RETURN NEXT;
    END IF;
    IF NOT c.found THEN
      problem := 'sealed event was removed'; seq := c.seq; event_id := c.event_id; RETURN NEXT;
    ELSIF c.hash <> sha256(prev || nexus_audit_digest(c.ev)) THEN
      problem := 'event or link was changed'; seq := c.seq; event_id := c.event_id; RETURN NEXT;
    END IF;
    prev := c.hash;
    expected := c.seq + 1;
  END LOOP;

  RETURN QUERY SELECT 'event was never sealed or queued'::text, NULL::bigint, e.id FROM audit_events e
    WHERE NOT EXISTS (SELECT 1 FROM audit_chain ch WHERE ch.event_id = e.id)
      AND NOT EXISTS (SELECT 1 FROM audit_unsealed u WHERE u.event_id = e.id);

  IF head_seq IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM audit_chain ch WHERE ch.seq = head_seq AND ch.hash = head_hash) THEN
      problem := 'the saved latest link no longer matches'; seq := head_seq; event_id := NULL; RETURN NEXT;
    END IF;
  END IF;
END $$;

-- Audit rows are written by the triggers with the owner's rights, so the app
-- needs no right to add rows of its own (and so can't forge one).
ALTER FUNCTION nexus_audit_row() SECURITY DEFINER SET search_path = public, pg_temp;

-- The app's role and its rights. A function, so the migrate command can apply
-- the rights again after a restore (which brings back no rights).
CREATE FUNCTION nexus_app_grants() RETURNS boolean
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexus_app') THEN
    RETURN false;
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO nexus_app', current_database());
  GRANT USAGE ON SCHEMA public TO nexus_app;
  GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO nexus_app;
  GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO nexus_app;
  REVOKE ALL ON audit_events, audit_chain, audit_unsealed, schema_migrations FROM nexus_app;
  GRANT SELECT ON audit_events, audit_chain, schema_migrations TO nexus_app;
  -- Tables later migrations add are open to the app the same way; a later
  -- append-only table revokes what it must.
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO nexus_app;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO nexus_app;
  RETURN true;
END $$;
REVOKE EXECUTE ON FUNCTION nexus_app_grants() FROM PUBLIC;

-- Creating a role needs the CREATEROLE right; where the migration runs
-- without it, this is skipped and the API keeps working as the owner,
-- without the protection.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexus_app') THEN
    BEGIN
      CREATE ROLE nexus_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
    EXCEPTION
      WHEN insufficient_privilege THEN
        RAISE NOTICE 'Could not create the nexus_app role (needs CREATEROLE); the API will keep using the owner role.';
        RETURN;
      -- Another database on the same server made it at the same moment.
      WHEN duplicate_object OR unique_violation THEN NULL;
    END;
  END IF;
  PERFORM nexus_app_grants();
END $$;
