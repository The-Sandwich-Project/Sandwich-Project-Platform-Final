-- Pay runs: when the first payment (initiated or paid) was recorded on a run.
-- Kept on the run row itself so "reopen" can refuse safely even when a
-- payment is being recorded at the same moment. Never cleared: once money
-- has moved, a run is corrected with payment resets, not by reopening it.
--
-- Additive only; safe to re-run.

ALTER TABLE work_log_pay_batches
  ADD COLUMN IF NOT EXISTS payment_recorded_at TIMESTAMPTZ;

