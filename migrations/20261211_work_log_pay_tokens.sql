-- Pay runs: ownership tokens for the two multi-step operations.
--
-- approval_token    set by each approval's first step; its snapshot and its
--                   undo only act while the run still carries the same token,
--                   so an approval that was overtaken (reopened and approved
--                   again by someone else) can't snapshot or undo the newer one.
-- send_claim_token  set with send_claimed_at; only the send holding it renews
--                   or releases the claim, so a send that outlived its lease
--                   can't clear another send's claim.
--
-- Additive only; safe to re-run.

ALTER TABLE work_log_pay_batches ADD COLUMN IF NOT EXISTS approval_token TEXT;
ALTER TABLE work_log_pay_batches ADD COLUMN IF NOT EXISTS send_claim_token TEXT;
