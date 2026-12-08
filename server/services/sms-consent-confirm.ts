import { and, eq, sql } from 'drizzle-orm';
import { users } from '@shared/schema';
import { db } from '../db';
import { storage } from '../storage-wrapper';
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
    // No database (in-memory fallback): save it the old, non-atomic way
    // rather than lose the confirmation.
    logger.warn('⚠️ Atomic SMS confirmation failed; saving without the duplicate check:', error);
    await storage.updateUser(userId, { metadata: confirmedMetadata as any, smsAlertsEnabled: true });
    return true;
  }
}
