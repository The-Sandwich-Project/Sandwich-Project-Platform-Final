/**
 * SHARED DATE UTILITIES - Timezone-Safe Date Handling
 *
 * ============================================================================
 * CRITICAL: ALL DATE HANDLING IN THIS APP SHOULD USE THESE UTILITIES
 * ============================================================================
 *
 * This module solves the recurring "date off by one day" bug caused by timezone
 * conversions. The root cause is that when dates like "2025-09-03" are parsed
 * with UTC timezone (using 'Z' suffix), they get converted incorrectly when
 * displayed in local time.
 *
 * PROBLEM EXAMPLE:
 * - User selects "September 3, 2025" in a date picker
 * - Old code: new Date("2025-09-03T12:00:00.000Z") → Sept 3 12:00 UTC
 * - When displayed in Eastern Time: Sept 3 08:00 AM (if DST) or 07:00 AM
 * - If the original datetime from DB is at midnight UTC, it becomes Sept 2 in Eastern!
 *
 * SOLUTION:
 * - For date-only fields: Parse without 'Z' to treat as local time
 * - For display: Always use 'America/New_York' timezone
 * - This app is exclusively used by Eastern Time users, so we hardcode this
 *
 * USAGE:
 * - Server: Use `parseDateOnly()` for converting HTML date input strings to Date objects
 * - Client: Use `formatDateForDisplay()` for showing dates to users
 * - Both: Never use `new Date(string + 'T12:00:00.000Z')` - this causes the bug!
 */

// Eastern Time Zone - all users of this app are in this timezone
export const APP_TIMEZONE = 'America/New_York';

/**
 * Years a saved event date may fall in. A date box reports a half-typed year
 * at every keystroke (typing 2026 gives 0002, 0020, 0202, then 2026), so a
 * save that fires mid-typing used to store dates in year 1 or 2. The server
 * rejects anything outside this range instead of storing it.
 */
export const MIN_PLAUSIBLE_YEAR = 2000;
export const MAX_PLAUSIBLE_YEAR = 2100;

/** True when the date's year is one a real event or follow-up could have. */
export function isPlausibleYear(date: Date): boolean {
  const year = date.getUTCFullYear();
  return year >= MIN_PLAUSIBLE_YEAR && year <= MAX_PLAUSIBLE_YEAR;
}

/**
 * Parse a date-only string (YYYY-MM-DD) into a Date object WITHOUT timezone shift.
 *
 * This is the CORRECT way to parse dates from HTML date inputs or database
 * date-only columns. It treats the date as local noon, avoiding the midnight
 * boundary issue that causes dates to shift.
 *
 * @example
 * // CORRECT - use this:
 * const date = parseDateOnly("2025-09-03");
 *
 * // WRONG - never do this:
 * const date = new Date("2025-09-03T12:00:00.000Z"); // Causes timezone shift!
 */
export function parseDateOnly(dateString: Date | string | null | undefined): Date | null {
  if (!dateString || dateString === '') {
    return null;
  }

  // If already a Date object somehow, return it
  if (dateString instanceof Date) {
    return dateString;
  }

  const trimmed = String(dateString).trim();

  // Handle YYYY-MM-DD format (from HTML5 date inputs)
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    // Parse as LOCAL noon time - NO 'Z' suffix!
    // This keeps the date stable regardless of timezone
    return new Date(trimmed + 'T12:00:00');
  }

  // Handle full datetime strings (already have time component)
  // These might come from the database with timestamps
  if (trimmed.includes('T') || trimmed.includes(' ')) {
    const parsed = new Date(trimmed);
    if (!isNaN(parsed.getTime())) {
      return parsed;
    }
  }

  // Try to parse as-is
  const parsed = new Date(trimmed);
  if (!isNaN(parsed.getTime())) {
    return parsed;
  }

  return null;
}

/**
 * Convert a Date object to YYYY-MM-DD string format.
 * Uses the local date parts to avoid timezone conversion.
 */
export function toDateOnlyString(date: Date | string | null | undefined): string {
  if (!date) return '';

  const d = date instanceof Date ? date : parseDateOnly(date);
  if (!d || isNaN(d.getTime())) return '';

  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');

  return `${year}-${month}-${day}`;
}

/**
 * Format options for displaying dates - always in Eastern Time
 */
export const EASTERN_DATE_FORMAT_OPTIONS: Intl.DateTimeFormatOptions = {
  timeZone: APP_TIMEZONE,
};

/**
 * Format a date for display to users.
 *
 * ALWAYS uses America/New_York timezone to ensure consistency for all users.
 * This prevents dates from shifting when displayed.
 *
 * @example
 * formatDateForDisplay("2025-09-03") // "Wednesday, September 3, 2025"
 * formatDateForDisplay("2025-09-03", { weekday: 'short' }) // "Wed, September 3, 2025"
 */
