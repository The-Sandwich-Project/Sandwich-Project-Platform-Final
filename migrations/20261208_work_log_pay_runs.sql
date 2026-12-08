-- Pay runs: biweekly contractor pay runs built from work logs (hours only;
-- no pay rates are stored). See docs/data-model.md (Work logs and pay runs).
--
-- work_log_pay_batches  one pay run (draft -> approved -> sent -> paid)
-- work_log_pay_lines    one person's hours in an approved run, with their
--                       own paid/issue status (snapshot taken at approval)
-- work_logs.pay_batch_id  the run an entry is in (NULL = outstanding)
--
-- Additive only; safe to re-run.

CREATE TABLE IF NOT EXISTS work_log_pay_batches (
  id SERIAL PRIMARY KEY,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  payday DATE NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'draft',
  -- One-time catch-up run recording pay that happened before the app tracked it
  is_historical BOOLEAN NOT NULL DEFAULT false,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
  created_by_name TEXT,
  approved_at TIMESTAMPTZ,
  approved_by_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
  approved_by_name TEXT,
  sent_at TIMESTAMPTZ,
  sent_to TEXT,
  sent_by_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT work_log_pay_batches_period_check CHECK (period_end >= period_start),
  CONSTRAINT work_log_pay_batches_status_check
    CHECK (status IN ('draft', 'approved', 'sent', 'paid'))
);

-- At most one draft run at a time
CREATE UNIQUE INDEX IF NOT EXISTS work_log_pay_batches_one_draft
  ON work_log_pay_batches ((true)) WHERE status = 'draft';
CREATE INDEX IF NOT EXISTS idx_work_log_pay_batches_period_end
  ON work_log_pay_batches (period_end DESC);

CREATE TABLE IF NOT EXISTS work_log_pay_lines (
  id SERIAL PRIMARY KEY,
  batch_id INTEGER NOT NULL REFERENCES work_log_pay_batches(id) ON DELETE CASCADE,
  user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  person_name TEXT NOT NULL,
  -- Snapshot at approval: hours worked inside the period, and older backlog
  period_minutes INTEGER NOT NULL DEFAULT 0,
  backlog_minutes INTEGER NOT NULL DEFAULT 0,
  entry_count INTEGER NOT NULL DEFAULT 0,
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  paid_on DATE,
  confirmed_at TIMESTAMPTZ,
  confirmed_by_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
  confirmed_by_name TEXT,
  issue_note TEXT,
  CONSTRAINT work_log_pay_lines_status_check
    CHECK (status IN ('pending', 'paid', 'issue')),
  CONSTRAINT work_log_pay_lines_paid_check
    CHECK (status <> 'paid' OR paid_on IS NOT NULL),
  CONSTRAINT work_log_pay_lines_batch_user_unique UNIQUE (batch_id, user_id)
);

-- NULL = outstanding (not in any run). One column means an entry can never be
-- in two runs at once.
ALTER TABLE work_logs
  ADD COLUMN IF NOT EXISTS pay_batch_id INTEGER
  REFERENCES work_log_pay_batches(id) ON DELETE SET NULL;
-- Set = on hold ("needs clarification"): kept out of runs until cleared
ALTER TABLE work_logs ADD COLUMN IF NOT EXISTS pay_hold_note TEXT;
-- Who typed the entry in, when someone logs hours for another person
ALTER TABLE work_logs
  ADD COLUMN IF NOT EXISTS entered_by_id VARCHAR
  REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_work_logs_pay_batch_id
  ON work_logs (pay_batch_id) WHERE pay_batch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_work_logs_outstanding
  ON work_logs (work_date) WHERE pay_batch_id IS NULL;
