import { and, eq, sql } from 'drizzle-orm';
import { users } from '@shared/schema';
import { db } from '../db';
import { logger } from '../utils/production-safe-logger';

/**
 * Move a user's SMS consent from pending to confirmed, but only if it is
 * still pending with the same verification code that was read. Two
 * confirmations arriving at once (a double submit, or the person replying
 * by text while an admin types in the code) both read "pending"; without
 * this, both would save "confirmed" and both would send a welcome text.
 *
 * The code doubles as a version check: if a new code was sent in between,
 * this one no longer applies.
 *
 * Returns true if this call made the change (and so should send the welcome
 * text), false if another request got there first or the code changed.
 */
export async function claimSmsConfirmation(
  userId: string,
  expectedCode: string | null | undefined,
  confirmedMetadata: unknown
): Promise<boolean> {
  const codeMatches =
    expectedCode == null
      ? sql`${users.metadata}->'smsConsent'->>'verificationCode' IS NULL`
      : sql`${users.metadata}->'smsConsent'->>'verificationCode' = ${expectedCode}`;

  // Retry the same conditional update on an error, never an unconditional
  // write: that could overwrite a confirmation another request just made, or
  // confirm with a code that has since been replaced. A retry is safe even if
  // the earlier attempt did save: the row is no longer pending, so it returns
  // false and no second welcome text goes out.
  const attempts = 3;
  for (let attempt = 1; ; attempt++) {
    try {
      const claimed = await db
        .update(users)
        .set({ metadata: confirmedMetadata as any, smsAlertsEnabled: true, updatedAt: new Date() })
        .where(
          and(
            eq(users.id, userId),
            sql`${users.metadata}->'smsConsent'->>'status' = 'pending_confirmation'`,
            codeMatches
          )
        )
        .returning({ id: users.id });
      return claimed.length > 0;
    } catch (error) {
      if (attempt >= attempts) {
        logger.error(`❌ Could not save SMS confirmation for user ${userId} after ${attempts} attempts:`, error);
        throw error;
      }
      logger.warn(`⚠️ SMS confirmation save failed (attempt ${attempt} of ${attempts}); retrying:`, error);
      await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
    }
  }
}
