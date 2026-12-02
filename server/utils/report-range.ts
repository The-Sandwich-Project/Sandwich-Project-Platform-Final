import { addDaysToDateKey, formatDateOnly, formatDateTimeInAppTz } from '../../shared/date-utils';

/**
 * Report boundaries from the request body. Calendar days ("2026-11-29",
 * "2026-12-05", both inclusive) are the preferred form: they become midnight
 * UTC on the start day and midnight UTC on the day AFTER the end day, because
 * the report treats its end as exclusive. ISO instants from older callers are
 * used as given.
 */
export function parseReportRange(startDate: string, endDate: string) {
  const isDayKey = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
  if (isDayKey(startDate) && isDayKey(endDate)) {
    return {
      start: new Date(`${startDate}T00:00:00.000Z`),
      end: new Date(`${addDaysToDateKey(endDate, 1)}T00:00:00.000Z`),
      label: `${formatDateOnly(startDate, { month: 'long', day: 'numeric', year: 'numeric' })} - ${formatDateOnly(endDate, { month: 'long', day: 'numeric', year: 'numeric' })}`,
    };
  }
  const start = new Date(startDate);
  const end = new Date(endDate);
  const fmt: Intl.DateTimeFormatOptions = { month: 'long', day: 'numeric', year: 'numeric' };
  return {
    start,
    end,
    label: `${formatDateTimeInAppTz(start, fmt)} - ${formatDateTimeInAppTz(end, fmt)}`,
  };
}