export function formatDateForDisplay(
  date: Date | string | null | undefined,
  options: Partial<Intl.DateTimeFormatOptions> = {}
): string {
  if (!date) return '';

  const d = date instanceof Date ? date : parseDateOnly(date);
  if (!d || isNaN(d.getTime())) return '';

  const defaultOptions: Intl.DateTimeFormatOptions = {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: APP_TIMEZONE,
  };

  return d.toLocaleDateString('en-US', { ...defaultOptions, ...options });
}

/**
 * Format a date for display with a short format.
 *
 * @example
 * formatDateShort("2025-09-03") // "Sep 3, 2025"
 */
export function formatDateShort(date: Date | string | null | undefined): string {
  if (!date) return '';

  const d = date instanceof Date ? date : parseDateOnly(date);
  if (!d || isNaN(d.getTime())) return '';

  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: APP_TIMEZONE,
  });
}

/**
 * Format just the weekday name.
 *
 * @example
 * formatWeekday("2025-09-03") // "Wednesday"
 */
export function formatWeekday(
  date: Date | string | null | undefined,
  style: 'long' | 'short' | 'narrow' = 'long'
): string {
  if (!date) return '';

  const d = date instanceof Date ? date : parseDateOnly(date);
  if (!d || isNaN(d.getTime())) return '';

  return d.toLocaleDateString('en-US', {
    weekday: style,
    timeZone: APP_TIMEZONE,
  });
}

/**
 * Format month and day only (for week labels, etc.)
 *
 * @example
 * formatMonthDay("2025-09-03") // "Sep 3"
 */
export function formatMonthDay(date: Date | string | null | undefined): string {
  if (!date) return '';

  const d = date instanceof Date ? date : parseDateOnly(date);
  if (!d || isNaN(d.getTime())) return '';

  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: APP_TIMEZONE,
  });
}

/**
 * Get today's date as a YYYY-MM-DD string in Eastern Time.
 */
export function getTodayString(now: Date = new Date()): string {
  // Use Intl to get today's date in Eastern Time
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: APP_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(now);
}

/**
 * Check if a date string represents today in Eastern Time.
 */
export function isToday(date: Date | string | null | undefined): boolean {
  if (!date) return false;
  return toDateOnlyString(date) === getTodayString();
}

/**
 * Compare two dates (date-only, ignoring time).
 * Returns: -1 if a < b, 0 if equal, 1 if a > b
 */
export function compareDates(
  a: Date | string | null | undefined,
  b: Date | string | null | undefined
): number {
  const dateA = toDateOnlyString(a);
  const dateB = toDateOnlyString(b);

  if (!dateA && !dateB) return 0;
  if (!dateA) return -1;
  if (!dateB) return 1;

  return dateA.localeCompare(dateB);
}

/**
 * Check if a date is in the past (compared to today in Eastern Time).
 */
export function isDateInPast(date: Date | string | null | undefined): boolean {
  if (!date) return false;
  const dateStr = toDateOnlyString(date);
  const todayStr = getTodayString();
  return dateStr < todayStr;
}

/**
 * Check if a date is in the future (compared to today in Eastern Time).
 */
export function isDateInFuture(date: Date | string | null | undefined): boolean {
  if (!date) return false;
  const dateStr = toDateOnlyString(date);
  const todayStr = getTodayString();
  return dateStr > todayStr;
}

// ============================================================================
// Shared helpers for the four kinds of date handling the app does.
// Use these instead of ad hoc new Date()/parseISO()/toLocaleString() calls.
//
//   1. Date-only values (event date, desired date, collection date):
//      toDateOnlyKey / formatDateOnly / addDaysToDateKey
//   2. Real instants (created_at, last activity) shown in Eastern:
//      parseTimestamp / formatDateTimeInAppTz
//   3. "x minutes ago": formatRelativeTime
//   4. Week / month / quarter ranges: getPresetDateRange
// ============================================================================

/**
 * The app's calendar week starts on Sunday (Sun–Sat), the US convention used
 * by Meetings, Weekly Monitoring and the Event Impact Reports quick select.
 * Reporting weeks that deliberately follow the collection cycle (the Weekly
 * Collections Report's Wed–Tue week) are separate and pass their own value.
 */
export const APP_WEEK_STARTS_ON = 0 as const;

export type DateInput = Date | string | null | undefined;

const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})/;

