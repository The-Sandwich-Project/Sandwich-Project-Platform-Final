ALTER TABLE work_logs
  ADD COLUMN IF NOT EXISTS excluded_from_payroll boolean NOT NULL DEFAULT false
  CHECK (NOT excluded_from_payroll OR pay_batch_id IS NULL);

-- One-time correction for existing work logged before Katie's first payable day.
-- Require one matching account with work on or after the cutoff and leave entries assigned to a pay run alone.
WITH katie AS (
  SELECT min(u.id) AS id
  FROM users u
  WHERE lower(u.first_name) = 'katie' AND lower(u.last_name) = 'long'
    AND 'katie@thesandwichproject.org' IN (lower(u.email), lower(u.preferred_email))
    AND EXISTS (
      SELECT 1 FROM work_logs w
      WHERE w.user_id = u.id
        AND w.work_date >= (TIMESTAMP '2026-10-25 00:00:00' AT TIME ZONE 'America/New_York')
    )
  HAVING count(*) = 1
)
UPDATE work_logs AS log
SET excluded_from_payroll = true
FROM katie
WHERE log.user_id = katie.id
  AND log.pay_batch_id IS NULL
  AND NOT log.excluded_from_payroll
  AND log.work_date < (TIMESTAMP '2026-10-25 00:00:00' AT TIME ZONE 'America/New_York');
