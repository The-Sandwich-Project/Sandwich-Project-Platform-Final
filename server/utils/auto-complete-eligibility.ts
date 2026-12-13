import { and, eq, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import { eventRequests } from '@shared/schema';

/**
 * Which events the two automatic "past event -> completed" jobs may touch.
 *
 * There are exactly two background processes that change an event's status
 * on their own, and both live here so their rules can be compared and tested:
 *   - the nightly cron `autoCompletePassedEvents` (server/services/cron-jobs.ts)
 *   - the 30-minute sheet sync's `autoTransitionPastEvents`
 *     (server/background-sync-service.ts)
 *
 * Both must skip soft-deleted events (`deleted_at IS NOT NULL`). Without that
 * guard the sheet sync rewrote deleted rows every 30 minutes (status and
 * updated_at), which is how deleted events "came back" with new data.
 *
 * "Past" means the event's calendar day is before TODAY IN EASTERN TIME
 * (`todayKey`, a 'YYYY-MM-DD' string from getTodayString()). Event dates are
 * stored as the day at UTC midnight, so comparing them to a UTC midnight made
 * today's events "past" from 7pm Eastern (8pm in summer), when UTC has already
 * rolled over: the 30-minute sync marked evening events completed while they
 * were still happening.
 *
 * The two jobs keep their existing choice of date: the nightly cron only looks
 * at scheduled_event_date; the sheet sync falls back to desired_event_date
 * when no scheduled date is set.
 */

/** Statuses either job is allowed to move to 'completed'. */
const AUTO_COMPLETABLE = or(
  eq(eventRequests.status, 'scheduled'),
  eq(eventRequests.status, 'rescheduled'),
);

/** Never write to a soft-deleted event. */
export const notSoftDeleted = isNull(eventRequests.deletedAt);

/** `column` is a calendar day strictly before `todayKey` ('YYYY-MM-DD', Eastern). */
const dayBefore = (column: typeof eventRequests.scheduledEventDate, todayKey: string): SQL =>
  sql`${column} < ${todayKey}::date`;

/** Values to write when a job completes an event: the status and when it changed. */
export function autoCompleteValues(now: Date) {
  return { status: 'completed', statusChangedAt: now, updatedAt: now };
}

/**
 * 30-minute sheet sync: scheduled/rescheduled, not deleted, and the event day
 * (scheduled date, else requested date) is before today in Eastern time.
 * An event with neither date never matches (NULL < x is not true).
 */
export function backgroundSyncAutoCompleteWhere(todayKey: string): SQL {
  return and(
    notSoftDeleted,
    AUTO_COMPLETABLE,
    or(
      and(isNotNull(eventRequests.scheduledEventDate), dayBefore(eventRequests.scheduledEventDate, todayKey)),
      and(isNull(eventRequests.scheduledEventDate), dayBefore(eventRequests.desiredEventDate, todayKey)),
    ),
  )!;
}

/**
 * Nightly cron: scheduled/rescheduled, not deleted, scheduled date before
 * today in Eastern time. Events without a scheduled date are left alone.
 * (The cron runs at 12:05am Eastern, when UTC and Eastern agree on the day;
 * the admin "run now" button can run it any time, so it needs the Eastern day
 * too.)
 */
export function nightlyAutoCompleteWhere(todayKey: string): SQL {
  return and(
    sql`${eventRequests.status} IN ('scheduled', 'rescheduled')`,
    dayBefore(eventRequests.scheduledEventDate, todayKey),
    notSoftDeleted,
  )!;
}

/**
 * Per-row guard for the nightly cron's update. The cron selects first and
 * updates row by row; re-checking deletion here means an event deleted between
 * the select and the update is not resurrected.
 */
export function nightlyAutoCompleteRowWhere(eventId: number): SQL {
  return and(eq(eventRequests.id, eventId), notSoftDeleted)!;
}
