-- Request IDs were 'REQ-' || lpad(n, 6, '0'). lpad cuts longer text, so from the
-- millionth request on, every new ID was cut back to six digits and clashed with
-- an existing one: the API could no longer save any request. Found by seeding 1M rows.
-- IDs now keep at least six digits and grow past that (REQ-000042, REQ-1000000).

CREATE OR REPLACE FUNCTION nexus_next_request_id() RETURNS text
LANGUAGE sql VOLATILE AS $$
  SELECT 'REQ-' || lpad(n::text, greatest(6, length(n::text)), '0')
  FROM (SELECT nextval('asset_request_seq') AS n) s
$$;

ALTER TABLE asset_requests ALTER COLUMN id SET DEFAULT nexus_next_request_id();

-- Requests imported with their old IDs must not be handed out again. The
-- Supabase import calls this after it writes requests.
CREATE OR REPLACE FUNCTION nexus_sync_request_seq() RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  top bigint;
BEGIN
  SELECT max(substring(id FROM 5)::bigint) INTO top FROM asset_requests WHERE id ~ '^REQ-[0-9]{1,18}$';
  IF top IS NOT NULL AND top >= (SELECT last_value FROM asset_request_seq) THEN
    PERFORM setval('asset_request_seq', top, true);
  END IF;
END $$;

SELECT nexus_sync_request_seq();
