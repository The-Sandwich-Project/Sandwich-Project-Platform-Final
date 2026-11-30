/**
 * Reporting completeness for the Analytics tab.
 *
 * A period that runs up to today is never directly comparable to a finished
 * historical one: some host locations haven't entered this week's (or even
 * last week's) log yet. This uses the weekly-monitoring grid (one row per
 * active host, Wednesday–Tuesday weeks) to find host logs that are missing
 * from the recent part of a period, so the page can say which logs are
 * still outstanding for which weeks. It doesn't estimate their size.
 *
 * Only recent weeks are checked (the current month, and at least the last
 * four weeks). A host that skipped a week months ago most likely didn't
 * collect; a host missing from this week most likely hasn't logged yet.
 *
 * Planned no-collection weeks (Thanksgiving, Christmas, etc., from
 * excluded-weeks) are skipped entirely: no host is expected to log then.
 */

import { isExcludedCollectionWeek } from './excluded-weeks';

export interface GridHostWeek {
  location: string;
  hasSubmitted: boolean;
}

export interface GridWeek {
  /** YYYY-MM-DD, the Wednesday that starts the week */
  startStr: string;
  /** YYYY-MM-DD, the Tuesday that ends the week */
  endStr: string;
  submissionStatus: GridHostWeek[];
}

export interface MissingWeek {
  startStr: string;
  endStr: string;
  /** Host locations with no log for this week yet */
  missing: string[];
}

export interface ReportingCompleteness {
  /** First and last week-start dates checked (YYYY-MM-DD), null if nothing in the period was recent enough */
  checkedFrom: string | null;
  checkedTo: string | null;
  weeksChecked: number;
  expectedLogs: number;
  missingLogs: number;
  /**
   * YYYY-MM-DD: the last day before the earliest week that still has a
   * missing host log, i.e. the end of the last fully logged stretch.
   * Comparing through this date keeps both sides complete. Null when nothing
   * is missing, or when the gap starts in the period's first week.
   */
  completeThrough: string | null;
  byWeek: MissingWeek[];
}

/** Hosts that logged in fewer than this share of baseline weeks aren't expected every week, so they're not flagged. */
export const MIN_SUBMISSION_RATE_TO_FLAG = 0.25;
/** Always look back at least this many days, even early in a month. */
export const MIN_LOOKBACK_DAYS = 27;

export function toISODateLocal(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Start of the "logs may still be coming in" window: the earlier of the 1st of this month and 27 days ago. */
export function recentWindowStart(today: Date): string {
  const firstOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);
  const lookback = new Date(today.getFullYear(), today.getMonth(), today.getDate() - MIN_LOOKBACK_DAYS);
  return toISODateLocal(firstOfMonth < lookback ? firstOfMonth : lookback);
}

export function assessReportingCompleteness(params: {
  weeks: GridWeek[];
  periodStart: Date;
  periodEnd: Date;
  today: Date;
}): ReportingCompleteness {
  const { weeks, periodStart, periodEnd, today } = params;
  const recentStart = recentWindowStart(today);
  const todayStr = toISODateLocal(today);
  const periodStartStr = toISODateLocal(periodStart);
  const periodEndStr = toISODateLocal(periodEnd);

  const to = periodEndStr < todayStr ? periodEndStr : todayStr;

  // A week is checked when any of its days (Wednesday–Tuesday; logs can be
  // dated any day of the week) fall inside the period, as long as it started
  // inside the recent window. A range starting mid-week still checks that
  // week, so its missing logs are listed and it can't count as fully logged.
  const isHolidayWeek = (w: GridWeek) => isExcludedCollectionWeek(w.startStr);
  const checked = weeks
    .filter(
      (w) =>
        w.startStr >= recentStart &&
        w.startStr <= to &&
        w.endStr >= periodStartStr &&
        !isHolidayWeek(w)
    )
    .sort((a, b) => a.startStr.localeCompare(b.startStr));

  // Baseline: settled weeks before the recent window, used only to skip
  // hosts that don't log most weeks (their gaps aren't "missing").
  const history = new Map<string, { seen: number; logged: number }>();
  for (const w of weeks) {
    if (w.startStr >= recentStart || isHolidayWeek(w)) continue;
    for (const s of w.submissionStatus) {
      const h = history.get(s.location) ?? { seen: 0, logged: 0 };
      h.seen++;
      if (s.hasSubmitted) h.logged++;
      history.set(s.location, h);
    }
  }

  let expectedLogs = 0;
  let missingLogs = 0;
  const byWeek: MissingWeek[] = [];

  for (const w of checked) {
    const missing: string[] = [];
    for (const s of w.submissionStatus) {
      const h = history.get(s.location);
      if (h && h.seen > 0 && h.logged / h.seen < MIN_SUBMISSION_RATE_TO_FLAG) continue;
      expectedLogs++;
      if (s.hasSubmitted) continue;
      missingLogs++;
      missing.push(s.location);
    }
    if (missing.length > 0) {
      missing.sort((a, b) => a.localeCompare(b));
      byWeek.push({ startStr: w.startStr, endStr: w.endStr, missing });
    }
  }

  // byWeek is oldest-first here; the day before the earliest gappy week.
  let completeThrough: string | null = null;
  if (byWeek.length > 0) {
    const s = new Date(`${byWeek[0].startStr}T00:00:00`);
    const dayBefore = toISODateLocal(new Date(s.getFullYear(), s.getMonth(), s.getDate() - 1));
    // If the first week overlapping the period still has gaps, no stretch of
    // the period is fully logged.
    if (dayBefore >= periodStartStr) completeThrough = dayBefore;
  }

  return {
    checkedFrom: checked[0]?.startStr ?? null,
    checkedTo: checked[checked.length - 1]?.startStr ?? null,
    weeksChecked: checked.length,
    expectedLogs,
    missingLogs,
    completeThrough,
    byWeek: byWeek.reverse(), // most recent first
  };
}

/** Group event counts are entered after the event, often days later; warn whenever a period reaches this close to today. */
export const GROUP_LAG_WARNING_DAYS = 30;

export function periodNeedsGroupCaveat(periodEnd: Date, today: Date): boolean {
  const cutoff = new Date(today.getFullYear(), today.getMonth(), today.getDate() - GROUP_LAG_WARNING_DAYS);
  return periodEnd >= cutoff;
}

/** YYYY-MM-DD shifted by whole days (local time). */
export function addDaysISO(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00`);
  return toISODateLocal(new Date(d.getFullYear(), d.getMonth(), d.getDate() + days));
}

/**
 * The last day weekly figures can safely include: yesterday (a week that
 * hasn't ended isn't finished), pulled back to the last fully logged date
 * when recent host logs are still missing. A week counts only if it ends on
 * or before this day.
 */
export function lastCountableDay(completeThrough: string | null, today: Date): string {
  const yesterday = addDaysISO(toISODateLocal(today), -1);
  return completeThrough && completeThrough < yesterday ? completeThrough : yesterday;
}
