/**
 * Timesheets: biweekly pay runs built from work logs.
 *
 * A timesheet covers a two-week pay period (Sunday through the second
 * Saturday). Approving one stamps every included work log with its id, which
 * marks the log paid (and locks it against edits). Unpaid logs from earlier
 * periods are offered again on the next timesheet as backlog.
 *
 * Every date here is a day key, 'YYYY-MM-DD', in Eastern time. Arithmetic on
 * keys is done in UTC so it never shifts a day.
 */

export const TIMESHEET_PERIOD_DAYS = 14;

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

export function isDayKey(value: unknown): value is string {
  if (typeof value !== 'string' || !DAY_KEY.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function addDaysToKey(key: string, days: number): string {
  const d = new Date(`${key}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 0 = Sunday ... 6 = Saturday */
export function dayOfWeek(key: string): number {
  return new Date(`${key}T00:00:00Z`).getUTCDay();
}

/** The Sunday that starts the week containing `key` (weeks run Sunday–Saturday). */
export function weekStartKey(key: string): string {
  return addDaysToKey(key, -dayOfWeek(key));
}

/** The latest Saturday on or before `key`. */
export function saturdayOnOrBefore(key: string): string {
  return addDaysToKey(key, -((dayOfWeek(key) + 1) % 7));
}

export interface TimesheetPeriod {
  start: string;
  end: string;
  /** Suggested paid-out date: the Sunday after the period ends. */
  paidOn: string;
}

export function periodEndingOn(end: string): TimesheetPeriod {
  return {
    start: addDaysToKey(end, -(TIMESHEET_PERIOD_DAYS - 1)),
    end,
    paidOn: addDaysToKey(end, 1),
  };
}

/**
 * The period to offer when Christine opens a new timesheet.
 * - After an earlier timesheet: the period right after it, skipping ahead
 *   two weeks at a time if whole periods have since ended with no timesheet
 *   (their unpaid hours still show up, as backlog).
 * - First ever: the two weeks ending on the latest Saturday.
 */
export function defaultTimesheetPeriod(
  todayKey: string,
  lastPeriodEnd: string | null
): TimesheetPeriod {
  const lastSaturday = saturdayOnOrBefore(todayKey);
  if (!lastPeriodEnd) return periodEndingOn(lastSaturday);
  let end = addDaysToKey(lastPeriodEnd, TIMESHEET_PERIOD_DAYS);
  while (addDaysToKey(end, TIMESHEET_PERIOD_DAYS) <= lastSaturday) {
    end = addDaysToKey(end, TIMESHEET_PERIOD_DAYS);
  }
  return periodEndingOn(end);
}

export function formatMinutesAsHours(minutes: number): string {
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** 90 -> "1.50" (what payroll usually wants). */
export function decimalHours(minutes: number): string {
  return (minutes / 60).toFixed(2);
}

export interface TimesheetLog {
  id: number;
  userId: string;
  description: string;
  minutes: number;
  /** Eastern day key */
  workDate: string;
  timesheetId: number | null;
  /** Day key the timesheet was paid out on, when paid */
  paidOn: string | null;
}

export interface TimesheetWeek {
  weekStart: string;
  minutes: number;
  logs: TimesheetLog[];
}

export interface TimesheetPerson {
  userId: string;
  name: string;
  email: string | null;
  minutes: number;
  weeks: TimesheetWeek[];
}

export interface TimesheetPersonRow {
  userId: string;
  name: string;
  email: string | null;
}

/**
 * Group logs by person (A–Z by name) and, within each person, by week
 * (newest first), the same way the Work Log page breaks up one person's logs.
 */
export function groupLogsByPerson(
  logs: TimesheetLog[],
  people: Map<string, TimesheetPersonRow>
): TimesheetPerson[] {
  const byPerson = new Map<string, TimesheetLog[]>();
  for (const log of logs) {
    const list = byPerson.get(log.userId) ?? [];
    list.push(log);
    byPerson.set(log.userId, list);
  }

  const result: TimesheetPerson[] = [];
  for (const [userId, personLogs] of byPerson) {
    const weeks = new Map<string, TimesheetLog[]>();
    for (const log of personLogs) {
      const key = weekStartKey(log.workDate);
      const list = weeks.get(key) ?? [];
      list.push(log);
      weeks.set(key, list);
    }
    const weekList: TimesheetWeek[] = [...weeks.entries()]
      .sort(([a], [b]) => (a < b ? 1 : a > b ? -1 : 0))
      .map(([weekStart, weekLogs]) => ({
        weekStart,
        minutes: weekLogs.reduce((sum, l) => sum + l.minutes, 0),
        logs: [...weekLogs].sort((a, b) =>
          a.workDate === b.workDate ? b.id - a.id : a.workDate < b.workDate ? 1 : -1
        ),
      }));
    const person = people.get(userId);
    result.push({
      userId,
      name: person?.name || 'Unknown user',
      email: person?.email ?? null,
      minutes: weekList.reduce((sum, w) => sum + w.minutes, 0),
      weeks: weekList,
    });
  }
  return result.sort((a, b) => a.name.localeCompare(b.name));
}

function csvCell(value: string | number): string {
  const text = String(value);
  // Leading = + - @ make spreadsheets treat the cell as a formula.
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** One row per log entry, then one total row per person. */
export function buildTimesheetCsv(people: TimesheetPerson[]): string {
  const rows: (string | number)[][] = [
    ['Person', 'Email', 'Date', 'Hours', 'Description'],
  ];
  for (const person of people) {
    for (const week of [...person.weeks].reverse()) {
      for (const log of [...week.logs].reverse()) {
        rows.push([
          person.name,
          person.email ?? '',
          log.workDate,
          decimalHours(log.minutes),
          log.description,
        ]);
      }
    }
  }
  rows.push([]);
  rows.push(['Person', 'Email', '', 'Total hours', '']);
  for (const person of people) {
    rows.push([person.name, person.email ?? '', '', decimalHours(person.minutes), '']);
  }
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
