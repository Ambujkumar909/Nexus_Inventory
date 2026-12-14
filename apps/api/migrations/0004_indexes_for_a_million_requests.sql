-- Found by stress tests on 100,000 units and 1,000,000 requests: the history,
-- queue and search lists read every request on each page view.

-- History is ordered by when a unit last moved (returned, else handed over).
CREATE INDEX asset_requests_history_order_idx
  ON asset_requests ((coalesce(actual_return_date, assigned_at)) DESC, id DESC)
  WHERE status IN ('ASSIGNED', 'RETURNED') AND assigned_asset_id IS NOT NULL;

-- The queue: requests not yet closed, newest first.
CREATE INDEX asset_requests_queue_idx
  ON asset_requests (requested_at DESC, id DESC)
  WHERE status IN ('PENDING', 'APPROVED', 'ASSIGNED');

-- Category filters on requests.
CREATE INDEX asset_requests_category_idx ON asset_requests (category, requested_at DESC);
