-- A scrapped device can't be edited, so edits still waiting for review when it is
-- scrapped are closed as out of date, whichever path scraps it (one at a time, in
-- bulk, or an offboarding that writes it off). Before this they stayed pending
-- forever and broke the data rule "edits pending on a scrapped unit".

CREATE FUNCTION nexus_scrap_closes_edits() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE asset_revisions
     SET status = 'STALE',
         reviewed_by_id = NEW.scrapped_by_id,
         reviewed_by_name = NEW.scrapped_by_name,
         reviewed_at = coalesce(NEW.scrapped_at, now()),
         rejection_reason = 'The device was scrapped.'
   WHERE asset_id = NEW.id AND status = 'PENDING';
  RETURN NEW;
END $$;

CREATE TRIGGER assets_scrap_closes_edits AFTER UPDATE OF status ON assets
  FOR EACH ROW WHEN (NEW.status = 'SCRAP' AND OLD.status IS DISTINCT FROM 'SCRAP')
  EXECUTE FUNCTION nexus_scrap_closes_edits();
