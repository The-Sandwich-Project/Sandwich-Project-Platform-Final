/**
 * Pay runs built from work logs (hours only; no pay rates are stored).
 *
 * The pay schedule (period length, where periods fall, payday, deadlines,
 * report recipients) is configuration, stored in app_settings under
 * PAY_SCHEDULE_SETTING_KEY, not hardcoded. Periods are a fixed length and
 * line up with `anchorPeriodEnd`: every period ends anchorPeriodEnd ± k ×
 * periodDays.
 *
 * Every date here is a day key, 'YYYY-MM-DD', in Eastern time. Arithmetic on
 * keys is done in UTC so it never shifts a day.
 */
import { z } from 'zod';

export const PAY_SCHEDULE_SETTING_KEY = 'work_log_pay_schedule';
export const PAY_TIME_ZONE = 'America/New_York';

// ---------------------------------------------------------------------------
// Day keys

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

export function daysBetween(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000
  );
}

/** 0 = Sunday ... 6 = Saturday */
export function dayOfWeek(key: string): number {
  return new Date(`${key}T00:00:00Z`).getUTCDay();
}

/** The Sunday that starts the week containing `key` (weeks run Sunday–Saturday). */
export function weekStartKey(key: string): string {
  return addDaysToKey(key, -dayOfWeek(key));
}

// ---------------------------------------------------------------------------
// Schedule

const timeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const paySchedulesSchema = z.object({
  /** Length of a pay period in days (14 = biweekly). */
  periodDays: z.number().int().min(7).max(31),
  /** Any date a pay period ends on; the others are periodDays apart. */
  anchorPeriodEnd: z.string().refine(isDayKey, 'Expected a date (YYYY-MM-DD)'),
  /** Payday (when payment is initiated) = period end + this many days. */
  paydayOffsetDays: z.number().int().min(0).max(14),
  /** Money arrives in accounts this many days after payday. */
  depositLagDays: z.number().int().min(0).max(7),
  /** Hours due: period end + offset (may be negative), at this time. */
  submissionDeadlineOffsetDays: z.number().int().min(-14).max(14),
  submissionDeadlineTime: timeOfDay,
  /** Run approved and sent: period end + offset, at this time. */
  approvalDeadlineOffsetDays: z.number().int().min(-14).max(14),
  approvalDeadlineTime: timeOfDay,
  /** Who gets the approved run's report (e.g. whoever cuts the checks). */
  reportRecipients: z.array(z.string().trim().email()).max(5),
});

export type PaySchedule = z.infer<typeof paySchedulesSchema>;

/**
 * TSP's schedule as of Dec 2026: two-week periods Sunday–Saturday (one ended
 * Sat Dec 5), hours due Saturday 3pm, payday Sunday, money arrives Monday.
 * Only a starting point: edited on the Work Log page's Pay Runs tab.
 */
export const DEFAULT_PAY_SCHEDULE: PaySchedule = {
  periodDays: 14,
  anchorPeriodEnd: '2026-12-05',
  paydayOffsetDays: 1,
  depositLagDays: 1,
  submissionDeadlineOffsetDays: 0,
  submissionDeadlineTime: '15:00',
  approvalDeadlineOffsetDays: 1,
  approvalDeadlineTime: '10:00',
  reportRecipients: [],
};

/** Stored JSON -> schedule; anything missing or invalid falls back to the default. */
export function parsePaySchedule(raw: string | null | undefined): PaySchedule {
  if (!raw) return DEFAULT_PAY_SCHEDULE;
  try {
    const merged = { ...DEFAULT_PAY_SCHEDULE, ...JSON.parse(raw) };
    const parsed = paySchedulesSchema.safeParse(merged);
    return parsed.success ? parsed.data : DEFAULT_PAY_SCHEDULE;
  } catch {
    return DEFAULT_PAY_SCHEDULE;
  }
}

export interface PayPeriod {
  start: string;
  end: string;
  /** When payment is initiated */
  payday: string;
  /** When it lands in accounts */
  arrives: string;
  submissionDeadline: { date: string; time: string };
  approvalDeadline: { date: string; time: string };
}

function mod(a: number, n: number) {
  return ((a % n) + n) % n;
}

/** The first period end on or after `day`. */
export function periodEndOnOrAfter(day: string, schedule: PaySchedule): string {
  const offset = mod(daysBetween(schedule.anchorPeriodEnd, day), schedule.periodDays);
  return offset === 0 ? day : addDaysToKey(day, schedule.periodDays - offset);
}

export function isPeriodEnd(day: string, schedule: PaySchedule): boolean {
  return periodEndOnOrAfter(day, schedule) === day;
}

export function periodEndingOn(end: string, schedule: PaySchedule): PayPeriod {
  const payday = addDaysToKey(end, schedule.paydayOffsetDays);
  return {
    start: addDaysToKey(end, -(schedule.periodDays - 1)),
    end,
    payday,
    arrives: addDaysToKey(payday, schedule.depositLagDays),
    submissionDeadline: {
      date: addDaysToKey(end, schedule.submissionDeadlineOffsetDays),
      time: schedule.submissionDeadlineTime,
    },
    approvalDeadline: {
      date: addDaysToKey(end, schedule.approvalDeadlineOffsetDays),
      time: schedule.approvalDeadlineTime,
    },
  };
}

/** The period that contains `day`. */
export function periodContaining(day: string, schedule: PaySchedule): PayPeriod {
  return periodEndingOn(periodEndOnOrAfter(day, schedule), schedule);
}

