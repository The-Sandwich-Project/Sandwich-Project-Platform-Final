-- Pay runs: which address a report delivery attempt (report_sent /
-- report_failed event) was for, so the app can tell, per recipient, who
-- still hasn't received the current report and retry only them (including
-- addresses typed in at approval that aren't in the saved schedule).
-- NULL for every other event.
--
-- Additive only; safe to re-run.

ALTER TABLE work_log_pay_events ADD COLUMN IF NOT EXISTS recipient TEXT;

