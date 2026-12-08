-- Timesheets: biweekly pay runs built from work logs.
-- One work_log_timesheets row per approved pay run. Approving stamps each
-- included work log with timesheet_id, which marks it paid and locks it.
-- Reopening a timesheet deletes its row; ON DELETE SET NULL puts its logs
-- back to unpaid. See docs/data-model.md (Timesheets).
-- Additive only; safe to re-run.

CREATE TABLE IF NOT EXISTS work_log_timesheets (
  id SERIAL PRIMARY KEY,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  -- The date the hours were paid out on (shown on each paid log)
  paid_on DATE NOT NULL,
  note TEXT,
  approved_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_by_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
  approved_by_name TEXT,
  -- Last time it was emailed out, and to whom
  shared_at TIMESTAMPTZ,
  shared_to TEXT,
  shared_by_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT work_log_timesheets_period_check CHECK (period_end >= period_start)
);

CREATE INDEX IF NOT EXISTS idx_work_log_timesheets_period_end
  ON work_log_timesheets (period_end DESC);

-- NULL = not paid yet
ALTER TABLE work_logs
  ADD COLUMN IF NOT EXISTS timesheet_id INTEGER
  REFERENCES work_log_timesheets(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_work_logs_timesheet_id
  ON work_logs (timesheet_id) WHERE timesheet_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_work_logs_unpaid
  ON work_logs (work_date) WHERE timesheet_id IS NULL;
