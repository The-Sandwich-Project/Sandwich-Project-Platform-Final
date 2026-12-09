import { and, eq, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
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
 * The two jobs intentionally keep their existing date rules (unchanged here):
 * the nightly cron only looks at scheduled_event_date; the sheet sync falls
 * back to desired_event_date when no scheduled date is set.
 */

/** Statuses either job is allowed to move to 'completed'. */
const AUTO_COMPLETABLE = or(
  eq(eventRequests.status, 'scheduled'),
  eq(eventRequests.status, 'rescheduled'),
);

/** Never write to a soft-deleted event. */
export const notSoftDeleted = isNull(eventRequests.deletedAt);

/**
 * 30-minute sheet sync: scheduled/rescheduled, not deleted, and the event day
 * (scheduled date, else requested date) is strictly before `cutoffDate`.
 * An event with neither date never matches (NULL < x is not true).
 */
export function backgroundSyncAutoCompleteWhere(cutoffDate: Date): SQL {
  return and(
    notSoftDeleted,
    AUTO_COMPLETABLE,
    or(
      and(isNotNull(eventRequests.scheduledEventDate), lt(eventRequests.scheduledEventDate, cutoffDate)),
      and(isNull(eventRequests.scheduledEventDate), lt(eventRequests.desiredEventDate, cutoffDate)),
    ),
  )!;
}

/**
 * Nightly cron: scheduled/rescheduled, not deleted, scheduled date strictly
 * before `today`. Events without a scheduled date are left alone.
 * The status and date fragments are kept exactly as the cron always wrote
 * them (raw SQL, `today` passed straight to the driver) so moving them here
 * changes nothing about how the cutoff is compared.
 */
export function nightlyAutoCompleteWhere(today: Date): SQL {
  return and(
    sql`${eventRequests.status} IN ('scheduled', 'rescheduled')`,
    sql`${eventRequests.scheduledEventDate} < ${today}`,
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
