-- Pay runs: biweekly contractor pay runs built from work logs (hours only;
-- no pay rates are stored). See docs/data-model.md (Work logs and pay runs).
--
-- work_log_pay_batches  one pay run: draft -> approved -> sent (report
--                       delivered) -> initiated -> paid
-- work_log_pay_lines    one person's hours in an approved run (snapshot) and
--                       their payment: pending -> initiated -> paid, or issue
-- work_log_pay_events   audit trail: every approval, report delivery attempt
--                       and payment record, with who, when and a note
-- work_logs.pay_batch_id  the run an entry is in (NULL = outstanding)
--
-- Additive only; safe to re-run.

CREATE TABLE IF NOT EXISTS work_log_pay_batches (
  id SERIAL PRIMARY KEY,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  -- Scheduled payment initiation, and when funds are expected in accounts.
  -- Both fixed when the run is created, so later schedule changes can't
  -- rewrite them. Actual dates are per person on work_log_pay_lines.
  payday DATE NOT NULL,
  funds_expected_on DATE NOT NULL,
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
  -- Last successful report delivery
  sent_at TIMESTAMPTZ,
  sent_to TEXT,
  sent_by_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
  -- Set while a report send is in flight, so two clicks can't send twice.
  -- A claim older than 10 minutes is from a send that never finished.
  send_claimed_at TIMESTAMPTZ,
  CONSTRAINT work_log_pay_batches_period_check CHECK (period_end >= period_start),
  CONSTRAINT work_log_pay_batches_status_check
    CHECK (status IN ('draft', 'approved', 'sent', 'initiated', 'paid'))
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
  -- Actual dates, as reported by whoever cuts the checks
  initiated_on DATE,
  paid_on DATE,
  issue_note TEXT,
  CONSTRAINT work_log_pay_lines_status_check
    CHECK (status IN ('pending', 'initiated', 'paid', 'issue')),
  CONSTRAINT work_log_pay_lines_initiated_check
    CHECK (status <> 'initiated' OR initiated_on IS NOT NULL),
  CONSTRAINT work_log_pay_lines_paid_check
    CHECK (status <> 'paid' OR paid_on IS NOT NULL),
  CONSTRAINT work_log_pay_lines_issue_check
    CHECK (status <> 'issue' OR issue_note IS NOT NULL),
  CONSTRAINT work_log_pay_lines_batch_user_unique UNIQUE (batch_id, user_id)
);

CREATE TABLE IF NOT EXISTS work_log_pay_events (
  id SERIAL PRIMARY KEY,
  batch_id INTEGER NOT NULL REFERENCES work_log_pay_batches(id) ON DELETE CASCADE,
  -- Whose payment this is about (NULL for run-wide events)
  user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
  action VARCHAR(30) NOT NULL,
  -- The date the event says something happened on (initiation/payment date)
  effective_on DATE,
  -- Source ("per Noel's email"), issue description, recipients, or error
  note TEXT,
  actor_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
  actor_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT work_log_pay_events_action_check CHECK (action IN (
    'created', 'approved', 'reopened', 'report_sent', 'report_failed',
    'initiated', 'paid', 'issue', 'reset'))
);

CREATE INDEX IF NOT EXISTS idx_work_log_pay_events_batch
  ON work_log_pay_events (batch_id, created_at);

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
