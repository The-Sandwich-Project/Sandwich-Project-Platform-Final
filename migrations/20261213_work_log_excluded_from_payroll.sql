ALTER TABLE work_logs
  ADD COLUMN IF NOT EXISTS excluded_from_payroll boolean NOT NULL DEFAULT false
  CHECK (NOT excluded_from_payroll OR pay_batch_id IS NULL);
