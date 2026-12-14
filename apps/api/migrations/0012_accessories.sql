-- Accessories linked to a main unit (a laptop's charger, dock, mouse...).
-- A linked accessory goes out and comes back with its main unit.
ALTER TABLE assets DROP CONSTRAINT assets_category_check;
ALTER TABLE assets ADD CONSTRAINT assets_category_check
  CHECK (category IN ('Laptop', 'Mouse', 'Keyboard', 'Monitor', 'iMac', 'PC', 'Mobiles', 'Charger', 'Dock', 'Headset'));
ALTER TABLE asset_requests DROP CONSTRAINT asset_requests_category_check;
ALTER TABLE asset_requests ADD CONSTRAINT asset_requests_category_check
  CHECK (category IS NULL OR category IN ('Laptop', 'Mouse', 'Keyboard', 'Monitor', 'iMac', 'PC', 'Mobiles', 'Charger', 'Dock', 'Headset'));

ALTER TABLE assets ADD COLUMN parent_asset_id uuid REFERENCES assets (id) ON DELETE SET NULL;
ALTER TABLE assets ADD CONSTRAINT assets_parent_not_self CHECK (parent_asset_id IS NULL OR parent_asset_id <> id);
-- A scrapped unit is never linked to anything.
ALTER TABLE assets ADD CONSTRAINT assets_scrap_unlinked CHECK (status <> 'SCRAP' OR parent_asset_id IS NULL);
CREATE INDEX assets_parent_idx ON assets (parent_asset_id) WHERE parent_asset_id IS NOT NULL;
