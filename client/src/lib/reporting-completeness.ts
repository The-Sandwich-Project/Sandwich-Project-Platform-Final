/**
 * Reporting completeness for the Analytics tab.
 *
 * A period that runs up to today is never directly comparable to a finished
 * historical one: some host locations haven't entered this week's (or even
 * last week's) log yet. This uses the weekly-monitoring grid (one row per
 * active host, Wednesday–Tuesday weeks) to find host logs that are missing
 * from the recent part of a period, and estimates what they would add from
 * each host's typical week.
 *
 * Only recent weeks are checked (the current month, and at least the last
 * four weeks). A host that skipped a week months ago most likely didn't
 * collect; a host missing from this week most likely hasn't logged yet.
 */

export interface GridHostWeek {
  location: string;
  hasSubmitted: boolean;
  /** Individual sandwiches logged for this host in this week */
  sandwiches?: number;
}

export interface GridWeek {
  /** YYYY-MM-DD, the Wednesday that starts the week */
  startStr: string;
  /** YYYY-MM-DD, the Tuesday that ends the week */
  endStr: string;
  submissionStatus: GridHostWeek[];
}

export interface MissingHostLog {
  location: string;
  /** Sandwiches this log would likely add (host's typical week × how often it logs); null if no history */
  estimate: number | null;
  /** Share of baseline weeks this host logged, 0–1; null if no history */
  submissionRate: number | null;
}

export interface MissingWeek {
  startStr: string;
  endStr: string;
  missing: MissingHostLog[];
}

export interface ReportingCompleteness {
  /** First and last week-start dates checked (YYYY-MM-DD), null if nothing in the period was recent enough */
  checkedFrom: string | null;
  checkedTo: string | null;
  weeksChecked: number;
  expectedLogs: number;
  missingLogs: number;
  /** Sum of the estimates for missing logs, rounded */
  estimatedOutstanding: number;
  /** Missing logs from hosts with no recent history to estimate from */
  unestimatedLogs: number;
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

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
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

  const from = periodStartStr > recentStart ? periodStartStr : recentStart;
  const to = periodEndStr < todayStr ? periodEndStr : todayStr;

  // A week belongs to the period when its collection day (the Wednesday it
  // starts on) falls inside it.
  const checked = weeks
    .filter((w) => w.startStr >= from && w.startStr <= to)
    .sort((a, b) => a.startStr.localeCompare(b.startStr));

  // Baseline: weeks before the recent window, where logs are settled.
  const baselineWeeks = weeks.filter((w) => w.startStr < recentStart);
  const baseline = new Map<string, { typical: number | null; rate: number | null }>();
  const hostHistory = new Map<string, { counts: number[]; weeksSeen: number; weeksLogged: number }>();
  for (const w of baselineWeeks) {
    for (const s of w.submissionStatus) {
      const h = hostHistory.get(s.location) ?? { counts: [], weeksSeen: 0, weeksLogged: 0 };
      h.weeksSeen++;
      if (s.hasSubmitted) {
        h.weeksLogged++;
        if ((s.sandwiches ?? 0) > 0) h.counts.push(s.sandwiches as number);
      }
      hostHistory.set(s.location, h);
    }
  }
  for (const [loc, h] of hostHistory) {
    baseline.set(loc, {
      typical: median(h.counts),
      rate: h.weeksSeen > 0 ? h.weeksLogged / h.weeksSeen : null,
    });
  }

  let expectedLogs = 0;
  let missingLogs = 0;
  let estimatedOutstanding = 0;
  let unestimatedLogs = 0;
  const byWeek: MissingWeek[] = [];

  for (const w of checked) {
    const missing: MissingHostLog[] = [];
    for (const s of w.submissionStatus) {
      const b = baseline.get(s.location);
      const rate = b?.rate ?? null;
      // A host that rarely logs isn't "missing" when it doesn't.
      if (rate !== null && rate < MIN_SUBMISSION_RATE_TO_FLAG) continue;
      expectedLogs++;
      if (s.hasSubmitted) continue;
      missingLogs++;
      let estimate: number | null = null;
      if (b && b.typical !== null && rate !== null) {
        // Partial logs (e.g. Dunwoody needs two) only owe the remainder.
        estimate = Math.max(0, b.typical - (s.sandwiches ?? 0)) * rate;
        estimatedOutstanding += estimate;
      } else {
        unestimatedLogs++;
      }
      missing.push({
        location: s.location,
        estimate: estimate === null ? null : Math.round(estimate),
        submissionRate: rate,
      });
    }
    if (missing.length > 0) {
      missing.sort((a, b) => (b.estimate ?? -1) - (a.estimate ?? -1));
      byWeek.push({ startStr: w.startStr, endStr: w.endStr, missing });
    }
  }

  return {
    checkedFrom: checked[0]?.startStr ?? null,
    checkedTo: checked[checked.length - 1]?.startStr ?? null,
    weeksChecked: checked.length,
    expectedLogs,
    missingLogs,
    estimatedOutstanding: Math.round(estimatedOutstanding),
    unestimatedLogs,
    byWeek: byWeek.reverse(), // most recent first
  };
}

/** Group event counts are entered after the event, often days later; warn whenever a period reaches this close to today. */
export const GROUP_LAG_WARNING_DAYS = 30;

export function periodNeedsGroupCaveat(periodEnd: Date, today: Date): boolean {
  const cutoff = new Date(today.getFullYear(), today.getMonth(), today.getDate() - GROUP_LAG_WARNING_DAYS);
  return periodEnd >= cutoff;
}
