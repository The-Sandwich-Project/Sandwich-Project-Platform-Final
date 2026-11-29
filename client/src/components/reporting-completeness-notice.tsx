import { AlertTriangle, Info } from 'lucide-react';
import type { ReportingCompleteness } from '@/lib/reporting-completeness';

function fmtDay(iso: string): string {
  return new Date(`${iso}T00:00:00`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
}

/**
 * Data-completeness caveats for a period that reaches up to today:
 * host logs the weekly monitor says haven't been entered yet, and group
 * event counts that are typically entered days after the event.
 */
export function ReportingCompletenessNotice({
  completeness,
  showGroupCaveat,
  latestGroupEntry,
  onCompareThrough,
}: {
  completeness: ReportingCompleteness | null;
  showGroupCaveat: boolean;
  /** YYYY-MM-DD of the most recent collection with a group count, if known */
  latestGroupEntry?: string | null;
  /** When given (and there's a fully logged date), offer to compare only through it */
  onCompareThrough?: () => void;
}) {
  const hasMissing = !!completeness && completeness.missingLogs > 0;

  if (!hasMissing && !showGroupCaveat) return null;

  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 space-y-2">
      {hasMissing && completeness && (
        <div className="flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0 text-amber-600" />
          <div className="min-w-0 flex-1">
            <p className="font-medium">
              {completeness.missingLogs} of {completeness.expectedLogs} expected host{' '}
              {completeness.expectedLogs === 1 ? 'log' : 'logs'} not entered yet
              {completeness.checkedFrom && completeness.checkedTo && (
                <span className="font-normal">
                  {' '}
                  (weeks of {fmtDay(completeness.checkedFrom)}
                  {completeness.checkedTo !== completeness.checkedFrom &&
                    ` – ${fmtDay(completeness.checkedTo)}`}
                  )
                </span>
              )}
            </p>
            <p className="text-xs text-amber-800 mt-0.5">
              From the weekly monitor. These weeks will look low until the logs are entered.
            </p>
            <ul className="mt-2 space-y-1 text-xs">
              {completeness.byWeek.map((w) => (
                <li key={w.startStr}>
                  <span className="font-medium">Week of {fmtDay(w.startStr)}:</span>{' '}
                  {w.missing.join(', ')}
                </li>
              ))}
            </ul>
            {onCompareThrough && completeness.completeThrough && (
              <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
                <span className="text-xs text-amber-800">
                  Every host&apos;s log is in through{' '}
                  <strong>{fmtDay(completeness.completeThrough)}</strong>.
                </span>
                <button
                  type="button"
                  onClick={onCompareThrough}
                  className="w-fit rounded-md border border-amber-300 bg-white px-2.5 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100"
                >
                  Compare through {fmtDay(completeness.completeThrough)} instead
                </button>
              </div>
            )}
          </div>
        </div>
      )}
      {showGroupCaveat && (
        <div className="flex items-start gap-2">
          <Info className="h-4 w-4 mt-0.5 shrink-0 text-amber-600" />
          <p className="text-xs text-amber-800">
            <strong className="font-medium">Group event counts may not be entered up to today yet.</strong>{' '}
            They&apos;re logged after each event, often days later, so recent group totals
            (and the overall total) can rise as they come in
            {latestGroupEntry && <> — the latest group count on file is from {fmtDay(latestGroupEntry)}</>}.
          </p>
        </div>
      )}
    </div>
  );
}
