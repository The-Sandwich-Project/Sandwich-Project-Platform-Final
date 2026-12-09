import {
  AlertTriangle,
  BadgeCheck,
  CheckCircle2,
  CircleDot,
  Clock,
  History,
  ListChecks,
  Send,
  XCircle,
} from 'lucide-react';
import {
  addDaysToKey,
  LOG_PAY_STATUS_LABEL,
  type LogPayStatus,
} from '@shared/work-log-pay';

/**
 * Day keys ('YYYY-MM-DD') formatted in UTC, so they never shift a day in the
 * browser's timezone.
 */
export function formatDayKey(
  key: string,
  options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' }
): string {
  return new Date(`${key}T00:00:00Z`).toLocaleDateString('en-US', {
    ...options,
    timeZone: 'UTC',
  });
}

/** 'Sun Dec 20' (with the year only when it isn't this year). */
export function formatShortDay(key: string, withWeekday = true): string {
  const sameYear = key.slice(0, 4) === String(new Date().getFullYear());
  return formatDayKey(key, {
    ...(withWeekday ? { weekday: 'short' as const } : {}),
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' as const }),
  });
}

/** 'Nov 22 – Dec 5, 2026'; both years when they differ ('Dec 20, 2026 – Jan 2, 2027'). */
export function formatPeriod(start: string, end: string): string {
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  const from = sameYear ? formatDayKey(start, { month: 'short', day: 'numeric' }) : formatDayKey(start);
  return `${from} – ${formatDayKey(end)}`;
}

export function formatWeekRange(weekStart: string): string {
  return formatPeriod(weekStart, addDaysToKey(weekStart, 6));
}

/** '15:00' -> '3:00pm' */
export function formatTimeOfDay(time: string): string {
  const [h, m] = time.split(':').map(Number);
  const suffix = h >= 12 ? 'pm' : 'am';
  return `${h % 12 || 12}:${String(m).padStart(2, '0')}${suffix}`;
}

// Color is never the only signal: every badge has an icon and words.
const STYLE: Record<LogPayStatus | 'earlier', { className: string; Icon: typeof CircleDot }> = {
  outstanding: { className: 'bg-blue-50 text-blue-800 border-blue-200', Icon: CircleDot },
  earlier: { className: 'bg-amber-50 text-amber-900 border-amber-300', Icon: History },
  on_hold: { className: 'bg-orange-50 text-orange-900 border-orange-300', Icon: AlertTriangle },
  in_draft: { className: 'bg-brand-tint text-brand-ink border-brand-light-blue/50', Icon: ListChecks },
  approved: { className: 'bg-white text-brand-primary border-brand-primary/40', Icon: BadgeCheck },
  sent: { className: 'bg-white text-brand-primary border-brand-primary/40', Icon: Send },
  initiated: { className: 'bg-teal-50 text-teal-800 border-teal-200', Icon: Clock },
  paid: { className: 'bg-green-50 text-green-800 border-green-200', Icon: CheckCircle2 },
  issue: { className: 'bg-red-50 text-red-800 border-red-300', Icon: XCircle },
};

export function PayStatusBadge({
  status,
  earlierPeriod = false,
  payPeriod,
  payday,
  paidOn,
  initiatedOn,
  holdNote,
}: {
  status: LogPayStatus;
  /** Outstanding and worked before the current pay period */
  earlierPeriod?: boolean;
  /** The pay period the entry's work date falls in (named on earlier-period entries) */
  payPeriod?: { start: string; end: string } | null;
  payday?: string | null;
  paidOn?: string | null;
  initiatedOn?: string | null;
  holdNote?: string | null;
}) {
  const key = status === 'outstanding' && earlierPeriod ? 'earlier' : status;
  const { className, Icon } = STYLE[key];
  let label: string = LOG_PAY_STATUS_LABEL[status];
  if (key === 'earlier') {
    label = payPeriod
      ? `Unpaid · ${formatPeriod(payPeriod.start, payPeriod.end)} pay period`
      : 'Unpaid · earlier pay period';
  }
  if ((status === 'approved' || status === 'sent') && payday) {
    label += ` · payday ${formatShortDay(payday)}`;
  }
  if (status === 'initiated' && initiatedOn) label = `Payment initiated ${formatShortDay(initiatedOn)}`;
  if (status === 'paid' && (paidOn || payday)) label = `Paid ${formatShortDay((paidOn || payday)!)}`;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-sm ${className}`}
      title={holdNote ? `On hold: ${holdNote}` : undefined}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {label}
      {status === 'on_hold' && holdNote ? `: ${holdNote}` : ''}
    </span>
  );
}
