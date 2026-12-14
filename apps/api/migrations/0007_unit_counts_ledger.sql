-- Unit counts by category, status, brand and purchase month, kept up to date
-- as units change, so the dashboard and the brand filters no longer count all
-- units on every view (about 210 ms per view with 158k units).
--
-- Writers never update a shared counter row, which would make every unit
-- change in the same group wait on the others and could deadlock. Each write
-- statement appends its net change to asset_count_deltas instead. A folding
-- step moves those changes into asset_counts every few seconds, under an
-- advisory lock so only one runs at a time. Readers add the two tables up,
-- which is exact at every moment, folded or not.

CREATE TABLE asset_counts (
  category text NOT NULL,
  status   text NOT NULL,
  brand    text NOT NULL,
  month    date,
  n        bigint NOT NULL,
  UNIQUE NULLS NOT DISTINCT (category, status, brand, month)
);

CREATE TABLE asset_count_deltas (
  category text NOT NULL,
  status   text NOT NULL,
  brand    text NOT NULL,
  month    date,
  n        bigint NOT NULL
);

CREATE FUNCTION nexus_asset_count_deltas() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO asset_count_deltas (category, status, brand, month, n)
    SELECT category, status, brand, date_trunc('month', purchase_date)::date, count(*)
    FROM new_rows GROUP BY 1, 2, 3, 4;
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO asset_count_deltas (category, status, brand, month, n)
    SELECT category, status, brand, date_trunc('month', purchase_date)::date, -count(*)
    FROM old_rows GROUP BY 1, 2, 3, 4;
  ELSE
    INSERT INTO asset_count_deltas (category, status, brand, month, n)
    SELECT category, status, brand, month, sum(n) FROM (
      SELECT category, status, brand, date_trunc('month', purchase_date)::date AS month, 1 AS n FROM new_rows
      UNION ALL
      SELECT category, status, brand, date_trunc('month', purchase_date)::date, -1 FROM old_rows
    ) d
    GROUP BY 1, 2, 3, 4
    HAVING sum(n) <> 0;
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER assets_count_insert AFTER INSERT ON assets
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION nexus_asset_count_deltas();
CREATE TRIGGER assets_count_update AFTER UPDATE ON assets
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION nexus_asset_count_deltas();
CREATE TRIGGER assets_count_delete AFTER DELETE ON assets
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION nexus_asset_count_deltas();

-- TRUNCATE has no row trigger, so it clears the counts too.
CREATE FUNCTION nexus_asset_counts_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM asset_counts;
  DELETE FROM asset_count_deltas;
  RETURN NULL;
END $$;
CREATE TRIGGER assets_count_truncate AFTER TRUNCATE ON assets
  FOR EACH STATEMENT EXECUTE FUNCTION nexus_asset_counts_truncate();

-- Moves pending changes into asset_counts. Returns false when another session
-- is already folding.
CREATE FUNCTION nexus_fold_asset_counts() RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('nexus_fold_asset_counts')) THEN
    RETURN false;
  END IF;
  WITH moved AS (
    DELETE FROM asset_count_deltas RETURNING category, status, brand, month, n
  ), net AS (
    SELECT category, status, brand, month, sum(n) AS n FROM moved GROUP BY 1, 2, 3, 4
  )
  INSERT INTO asset_counts AS c (category, status, brand, month, n)
  SELECT category, status, brand, month, n FROM net
  ON CONFLICT (category, status, brand, month) DO UPDATE SET n = c.n + excluded.n;
  DELETE FROM asset_counts WHERE n = 0;
  RETURN true;
END $$;

-- Start from the units already there. Runs in the migration's transaction,
-- after the triggers exist, so no change can slip between the two.
LOCK TABLE assets IN SHARE MODE;
INSERT INTO asset_counts (category, status, brand, month, n)
SELECT category, status, brand, date_trunc('month', purchase_date)::date, count(*)
FROM assets GROUP BY 1, 2, 3, 4;
