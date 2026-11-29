import { useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp, Info } from 'lucide-react';
import type { ReportingCompleteness } from '@/lib/reporting-completeness';

function fmtNum(n: number): string {
  return Math.round(n).toLocaleString();
}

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
  compact = false,
}: {
  completeness: ReportingCompleteness | null;
  showGroupCaveat: boolean;
  /** YYYY-MM-DD of the most recent collection with a group count, if known */
  latestGroupEntry?: string | null;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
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
            {!compact && (
              <p className="text-xs text-amber-800 mt-0.5">
                From the weekly monitor. Recent totals are low until these come in
                {completeness.estimatedOutstanding > 0 && (
                  <>
                    {' '}— at their usual size they&apos;d add about{' '}
                    <strong>{fmtNum(completeness.estimatedOutstanding)}</strong> sandwiches
                  </>
                )}
                {completeness.unestimatedLogs > 0 &&
                  ` (${completeness.unestimatedLogs} with no recent history to estimate from)`}
                .
              </p>
            )}
            <button
              type="button"
              onClick={() => setOpen((v) => !v)}
              className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-amber-800 hover:text-amber-950"
            >
              {open ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
              {open ? 'Hide' : 'Show'} missing locations
            </button>
            {open && (
              <ul className="mt-2 space-y-1.5 text-xs">
                {completeness.byWeek.map((w) => (
                  <li key={w.startStr}>
                    <span className="font-medium">Week of {fmtDay(w.startStr)}:</span>{' '}
                    {w.missing
                      .map((m) =>
                        m.estimate !== null && m.estimate > 0
                          ? `${m.location} (~${fmtNum(m.estimate)})`
                          : m.location
                      )
                      .join(', ')}
                  </li>
                ))}
              </ul>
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
            {hasMissing &&
              " The weekly monitor only tracks host locations, so group events aren't part of the estimate above."}
          </p>
        </div>
      )}
    </div>
  );
}
