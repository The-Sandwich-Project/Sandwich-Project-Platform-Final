-- event_requests.desired_event_date and scheduled_event_date hold calendar
-- days but were TIMESTAMP columns, so every reader had to remember to drop
-- the time (formatting midnight UTC in Eastern shows the day before).
-- Convert them to DATE.
--
-- Conversion: timestamp::date takes the stored date part as-is (no timezone
-- math). A production check on 2026-12-02 found every value stored between
-- 00:00 and 17:00 UTC (hours 0, 5, 12, 16, 17), all on the intended day, and
-- none in the 19:00-23:59 range that would mean a day-early value. So no row
-- changes day.
--
-- Idempotent: each column is converted only while it is still a timestamp.
-- Both columns change in ONE ALTER TABLE, so event_requests is rewritten and
-- locked once, not twice.
-- No views depend on these columns; idx_event_requests_scheduled_date and the
-- desired-date index are rebuilt automatically by ALTER TYPE.

DO $$
DECLARE
  clauses text[] := ARRAY[]::text[];
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'event_requests'
      AND column_name = 'desired_event_date' AND data_type LIKE 'timestamp%'
  ) THEN
    clauses := array_append(clauses, 'ALTER COLUMN desired_event_date TYPE date USING desired_event_date::date');
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'event_requests'
      AND column_name = 'scheduled_event_date' AND data_type LIKE 'timestamp%'
  ) THEN
    clauses := array_append(clauses, 'ALTER COLUMN scheduled_event_date TYPE date USING scheduled_event_date::date');
  END IF;

  IF array_length(clauses, 1) > 0 THEN
    EXECUTE 'ALTER TABLE event_requests ' || array_to_string(clauses, ', ');
  END IF;
END $$;
