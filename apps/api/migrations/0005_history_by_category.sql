-- Found by stress tests at 250 users on 1,000,000 requests: a deep page of the
-- history list filtered by category took about 1.5 s and used most of the
-- database's time.

-- Requests imported without a category take the category of the unit they got,
-- as new hand-overs now do, so the category filter is one indexed column.
UPDATE asset_requests r
   SET category = a.category
  FROM assets a
 WHERE r.category IS NULL
   AND a.id = r.assigned_asset_id;

-- History by category, in history order. The two dates are carried in the index
-- so a page of IDs is read from the index alone.
CREATE INDEX asset_requests_history_category_idx
  ON asset_requests (category, (coalesce(actual_return_date, assigned_at)) DESC, id DESC)
  INCLUDE (assigned_at, actual_return_date)
  WHERE status IN ('ASSIGNED', 'RETURNED') AND assigned_asset_id IS NOT NULL;