/**
 * The calendar day (YYYY-MM-DD) of a date-only value, with no timezone shift.
 *
 * Date-only event fields are stored in `timestamp` columns at midnight UTC and
 * arrive as "2027-02-17T00:00:00.000Z" (or "2027-02-17 00:00:00" from raw
 * SQL). The day is the leading YYYY-MM-DD, never what that instant is in
 * Eastern (which is the evening before). For a Date object, the UTC calendar
 * day is used, because that's how these values are stored.
 */
export function toDateOnlyKey(value: DateInput): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    if (isNaN(value.getTime())) return null;
    const y = value.getUTCFullYear();
    const m = String(value.getUTCMonth() + 1).padStart(2, '0');
    const d = String(value.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const match = DATE_KEY_RE.exec(String(value).trim());
  if (!match) return null;
  const [, y, m, d] = match;
  const check = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (check.getUTCMonth() !== Number(m) - 1 || check.getUTCDate() !== Number(d)) return null;
  return `${y}-${m}-${d}`;
}

/** A YYYY-MM-DD key as a Date at noon UTC (safe to format with timeZone 'UTC'). */
function dateKeyToUtcNoon(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12));
}

function utcDateToKey(date: Date): string {
  return toDateOnlyKey(date) as string;
}

/** Add (or subtract) whole calendar days to a YYYY-MM-DD key. */
export function addDaysToDateKey(key: string, days: number): string {
  const date = dateKeyToUtcNoon(key);
  date.setUTCDate(date.getUTCDate() + days);
  return utcDateToKey(date);
}

/**
 * Format a date-only value for display, never shifted by a day.
 * Default: "Feb 17, 2027". Pass any Intl options (no time parts).
 */
export function formatDateOnly(
  value: DateInput,
  options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' },
  fallback = ''
): string {
  const key = toDateOnlyKey(value);
  if (!key) return fallback;
  return dateKeyToUtcNoon(key).toLocaleDateString('en-US', { ...options, timeZone: 'UTC' });
}

/**
 * A local-time Date for a YYYY-MM-DD key (start or end of that day), for
 * code that compares against local Date objects (date pickers, charts).
 */
export function dateKeyToLocalDate(key: string, endOfDay = false): Date {
  const [y, m, d] = key.split('-').map(Number);
  return endOfDay ? new Date(y, m - 1, d, 23, 59, 59, 999) : new Date(y, m - 1, d, 0, 0, 0, 0);
}

const NAIVE_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;

/**
 * Parse a real instant (created_at, last activity, sent at).
 *
 * Our `timestamp` columns have no zone and hold UTC. Drizzle adds the zone
 * for normal selects, but raw SQL (`::text`, `max(...)`) returns
 * "2026-12-02 19:30:00" with none, which `new Date()` / `parseISO()` read as
 * *local* time — 5 hours in the future in Eastern. A zoneless value is
 * treated as UTC here.
 */
export function parseTimestamp(value: DateInput | number): Date | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return isNaN(value.getTime()) ? null : value;
  if (typeof value === 'number') {
    const d = new Date(value);
    return isNaN(d.getTime()) ? null : d;
  }
  const s = String(value).trim();
  const iso = NAIVE_TIMESTAMP_RE.test(s) ? `${s.replace(' ', 'T')}Z` : s;
  const d = new Date(iso);
  return isNaN(d.getTime()) ? null : d;
}

/** Format an instant in Eastern time. Default: "Dec 2, 2026, 2:30 PM". */
export function formatDateTimeInAppTz(
  value: DateInput | number,
  options: Intl.DateTimeFormatOptions = {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  },
  fallback = ''
): string {
  const d = parseTimestamp(value);
  if (!d) return fallback;
  return d.toLocaleString('en-US', { ...options, timeZone: APP_TIMEZONE });
}

/**
 * "just now", "a few minutes ago", "3 hours ago", "2 days ago", then the date.
 *
 * For past events (last active, logged at). A future value can only be clock
 * skew or a mis-parsed timestamp, so it reads "just now" instead of
 * "in 5 hours" unless `allowFuture` is set.
 */
export function formatRelativeTime(
  value: DateInput | number,
  now: Date = new Date(),
  { allowFuture = false }: { allowFuture?: boolean } = {}
): string {
  const d = parseTimestamp(value);
  if (!d) return '';
  let diffMs = now.getTime() - d.getTime();
  const future = diffMs < 0;
  if (future && !allowFuture) diffMs = 0;
  const abs = Math.abs(diffMs);
  const minutes = Math.floor(abs / 60_000);
  const hours = Math.floor(abs / 3_600_000);
  const days = Math.floor(abs / 86_400_000);
  const wrap = (s: string) => (future && allowFuture ? `in ${s}` : `${s} ago`);

  if (minutes < 1) return 'just now';
  if (minutes < 5) return future && allowFuture ? 'in a few minutes' : 'a few minutes ago';
  if (minutes < 60) return wrap(`${minutes} minutes`);
  if (hours < 24) return wrap(hours === 1 ? '1 hour' : `${hours} hours`);
  if (days < 7) return wrap(days === 1 ? '1 day' : `${days} days`);
  return formatDateTimeInAppTz(d, { month: 'short', day: 'numeric', year: 'numeric' });
}

