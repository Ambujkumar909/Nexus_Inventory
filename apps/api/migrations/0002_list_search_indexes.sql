-- Lists are filtered, searched and paged in the database, so the browser never
-- loads the whole fleet. These columns and indexes back those queries.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- The specs text split into lower-case items with spaces removed, so
-- "Intel i7, 16 GB, 512GB" gives {inteli7,16gb,512gb}.
-- RAM and storage filters match an item exactly; CPU and screen match part of one.
ALTER TABLE assets
  ADD COLUMN spec_tokens text[] GENERATED ALWAYS AS (
    string_to_array(regexp_replace(lower(specs), '\s+', '', 'g'), ',')
  ) STORED;

-- One lower-case text with the searchable fields, split by a character nobody types.
ALTER TABLE assets
  ADD COLUMN search_text text GENERATED ALWAYS AS (
    lower(brand || E'\x1f' || model || E'\x1f' || serial_number || E'\x1f' || service_id || E'\x1f' || coalesce(last_assigned_to, ''))
  ) STORED;

CREATE INDEX assets_search_trgm_idx ON assets USING gin (search_text gin_trgm_ops);
CREATE INDEX assets_spec_tokens_idx ON assets USING gin (spec_tokens);
CREATE INDEX assets_list_idx ON assets (created_at DESC, id DESC);
CREATE INDEX assets_category_status_idx ON assets (category, status);
CREATE INDEX assets_brand_idx ON assets (lower(brand));
CREATE INDEX assets_purchase_date_idx ON assets (purchase_date);
CREATE INDEX assets_scrapped_at_idx ON assets (scrapped_at DESC) WHERE status = 'SCRAP';

ALTER TABLE asset_requests
  ADD COLUMN search_text text GENERATED ALWAYS AS (
    lower(id || E'\x1f' || employee_id || E'\x1f' || employee_name || E'\x1f' || coalesce(employee_email, '') || E'\x1f' || coalesce(replacement_service_id, ''))
  ) STORED;

CREATE INDEX asset_requests_search_trgm_idx ON asset_requests USING gin (search_text gin_trgm_ops);
CREATE INDEX asset_requests_list_idx ON asset_requests (requested_at DESC, id DESC);
CREATE INDEX asset_requests_status_list_idx ON asset_requests (status, requested_at DESC);
CREATE INDEX asset_requests_due_idx ON asset_requests (return_date) WHERE status = 'ASSIGNED' AND type = 'TEMPORARY';
CREATE INDEX asset_requests_asset_history_idx ON asset_requests (assigned_asset_id, assigned_at DESC) WHERE assigned_asset_id IS NOT NULL;
CREATE INDEX asset_requests_assigned_at_idx ON asset_requests (assigned_at) WHERE assigned_at IS NOT NULL;
CREATE INDEX asset_requests_returned_at_idx ON asset_requests (actual_return_date) WHERE actual_return_date IS NOT NULL;

CREATE INDEX asset_revisions_list_idx ON asset_revisions (status, requested_at DESC);
