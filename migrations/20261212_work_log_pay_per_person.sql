-- Payroll per person: each pay run now belongs to one contractor
-- (work_log_pay_batches.user_id). The person approving payroll reviews and
-- approves one person at a time, so one person's questions don't hold up
-- anyone else's pay, and the payer gets one email per person.
--
-- One draft at a time per person (it was one draft in total). Runs made
-- before this have user_id NULL and keep working as "everyone" runs.
--
-- Additive (the old index is replaced by a narrower one); safe to re-run.

ALTER TABLE work_log_pay_batches
  ADD COLUMN IF NOT EXISTS user_id VARCHAR REFERENCES users(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_work_log_pay_batches_user
  ON work_log_pay_batches (user_id, period_end DESC);

-- One draft per person (and at most one "everyone" draft, user_id NULL)
CREATE UNIQUE INDEX IF NOT EXISTS work_log_pay_batches_one_draft_per_person
  ON work_log_pay_batches ((COALESCE(user_id, ''))) WHERE status = 'draft';
DROP INDEX IF EXISTS work_log_pay_batches_one_draft;