export function shiftPeriod(end: string, periods: number, schedule: PaySchedule): PayPeriod {
  return periodEndingOn(addDaysToKey(end, periods * schedule.periodDays), schedule);
}

/**
 * The period to offer for a new run: the one whose payday hasn't passed yet
 * (on payday itself, the period that just ended), and never one at or before
 * the latest existing run's period end. Periods skipped with no run have
 * their unpaid hours offered again as outstanding.
 */
export function suggestedRunPeriod(
  todayKey: string,
  latestRunPeriodEnd: string | null,
  schedule: PaySchedule
): PayPeriod {
  let end = periodEndOnOrAfter(addDaysToKey(todayKey, -schedule.paydayOffsetDays), schedule);
  if (latestRunPeriodEnd && end <= latestRunPeriodEnd) {
    end = periodEndOnOrAfter(addDaysToKey(latestRunPeriodEnd, 1), schedule);
  }
  return periodEndingOn(end, schedule);
}

// ---------------------------------------------------------------------------
// Statuses

export type LogPayStatus =
  | 'outstanding'
  | 'on_hold'
  | 'in_draft'
  | 'approved'
  | 'sent'
  | 'initiated'
  | 'paid'
  | 'issue';

export const LOG_PAY_STATUS_LABEL: Record<LogPayStatus, string> = {
  outstanding: 'Outstanding',
  on_hold: 'On hold',
  in_draft: 'In draft pay run',
  approved: 'Approved',
  sent: 'Submitted for payment',
  initiated: 'Payment initiated',
  paid: 'Paid',
  issue: 'Payment issue',
};

export interface LogPayInfo {
  payBatchId: number | null;
  payHoldNote?: string | null;
  batchStatus?: string | null;
  lineStatus?: string | null;
}

export function logPayStatus(info: LogPayInfo): LogPayStatus {
  if (info.payBatchId == null) return info.payHoldNote ? 'on_hold' : 'outstanding';
  if (info.batchStatus === 'draft') return 'in_draft';
  if (info.lineStatus === 'issue') return 'issue';
  if (info.lineStatus === 'paid' || info.batchStatus === 'paid') return 'paid';
  if (info.lineStatus === 'initiated' || info.batchStatus === 'initiated') return 'initiated';
  if (info.batchStatus === 'sent') return 'sent';
  return 'approved';
}

/** Entries in an approved (or later) run are locked; drafts stay editable. */
export function isPayLocked(info: { payBatchId?: number | null; batchStatus?: string | null }) {
  return info.payBatchId != null && info.batchStatus !== 'draft';
}

// ---------------------------------------------------------------------------
// Formatting and grouping

export function formatMinutesAsHours(minutes: number): string {
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** 90 -> "1.50" (what payroll usually wants). */
export function decimalHours(minutes: number): string {
  return (minutes / 60).toFixed(2);
}

export interface PayRunLog {
  id: number;
  userId: string;
  description: string;
  minutes: number;
  /** Eastern day key */
  workDate: string;
  createdAt: string | null;
  payBatchId: number | null;
  payHoldNote: string | null;
  enteredByName: string | null;
}

export interface PayRunPerson {
  userId: string;
  name: string;
  email: string | null;
  /** Newest work date first: backdated entries sit where they belong. */
  logs: PayRunLog[];
}

export function groupLogsByPerson(
  logs: PayRunLog[],
  people: Map<string, { name: string; email: string | null }>
): PayRunPerson[] {
  const byPerson = new Map<string, PayRunLog[]>();
  for (const log of logs) {
    const list = byPerson.get(log.userId) ?? [];
    list.push(log);
    byPerson.set(log.userId, list);
  }
  return [...byPerson.entries()]
    .map(([userId, list]) => ({
      userId,
      name: people.get(userId)?.name || 'Unknown user',
      email: people.get(userId)?.email ?? null,
      logs: [...list].sort((a, b) =>
        a.workDate === b.workDate ? b.id - a.id : a.workDate < b.workDate ? 1 : -1
      ),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Split minutes into hours worked inside the period and older (backlog) hours. */
export function splitMinutes(logs: { minutes: number; workDate: string }[], periodStart: string) {
  let period = 0;
  let backlog = 0;
  for (const log of logs) {
    if (log.workDate < periodStart) backlog += log.minutes;
    else period += log.minutes;
  }
  return { period, backlog, total: period + backlog };
}

function csvCell(value: string | number): string {
  const text = String(value);
  // Leading = + - @ make spreadsheets treat the cell as a formula.
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** One row per entry (oldest first), then one total row per person. */
export function buildPayRunCsv(people: PayRunPerson[], periodStart: string): string {
  const rows: (string | number)[][] = [
    ['Person', 'Email', 'Date worked', 'Hours', 'Earlier period', 'Description'],
  ];
  for (const person of people) {
    for (const log of [...person.logs].reverse()) {
      rows.push([
        person.name,
        person.email ?? '',
        log.workDate,
        decimalHours(log.minutes),
        log.workDate < periodStart ? 'yes' : '',
        log.description,
      ]);
    }
  }
  rows.push([]);
  rows.push(['Person', 'Email', 'Period hours', 'Earlier-period hours', 'Total hours', '']);
  for (const person of people) {
    const m = splitMinutes(person.logs, periodStart);
    rows.push([
      person.name,
      person.email ?? '',
      decimalHours(m.period),
      decimalHours(m.backlog),
      decimalHours(m.total),
      '',
    ]);
  }
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
