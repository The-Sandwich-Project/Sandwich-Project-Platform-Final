/**
 * "Ready for staffing": the events the Dashboard's Need Drivers tile (and the
 * staffing chips under it) count, per the planning team:
 *
 *   only scheduled events that have a time, location, sandwich type and
 *   number, and volunteer/driver needs
 *
 * - Status scheduled (or legacy rescheduled), dated today or later (Eastern).
 * - Time, address, sandwich count and sandwich types are all filled in. This
 *   reuses missingEventInfo(), the same check the daily "scheduled but missing
 *   info" alert uses, so the two can't drift apart.
 * - The driver / volunteer need itself is checked by the caller
 *   (getDriverCoverage, volunteersNeeded).
 *
 * Events missing any of those details show up in the missing-info alert
 * instead; they aren't counted as needing drivers until they're complete.
 */
import { getTodayString, toDateOnlyString } from '@shared/date-utils';
import { getEffectiveEventDate } from '@shared/event-validation-utils';
import { missingEventInfo, type AlertEvent } from '../services/event-alerts/rules';

const SCHEDULED_STATUSES = new Set(['scheduled', 'rescheduled']);

export function isReadyForStaffing(
  event: {
    status?: string | null;
    scheduledEventDate?: unknown;
    desiredEventDate?: unknown;
  },
  todayString: string = getTodayString(),
): boolean {
  if (!SCHEDULED_STATUSES.has(event.status || '')) return false;
  const dateKey = toDateOnlyString(getEffectiveEventDate(event as any) as any);
  if (!dateKey || dateKey < todayString) return false;
  return missingEventInfo(event as unknown as AlertEvent).length === 0;
}
