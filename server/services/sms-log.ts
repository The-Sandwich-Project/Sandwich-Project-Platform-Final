/**
 * SMS send log + daily digest.
 *
 * Every text the app sends is recorded in sms_send_log (by the provider
 * wrapper in server/sms-providers/send-log.ts, plus the one direct-Twilio
 * fallback in sms-service). Once a day the admin gets ONE email listing the
 * texts sent since the last digest, instead of an email per text.
 */

import { and, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { db } from '../db';
import { smsSendLog, type SmsSendLogProvider } from '@shared/schema';
import { ADMIN_EMAIL, FROM_EMAIL } from '../config/organization';
import { logger } from '../utils/production-safe-logger';
import { buildSmsDigestEmail } from './sms-digest';

/** Rows already included in a digest are deleted after this many days. */
export const SMS_LOG_RETENTION_DAYS = 90;

/**
 * A claim older than this is from a run that never finished (the server
 * restarted mid-send), so the next run takes those rows again.
 */
const STALE_CLAIM_MS = 60 * 60 * 1000;

export interface SmsSendRecord {
  to: string;
  body: string;
  purpose?: string;
  provider: SmsSendLogProvider;
  success: boolean;
  providerMessageRef?: string;
  error?: string;
}

/** Last 4 digits of a phone number, or null if it has fewer than 4. */
export function phoneLast4(phone: string): string | null {
  const digits = (phone || '').replace(/\D/g, '');
  return digits.length >= 4 ? digits.slice(-4) : null;
}

/**
 * Record one send. Never throws: logging must not break sending a text.
 */
export async function recordSmsSend(record: SmsSendRecord): Promise<void> {
  try {
    await db.insert(smsSendLog).values({
      recipientLast4: phoneLast4(record.to),
      body: record.body,
      purpose: record.purpose ?? null,
      provider: record.provider,
      success: record.success,
      providerMessageRef: record.providerMessageRef ?? null,
      error: record.error ? record.error.slice(0, 1000) : null,
    });
  } catch (error) {
    logger.error('[sms-log] Failed to record SMS send:', error);
  }
}

/**
 * Email the admin one digest of every text not yet included in a digest.
 *
 * Rows are claimed (digest_claimed_at) before sending, so a second
 * concurrent run can't send the same texts. Only once the email is accepted
 * are they marked sent (digest_sent_at). If the email fails the claim is
 * released; if the run never finishes (server restart mid-send), the claim
 * goes stale after an hour and the next run takes the rows again. Either way
 * no text is hidden from the admin. Sends nothing on a day with no texts.
 */
export async function sendDailySmsDigest(): Promise<{ sent: boolean; total: number; failed: number }> {
  const staleBefore = new Date(Date.now() - STALE_CLAIM_MS);
  const claimed = await db
    .update(smsSendLog)
    .set({ digestClaimedAt: sql`now()` })
    .where(
      and(
        isNull(smsSendLog.digestSentAt),
        or(isNull(smsSendLog.digestClaimedAt), lt(smsSendLog.digestClaimedAt, staleBefore))
      )
    )
    .returning();

  if (claimed.length === 0) {
    logger.log('[sms-log] Daily SMS digest: no texts since the last digest, skipping email');
    await pruneOldSmsLog();
    return { sent: false, total: 0, failed: 0 };
  }

  const ids = claimed.map((r) => r.id);
  const release = async () => {
    try {
      await db.update(smsSendLog).set({ digestClaimedAt: null }).where(inArray(smsSendLog.id, ids));
    } catch (error) {
      logger.error('[sms-log] Failed to release SMS digest rows after a failed send:', error);
    }
  };

  const email = buildSmsDigestEmail(claimed);
  try {
    const { sendEmailWithResult } = await import('./email');
    const result = await sendEmailWithResult({
      emailStream: 'operational',
      to: ADMIN_EMAIL,
      from: FROM_EMAIL,
      subject: email.subject,
      text: email.text,
      html: email.html,
      // It's already going to the admin; no second monitoring copy.
      adminCopy: false,
    });
    if (!result.success) {
      logger.error(`[sms-log] Daily SMS digest email failed: ${result.error || 'unknown'}`);
      await release();
      return { sent: false, total: email.total, failed: email.failed };
    }
  } catch (error) {
    logger.error('[sms-log] Daily SMS digest email failed:', error);
    await release();
    return { sent: false, total: email.total, failed: email.failed };
  }

  try {
    await db.update(smsSendLog).set({ digestSentAt: sql`now()` }).where(inArray(smsSendLog.id, ids));
  } catch (error) {
    // The email went out but couldn't be recorded: these rows will appear in
    // the next digest too. Reporting twice beats losing them.
    logger.error('[sms-log] SMS digest sent but rows could not be marked sent:', error);
  }

  logger.log(`[sms-log] Daily SMS digest sent: ${email.total} texts (${email.failed} failed)`);
  await pruneOldSmsLog();
  return { sent: true, total: email.total, failed: email.failed };
}

/** Delete digested rows older than the retention window. Never throws. */
async function pruneOldSmsLog(): Promise<void> {
  try {
    const cutoff = new Date(Date.now() - SMS_LOG_RETENTION_DAYS * 24 * 60 * 60 * 1000);
    await db
      .delete(smsSendLog)
      .where(and(isNotNull(smsSendLog.digestSentAt), lt(smsSendLog.sentAt, cutoff)));
  } catch (error) {
    logger.error('[sms-log] Failed to prune old SMS log rows:', error);
  }
}
