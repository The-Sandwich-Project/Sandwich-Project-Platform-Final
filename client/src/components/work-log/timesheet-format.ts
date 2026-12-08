import { addDaysToKey } from '@shared/work-log-timesheets';

/**
 * Day keys ('YYYY-MM-DD') formatted in UTC, so they never shift a day in the
 * browser's timezone.
 */
export function formatDayKey(
  key: string,
  options: Intl.DateTimeFormatOptions = {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }
): string {
  return new Date(`${key}T00:00:00Z`).toLocaleDateString('en-US', {
    ...options,
    timeZone: 'UTC',
  });
}

/** 'Dec 6' this year, 'Dec 6, 2025' otherwise. */
export function formatPaidOn(key: string, now: Date = new Date()): string {
  const sameYear = key.slice(0, 4) === String(now.getFullYear());
  return formatDayKey(
    key,
    sameYear
      ? { month: 'short', day: 'numeric' }
      : { month: 'short', day: 'numeric', year: 'numeric' }
  );
}

export function formatPeriod(start: string, end: string): string {
  return `${formatDayKey(start, { month: 'short', day: 'numeric' })} – ${formatDayKey(end)}`;
}

export function formatWeekRange(weekStart: string): string {
  return formatPeriod(weekStart, addDaysToKey(weekStart, 6));
}
