-- When a work log entry was last edited (hours, minutes, date or description
-- changed). NULL means never edited. The work log page shows it next to the
-- original "Logged ..." time so changes to submitted hours stay visible.
-- Additive only; safe to re-run.

ALTER TABLE work_logs ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;
