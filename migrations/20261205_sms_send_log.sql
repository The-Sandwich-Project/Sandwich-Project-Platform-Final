-- SMS send log: one row per text the app sends (or tries to send).
-- Replaces the per-text monitoring email to the admin with a once-a-day
-- digest (server/services/sms-log.ts). See docs/data-model.md.
-- Additive only; safe to re-run.

CREATE TABLE IF NOT EXISTS sms_send_log (
  id SERIAL PRIMARY KEY,
  sent_at TIMESTAMP NOT NULL DEFAULT now(),
  -- Last 4 digits only: enough to tell recipients apart in the digest
  -- without storing full phone numbers in a second place.
  recipient_last4 VARCHAR(4),
  body TEXT NOT NULL,
  -- What the text was for, e.g. 'Weekly reminder - Dunwoody/PTC'
  purpose TEXT,
  provider VARCHAR NOT NULL,
  success BOOLEAN NOT NULL,
  -- The provider's message reference (Twilio SID), not a link to a table
  provider_message_ref TEXT,
  error TEXT,
  -- Set when the row went out in a daily digest; NULL = not sent yet
  digest_sent_at TIMESTAMP,
  -- Set while a digest run is sending this row. A claim older than an hour
  -- is from a run that never finished (e.g. the server restarted mid-send),
  -- so the next run takes the row again instead of losing it.
  digest_claimed_at TIMESTAMP
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sms_send_log_provider_check') THEN
    ALTER TABLE sms_send_log ADD CONSTRAINT sms_send_log_provider_check
      CHECK (provider IN ('twilio', 'phone_gateway', 'twilio_direct'));
  END IF;
END $$;

-- The digest reads rows not yet sent; pruning reads by age.
CREATE INDEX IF NOT EXISTS idx_sms_send_log_pending
  ON sms_send_log (sent_at) WHERE digest_sent_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_sms_send_log_sent_at ON sms_send_log (sent_at);
