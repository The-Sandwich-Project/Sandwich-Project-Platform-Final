-- Who each weekly-monitoring location's collection reminder (email + text)
-- goes to, picked by an admin in the app. A location with no rows keeps the
-- built-in defaults in server/weekly-monitoring.ts.
CREATE TABLE IF NOT EXISTS collection_reminder_recipients (
  id serial PRIMARY KEY,
  location text NOT NULL,
  host_contact_id integer NOT NULL REFERENCES host_contacts(id) ON DELETE CASCADE,
  created_by_id varchar REFERENCES users(id) ON DELETE SET NULL,
  created_by_name text,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS collection_reminder_recipients_location_contact_unique
  ON collection_reminder_recipients (location, host_contact_id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'collection_reminder_recipients_location_check'
  ) THEN
    ALTER TABLE collection_reminder_recipients
      ADD CONSTRAINT collection_reminder_recipients_location_check CHECK (btrim(location) <> '');
  END IF;
END $$;