export type DateRangePreset =
  | 'today'
  | 'this-week'
  | 'last-week'
  | 'this-month'
  | 'last-month'
  | 'this-quarter'
  | 'last-quarter'
  | 'this-year'
  | 'last-year'
  | 'last-30-days'
  | 'all-time';

/**
 * Calendar range for a preset, as inclusive YYYY-MM-DD keys.
 *
 * Pure calendar math on the Eastern "today" (default: today in New York), so
 * the answer doesn't depend on the browser's or server's timezone. Weeks are
 * always 7 days: start = today minus days since `weekStartsOn`, end = start + 6.
 */
export function getPresetDateRange(
  preset: DateRangePreset | string,
  today: string = getTodayString(),
  weekStartsOn: number = APP_WEEK_STARTS_ON
): { start: string; end: string } | null {
  const key = toDateOnlyKey(today);
  if (!key) return null;
  const [y, m] = key.split('-').map(Number); // m is 1-based
  const ymd = (year: number, month0: number, day: number) =>
    utcDateToKey(new Date(Date.UTC(year, month0, day, 12)));

  switch (preset) {
    case 'today':
      return { start: key, end: key };
    case 'this-week':
    case 'last-week': {
      const dow = dateKeyToUtcNoon(key).getUTCDay();
      const back = (dow - weekStartsOn + 7) % 7;
      const start = addDaysToDateKey(key, -back - (preset === 'last-week' ? 7 : 0));
      return { start, end: addDaysToDateKey(start, 6) };
    }
    case 'this-month':
      return { start: ymd(y, m - 1, 1), end: ymd(y, m, 0) };
    case 'last-month':
      return { start: ymd(y, m - 2, 1), end: ymd(y, m - 1, 0) };
    case 'this-quarter':
    case 'last-quarter': {
      const q = Math.floor((m - 1) / 3) * 3 - (preset === 'last-quarter' ? 3 : 0);
      return { start: ymd(y, q, 1), end: ymd(y, q + 3, 0) };
    }
    case 'this-year':
      return { start: `${y}-01-01`, end: `${y}-12-31` };
    case 'last-year':
      return { start: `${y - 1}-01-01`, end: `${y - 1}-12-31` };
    case 'last-30-days':
      return { start: addDaysToDateKey(key, -29), end: key };
    case 'all-time':
      return { start: '2000-01-01', end: '2100-12-31' };
    default:
      return null;
  }
}

/** Inclusive day count of a YYYY-MM-DD range. */
export function countDaysInRange(range: { start: string; end: string }): number {
  return Math.round((dateKeyToUtcNoon(range.end).getTime() - dateKeyToUtcNoon(range.start).getTime()) / 86_400_000) + 1;
}

/**
 * Fields that hold a calendar day with no time (even where the column is a
 * `timestamp`; date pickers save them at midnight UTC). Format these with
 * formatDateOnly, never as a date-time in Eastern, which shows the day before.
 */
const DATE_ONLY_FIELD_NAMES = [
  // event requests
  'eventDate',
  'desiredEventDate',
  'scheduledEventDate',
  'tentativeNewDate',
  'originalScheduledDate',
  'stalledOriginalEventDate',
  'standbyExpectedDate',
  'socialMediaPostRequestedDate',
  'socialMediaPostCompletedDate',
  'actualSandwichCountRecordedDate',
  // (followUpOneDayDate / followUpOneMonthDate are completion instants, not days)
  // collections
  'collectionDate',
  // drivers
  'unavailableStartDate',
  'unavailableEndDate',
  'checkInDate',
  // recipients
  'contractSignedDate',
  'sharedPostDate',
  'surveySubmittedDate',
  'partnershipStartDate',
];

/** "desiredEventDate", "desired_event_date" and "Desired Event Date" → "desiredeventdate". */
const normalizeFieldName = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

export const DATE_ONLY_FIELDS: ReadonlySet<string> = new Set(DATE_ONLY_FIELD_NAMES.map(normalizeFieldName));

/** True for a date-only field, given its camelCase key, snake_case column or display label. */
export function isDateOnlyField(fieldName: string | null | undefined): boolean {
  return !!fieldName && DATE_ONLY_FIELDS.has(normalizeFieldName(fieldName));
}
