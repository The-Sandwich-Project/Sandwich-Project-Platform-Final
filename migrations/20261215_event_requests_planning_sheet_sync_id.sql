-- The planning sheet's row ID (the UUID in its sync_id column) for each event,
-- so an event and its sheet row stay matched when the date or group name
-- changes on either side. Set by the app when it pushes a row, or adopted from
-- the sheet the first time the event is matched to a row by name + date.
-- One row per event: UNIQUE. Stored lowercase.
ALTER TABLE event_requests ADD COLUMN IF NOT EXISTS planning_sheet_sync_id varchar;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'event_requests_planning_sheet_sync_id_unique') THEN
    ALTER TABLE event_requests ADD CONSTRAINT event_requests_planning_sheet_sync_id_unique
      UNIQUE (planning_sheet_sync_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'event_requests_planning_sheet_sync_id_check') THEN
    ALTER TABLE event_requests ADD CONSTRAINT event_requests_planning_sheet_sync_id_check
      CHECK (planning_sheet_sync_id IS NULL
        OR planning_sheet_sync_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
  END IF;
END $$;
