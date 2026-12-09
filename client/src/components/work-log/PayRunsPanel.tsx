/**
 * Work Log > Payroll tab: review worked hours by period and finalize
 * hours-only timesheets for individual contractors.
 * Internally each approval is a "pay run" (server/routes/work-log-pay.ts).
 */
import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useAuth } from '@/hooks/useAuth';
import { useToast } from '@/hooks/use-toast';
import { apiRequest, queryClient } from '@/lib/queryClient';
import {
  addDaysToKey,
  buildPayRunCsv,
  DEFAULT_PAY_SCHEDULE,
  decimalHours,
  formatMinutesAsHours,
  shiftPeriod,
  splitMinutes,
  weekStartKey,
  type PayPeriod,
  type PayRunPerson,
  periodContaining,
} from '@shared/work-log-pay';
import {
  formatDayKey,
  formatPeriod,
  formatShortDay,
  PayStatusBadge,
} from './pay-status';

type Overview = {
  today: string;
  suggestedPeriod: PayPeriod;
  draftId: number | null;
  legacyDraftId: number | null;
  /** The selected person's entries not in any payroll yet (holds included) */
  unpaidLogs: PayRunPerson['logs'];
  people: PayPersonSummary[];
  canPrepare: boolean;
  canConfirm: boolean;
};

type PayPersonSummary = {
  userId: string;
  name: string;
  /** Not paid yet: not in payroll, being prepared, or approved awaiting payment */
  unpaidMinutes: number;
  /** Of those, approved and waiting for the payment to be recorded */
  awaitingPaymentMinutes: number;
  onHold: number;
  draftId: number | null;
};

type Run = {
  id: number;
  userId: string | null;
  personName?: string | null;
  periodStart: string;
  periodEnd: string;
  payday: string;
  fundsExpectedOn: string;
  status: 'draft' | 'approved' | 'sent' | 'initiated' | 'paid';
  isHistorical: boolean;
  note: string | null;
  createdAt: string;
  createdByName: string | null;
  approvedAt: string | null;
  approvedByName: string | null;
  sentAt: string | null;
  sentTo: string | null;
};

type RunListItem = Run & {
  entryCount: number;
  /** First and last work date of its entries (null when it has none) */
  workFrom: string | null;
  workTo: string | null;
  peopleCount: number;
  minutes: number;
  paidCount: number;
  issueCount: number;
  initiatedCount: number;
  undelivered: Undelivered[];
};

/** A recipient whose latest attempt at the current report failed. */
type Undelivered = { recipient: string; at: string; error: string | null };

type Line = {
  id: number;
  userId: string;
  personName: string;
  periodMinutes: number;
  backlogMinutes: number;
  entryCount: number;
  status: 'pending' | 'initiated' | 'paid' | 'issue';
  initiatedOn: string | null;
  paidOn: string | null;
  issueNote: string | null;
};

type PayEvent = {
  id: number;
  userId: string | null;
  action: string;
  effectiveOn: string | null;
  note: string | null;
  actorName: string | null;
  createdAt: string;
};

const EVENT_LABEL: Record<string, string> = {
  created: 'Started',
  approved: 'Hours approved',
  reopened: 'Reopened for changes',
  report_sent: 'Emailed to payer',
  report_failed: 'Email to payer FAILED',
  initiated: 'Payment initiated',
  paid: 'Paid',
  issue: 'Payment issue',
  reset: 'Payment record reset',
};

type RunDetail = {
  run: Run;
  people: PayRunPerson[];
  lines: Line[];
  events: PayEvent[];
  everyone: { userId: string; name: string }[];
  undelivered: Undelivered[];
};

const KEY = '/api/work-log-pay';

function invalidateAll() {
  queryClient.invalidateQueries({ queryKey: [KEY] });
  queryClient.invalidateQueries({ queryKey: ['/api/work-logs'] });
}

function formatInstant(value: string | null) {
  if (!value) return '';
  return new Date(value).toLocaleString('en-US', {
    timeZone: 'America/New_York',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function downloadCsv(filename: string, csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function parseEmails(value: string): string[] {
  return value
    .split(/[,;\s]+/)
    .map((e) => e.trim())
    .filter(Boolean);
}

export function PayRunsPanel({
  personId,
  onPickPerson,
}: {
  /** Whose payroll is shown (the page's "Viewing" dropdown); null = everyone. */
  personId: string | null;
  onPickPerson: (userId: string) => void;
}) {
  const [chosenEnd, setPeriodEnd] = useState<string | null>(null);
  const personQuery = personId ? `?userId=${encodeURIComponent(personId)}` : '';
  const overviewQuery = useQuery({
    queryKey: [KEY, 'overview', personId],
    queryFn: async () => (await apiRequest('GET', `${KEY}/overview${personQuery}`)) as Overview,
  });
  const runsQuery = useQuery({
    queryKey: [KEY, 'runs', personId],
    queryFn: async () =>
      ((await apiRequest('GET', `${KEY}/runs${personQuery}`)) as { runs: RunListItem[] }).runs,
  });

  const overview = overviewQuery.data;
  if (overviewQuery.isLoading) {
    return <div className="py-8 text-center text-gray-500">Loading payroll...</div>;
  }
  if (overviewQuery.error || !overview) {
    return (
      <div className="py-8 text-center text-red-600" role="alert">
        {(overviewQuery.error as Error)?.message || 'Could not load payroll'}
      </div>
    );
  }
  const period = shiftPeriod(chosenEnd ?? overview.suggestedPeriod.end, 0, DEFAULT_PAY_SCHEDULE);
  const pastRuns = (runsQuery.data ?? []).filter((r) => r.status !== 'draft');
  const personName = overview.people.find((p) => p.userId === personId)?.name;

  return (
    <div className="space-y-6">
      {overview.canPrepare && (
        <PeriodEntries
          period={period}
          personId={personId}
          onPickPerson={(id) => {
            setPeriodEnd(period.end);
            onPickPerson(id);
          }}
          onShift={(offset) => setPeriodEnd(shiftPeriod(period.end, offset, DEFAULT_PAY_SCHEDULE).end)}
        />
      )}

      {overview.canPrepare && !personId && (
        <PeopleSummary people={overview.people} onPick={onPickPerson} />
      )}

      {/* Payroll started before it went per person covers everyone: finish it here */}
      {overview.canPrepare && !personId && overview.legacyDraftId && (
        <DraftRun key={overview.legacyDraftId} runId={overview.legacyDraftId} />
      )}

      {overview.canPrepare &&
        personId &&
        (overview.draftId ? (
          <DraftRun key={overview.draftId} runId={overview.draftId} />
        ) : (
          <StartRun
            key={personId}
            overview={overview}
            personId={personId}
            period={period}
            personName={personName ?? 'this person'}
          />
        ))}

      <Card className="shadow-sm">
        <CardHeader className="pb-2">
          <CardTitle className="text-lg font-semibold text-gray-900">
            {personId && personName ? `Timesheet history · ${personName}` : 'Timesheet history'}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {runsQuery.isLoading && <div className="text-gray-500">Loading...</div>}
          {runsQuery.isError && <p role="alert" className="text-sm text-red-700">{runsQuery.error.message}</p>}
          {runsQuery.isSuccess && pastRuns.length === 0 && (
            <div className="py-4 text-gray-500">No finalized timesheets yet.</div>
          )}
          <Accordion type="multiple">
            {pastRuns.map((run) => (
              <AccordionItem key={run.id} value={String(run.id)}>
                <AccordionTrigger className="gap-3 text-left hover:no-underline">
                  <span className="flex flex-1 flex-wrap items-center justify-between gap-2 pr-2">
                    <span>
                      {!personId && run.personName && (
                        <span className="font-medium">{run.personName} · </span>
                      )}
                      <span className="font-medium">
                        {run.isHistorical
                          ? run.workFrom && run.workTo
                            ? `Paid before the app (work from ${formatPeriod(run.workFrom, run.workTo)})`
                            : 'Paid before the app'
                          : formatPeriod(run.periodStart, run.periodEnd)}
                      </span>
                      <span className="text-gray-600">
                        {' '}
                        · {run.isHistorical ? 'paid' : 'payday'} {formatShortDay(run.payday)}
                      </span>
                    </span>
                    <span className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="text-gray-700">
                        {!run.userId &&
                          `${run.peopleCount} ${run.peopleCount === 1 ? 'person' : 'people'} · `}
                        {decimalHours(run.minutes)} h
                      </span>
                      <RunStatusBadge run={run} />
                    </span>
                  </span>
                </AccordionTrigger>
                <AccordionContent>
                  <RunDetailView runId={run.id} overview={overview} />
                </AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
        </CardContent>
      </Card>

    </div>
  );
}

function PeriodEntries({
  period,
  personId,
  onPickPerson,
  onShift,
}: {
  period: PayPeriod;
  personId: string | null;
  onPickPerson: (id: string) => void;
  onShift: (offset: number) => void;
}) {
  const query = useQuery({
    queryKey: [KEY, 'period-entries', period.end, personId],
    queryFn: async () => {
      const params = new URLSearchParams({ end: period.end });
      if (personId) params.set('userId', personId);
      return (await apiRequest('GET', `${KEY}/period-entries?${params}`)) as { people: PayRunPerson[] };
    },
  });
  const people = query.data?.people ?? [];
  const total = people.reduce((sum, person) => sum + person.logs.reduce((m, log) => m + log.minutes, 0), 0);

  return (
    <Card className="shadow-sm">
      <CardHeader className="pb-2">
        <CardTitle className="text-lg">Pay period</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" size="sm" aria-label="Previous pay period" onClick={() => onShift(-1)}>←</Button>
          <span className="font-medium" aria-live="polite">{formatPeriod(period.start, period.end)}</span>
          <Button variant="outline" size="sm" aria-label="Next pay period" onClick={() => onShift(1)}>→</Button>
          {query.isSuccess && <span className="text-sm text-gray-700">{decimalHours(total)} h logged</span>}
        </div>
        <p className="text-sm text-gray-600">Weeks end Friday. Hours are due Saturday afternoon.</p>
        {query.isPending && <p className="text-sm text-gray-600">Loading work logs…</p>}
        {query.isError && <p role="alert" className="text-sm text-red-700">{query.error.message}</p>}
        {query.isSuccess && !people.length && <p className="text-sm text-gray-600">No hours logged in this pay period.</p>}
        {people.map((person) => (
          <section key={person.userId} className="space-y-2 border-t pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold">{person.name} · {decimalHours(person.logs.reduce((m, log) => m + log.minutes, 0))} h</h3>
              {!personId && (
                <Button size="sm" variant="outline" onClick={() => onPickPerson(person.userId)}>
                  Open payroll
                </Button>
              )}
            </div>
            {[period.start, addDaysToKey(period.start, 7)].map((start) => {
              const logs = person.logs.filter((log) => weekStartKey(log.workDate) === start);
              return (
                <div key={start} className="rounded border p-2 text-sm">
                  <h4 className="font-medium">
                    {formatPeriod(start, addDaysToKey(start, 6))} · {decimalHours(logs.reduce((m, log) => m + log.minutes, 0))} h
                  </h4>
                  <ul className="divide-y">
                    {logs.map((log) => (
                      <li key={log.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2">
                        <span>{formatShortDay(log.workDate)}</span>
                        <span>{formatMinutesAsHours(log.minutes)}</span>
                        <PayStatusBadge status={log.status ?? 'outstanding'} holdNote={log.payHoldNote} />
                        <span className="basis-full break-words">{log.description}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </section>
        ))}
      </CardContent>
    </Card>
  );
}

/** "Everyone": who has hours waiting, so payroll can go person by person. */
function PeopleSummary({
  people,
  onPick,
}: {
  people: PayPersonSummary[];
  onPick: (userId: string) => void;
}) {
  return (
    <Card className="shadow-sm">
      <CardHeader className="pb-2">
        <CardTitle className="text-lg font-semibold text-gray-900">Hours waiting to be paid</CardTitle>
      </CardHeader>
      <CardContent>
        {people.length === 0 ? (
          <div className="py-4 text-gray-500">Everyone's hours are paid.</div>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-gray-600 border-b">
                <th className="py-1 pr-2 font-medium">Person</th>
                <th className="py-1 px-2 font-medium text-right">Not paid yet</th>
                  <th className="py-1 pl-2 font-medium"><span className="sr-only">Action</span></th>
              </tr>
            </thead>
            <tbody>
              {people.map((p) => (
                <tr key={p.userId} className="border-b border-gray-100">
                  <td className="py-2 pr-2 font-medium text-gray-900">{p.name}</td>
                  <td className="py-2 px-2 text-right tabular-nums">
                    {decimalHours(p.unpaidMinutes)} h
                    {p.awaitingPaymentMinutes > 0 && (
                      <span className="text-gray-600">
                        {' '}
                        ({decimalHours(p.awaitingPaymentMinutes)} approved, awaiting payment)
                      </span>
                    )}
                    {p.onHold > 0 && <span className="text-amber-800"> · {p.onHold} on hold</span>}
                  </td>
                  <td className="py-2 pl-2 text-right">
                    <Button size="sm" variant={p.draftId ? 'default' : 'outline'} onClick={() => onPick(p.userId)}>
                      {p.draftId ? 'Continue' : 'Open'}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </CardContent>
    </Card>
  );
}

function RunStatusBadge({ run }: { run: RunListItem }) {
  const failed = !run.isHistorical && (run.undelivered?.length ?? 0) > 0;
  return (
    <>
      {failed && (
        <span className="inline-flex items-center gap-1 rounded-full border border-red-300 bg-red-50 px-2 py-0.5 text-sm text-red-800">
          ⚠ Report not delivered
        </span>
      )}
      {run.status === 'paid' ? (
        <PayStatusBadge status="paid" paidOn={run.isHistorical ? run.payday : null} />
      ) : run.issueCount > 0 ? (
        <PayStatusBadge status="issue" />
      ) : (
        <PayStatusBadge status={run.status === 'draft' ? 'in_draft' : run.status} />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------

function StartRun({
  overview,
  personId,
  personName,
  period,
}: {
  overview: Overview;
  personId: string;
  personName: string;
  period: PayPeriod;
}) {
  const { toast } = useToast();

  const start = useMutation({
    mutationFn: async (body: object) => apiRequest('POST', `${KEY}/runs`, body),
    onSuccess: () => invalidateAll(),
    onError: (err: any) =>
      toast({ title: 'Could not start payroll', description: err?.message, variant: 'destructive' }),
  });

  return (
    <Card className="shadow-sm">
      <CardHeader className="pb-2">
        <CardTitle className="text-lg font-semibold text-gray-900">Payroll for {personName}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <UnpaidPreview
          logs={overview.unpaidLogs}
          period={period}
          personId={personId}
          personName={personName}
          today={overview.today}
        />
        <p className="text-sm text-gray-600">
          Preparing payroll checks every entry above worked on or before{' '}
          {formatDayKey(period.end)}, except those on hold. You can uncheck anything that shouldn't be paid yet, then
          finalize the timesheet. Selected entries are marked paid when you finalize.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            className="bg-brand-orange hover:bg-brand-orange-dark text-white"
            disabled={start.isPending || !overview.unpaidLogs.some((log) => !log.payHoldNote && log.workDate <= period.end)}
            onClick={() => start.mutate({ kind: 'regular', userId: personId, periodEnd: period.end })}
          >
            {start.isPending ? 'Starting...' : `Prepare payroll for ${formatPeriod(period.start, period.end)}`}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * The person's hours not in payroll yet: what payroll for the chosen period
 * would include. "Mark already paid" turns the list into checkboxes for
 * hours paid before the app tracked it: check them, give the date they were
 * paid, done. Repeat for hours paid on another date.
 */
function UnpaidPreview({
  logs,
  period,
  personId,
  personName,
  today,
}: {
  logs: PayRunPerson['logs'];
  period: PayPeriod;
  personId: string;
  personName: string;
  today: string;
}) {
  const { toast } = useToast();
  const [marking, setMarking] = useState(false);
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [paidOn, setPaidOn] = useState('');
  // The request uses a snapshot of what was checked and the date at the
  // click, so a retry or the confirmation can't pick up later edits.
  const markPaid = useMutation({
    mutationFn: async (body: { userId: string; entryIds: number[]; paidOn: string }) =>
      (await apiRequest('POST', `${KEY}/mark-paid`, body)) as { marked: number; skipped: number },
    onSuccess: (result, body) => {
      toast({
        title: `${result.marked} ${result.marked === 1 ? 'entry' : 'entries'} marked paid on ${formatShortDay(body.paidOn)}`,
        description: result.skipped
          ? `${result.skipped} couldn't be marked (already in payroll).`
          : 'Undo it under Approved payroll if that was a mistake.',
      });
      setChecked(new Set());
      invalidateAll();
    },
    onError: (err: any) =>
      toast({ title: 'Could not mark them paid', description: err?.message, variant: 'destructive' }),
  });

  if (logs.length === 0) {
    return (
      <div className="rounded border border-gray-200 bg-gray-50 p-3 text-sm text-gray-700">
        {personName} has no hours waiting to go into payroll. (Hours already approved and
        waiting for payment are in Timesheet history below.)
      </div>
    );
  }
  const onHold = logs.filter((l) => l.payHoldNote);
  const afterPeriod = logs.filter((l) => !l.payHoldNote && l.workDate > period.end);
  const included = logs.filter((l) => !l.payHoldNote && l.workDate <= period.end);
  const split = splitMinutes(included, period.start);
  const sum = (ls: typeof logs) => ls.reduce((t, l) => t + l.minutes, 0);
  const checkedLogs = logs.filter((l) => checked.has(l.id));
  const toggle = (id: number, on: boolean) =>
    setChecked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="text-sm text-gray-900">
          <span className="font-semibold">{decimalHours(sum(logs))} h not in payroll yet</span> across{' '}
          {logs.length} {logs.length === 1 ? 'entry' : 'entries'}.{' '}
          {!marking && (
            <span className="text-gray-700">
              This payroll would include {decimalHours(split.total)} h ({decimalHours(split.period)} h in
              this period, {decimalHours(split.backlog)} h from earlier periods)
              {afterPeriod.length > 0 && `; ${decimalHours(sum(afterPeriod))} h worked after ${formatShortDay(period.end)} waits for the next one`}
              {onHold.length > 0 && `; ${onHold.length} on hold`}.
            </span>
          )}
        </div>
        <Button
          size="sm"
          variant={marking ? 'default' : 'outline'}
          onClick={() => {
            setMarking((m) => !m);
            setChecked(new Set());
          }}
        >
          {marking ? 'Done marking paid' : 'Mark already paid…'}
        </Button>
      </div>

      {marking && (
        <div className="rounded border border-brand-light-blue bg-blue-50 p-3 space-y-2 text-sm text-gray-900">
          <div>
            Check the entries {personName} was already paid for before the app tracked payroll,
            enter the date they were paid, and click Mark paid. Paid on different dates? Do one
            date at a time.
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={markPaid.isPending}
              onClick={() => setChecked(new Set(logs.map((l) => l.id)))}
            >
              Check all
            </Button>
            <Button size="sm" variant="outline" disabled={markPaid.isPending} onClick={() => setChecked(new Set())}>
              Clear
            </Button>
            <label className="text-sm font-medium text-gray-700">
              Paid on
              <Input
                type="date"
                max={today}
                value={paidOn}
                disabled={markPaid.isPending}
                onChange={(e) => setPaidOn(e.target.value)}
              />
            </label>
            <Button
              size="sm"
              className="bg-brand-orange hover:bg-brand-orange-dark text-white"
              disabled={checkedLogs.length === 0 || !paidOn || paidOn > today || markPaid.isPending}
              onClick={() =>
                markPaid.mutate({ userId: personId, entryIds: [...checked], paidOn })
              }
            >
              {markPaid.isPending
                ? 'Saving...'
                : checkedLogs.length
                  ? `Mark ${checkedLogs.length} paid (${decimalHours(sum(checkedLogs))} h)${paidOn ? ` on ${formatShortDay(paidOn)}` : ''}`
                  : 'Mark paid'}
            </Button>
          </div>
        </div>
      )}

      <ul className="max-h-96 overflow-y-auto divide-y divide-gray-100 rounded border border-gray-200">
        {logs.map((log) => (
          <li key={log.id} className="px-3 py-2 flex items-start gap-3 text-sm">
            {marking && (
              <Checkbox
                className="mt-1"
                checked={checked.has(log.id)}
                disabled={markPaid.isPending}
                aria-label={`Already paid: ${formatShortDay(log.workDate)}, ${formatMinutesAsHours(log.minutes)}, ${log.description.slice(0, 80)}`}
                onCheckedChange={(on) => toggle(log.id, on === true)}
              />
            )}
            <div className="flex-1 min-w-0 flex flex-wrap items-start gap-2">
              <span className="font-medium text-gray-900 whitespace-nowrap">{formatShortDay(log.workDate)}</span>
              <span className="text-brand-orange font-medium">{formatMinutesAsHours(log.minutes)}</span>
              {log.payHoldNote ? (
                <PayStatusBadge status="on_hold" holdNote={log.payHoldNote} />
              ) : marking ? null : log.workDate > period.end ? (
                <span className="text-gray-600">· after this period</span>
              ) : log.workDate < period.start ? (
                <PayStatusBadge
                  status="outstanding"
                  earlierPeriod
                  payPeriod={periodContaining(log.workDate, DEFAULT_PAY_SCHEDULE)}
                />
              ) : null}
              {log.enteredByName && <span className="text-gray-600">· entered by {log.enteredByName}</span>}
              <span className="basis-full text-gray-800 break-words">{log.description}</span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Draft editor

type Filter = 'all' | 'selected' | 'unselected' | 'earlier' | 'on_hold';
const FILTERS: [Filter, string][] = [
  ['all', 'All entries'],
  ['selected', 'Selected'],
  ['unselected', 'Not selected'],
  ['earlier', 'Earlier-period outstanding'],
  ['on_hold', 'On hold'],
];

function DraftRun({ runId }: { runId: number }) {
  const { toast } = useToast();
  const { user } = useAuth();
  const query = useQuery({
    queryKey: [KEY, 'run', runId],
    queryFn: async () => (await apiRequest('GET', `${KEY}/runs/${runId}`)) as RunDetail,
    // Hours can change on the Work Log tab (or another device): payroll must
    // review what the server will approve, never a cached copy.
    staleTime: 0,
    refetchOnMount: 'always',
  });
  const [filter, setFilter] = useState<Filter>('all');
  const [open, setOpen] = useState<string[]>([]);
  const [approveOpen, setApproveOpen] = useState(false);
  const [holdFor, setHoldFor] = useState<number | null>(null);

  const change = useMutation({
    mutationFn: async (body: { add?: number[]; remove?: number[] }) =>
      apiRequest('PATCH', `${KEY}/runs/${runId}/entries`, body),
    onSuccess: () => invalidateAll(),
    onError: (err: any) =>
      toast({ title: 'Could not update payroll', description: err?.message, variant: 'destructive' }),
  });
  const hold = useMutation({
    mutationFn: async ({ logId, note }: { logId: number; note: string | null }) =>
      apiRequest('POST', `${KEY}/entries/${logId}/hold`, { note }),
    onSuccess: () => {
      setHoldFor(null);
      invalidateAll();
    },
    onError: (err: any) =>
      toast({ title: 'Could not update the entry', description: err?.message, variant: 'destructive' }),
  });
  const discard = useMutation({
    mutationFn: async () => apiRequest('DELETE', `${KEY}/runs/${runId}`),
    onSuccess: () => invalidateAll(),
  });

  // While an entry change is saving, or totals are reloading after one, the
  // screen may not match the server: don't let anyone approve from it.
  // A failed refetch keeps the old data on screen: treat that as stale too.
  const syncing = change.isPending || hold.isPending || query.isFetching || query.isError;

  const data = query.data;
  const people = useMemo(() => {
    if (!data) return [];
    const withLogs = new Set(data.people.map((p) => p.userId));
    const empty: PayRunPerson[] = data.run.isHistorical
      ? []
      : data.everyone
          .filter((p) => !withLogs.has(p.userId))
          .map((p) => ({ userId: p.userId, name: p.name, email: null, logs: [] }));
    return [...data.people, ...empty].sort((a, b) => a.name.localeCompare(b.name));
  }, [data]);

  if (query.isLoading || !data) return <div className="text-gray-500">Loading payroll...</div>;
  const { run } = data;
  // Per-person runs: whose payroll this is
  const who = run.userId ? data.everyone.find((p) => p.userId === run.userId)?.name ?? null : null;
  const isSelected = (log: { payBatchId: number | null }) => log.payBatchId === run.id;
  const isEarlier = (log: { workDate: string }) => !run.isHistorical && log.workDate < run.periodStart;
  const eligible = (log: { payHoldNote: string | null }) => !log.payHoldNote;

  const allLogs = people.flatMap((p) => p.logs);
  const selected = allLogs.filter(isSelected);
  const selectedSplit = splitMinutes(selected, run.periodStart);
  const selectedPeople = new Set(selected.map((l) => l.userId)).size;
  const includesOwn = selected.some((l) => l.userId === (user as any)?.id);

  const visible = (log: PayRunPerson['logs'][number]) => {
    switch (filter) {
      case 'selected':
        return isSelected(log);
      case 'unselected':
        return !isSelected(log) && eligible(log);
      case 'earlier':
        return isEarlier(log) && eligible(log);
      case 'on_hold':
        return !!log.payHoldNote;
      default:
        return true;
    }
  };

  const select = (logs: PayRunPerson['logs'], on: boolean) => {
    const ids = logs.filter((l) => eligible(l) && isSelected(l) !== on).map((l) => l.id);
    if (ids.length) change.mutate(on ? { add: ids } : { remove: ids });
  };
  /** Select exactly `keep` out of `logs`: add what's missing, remove the rest. */
  const selectOnly = (logs: PayRunPerson['logs'], keep: (l: PayRunPerson['logs'][number]) => boolean) => {
    const add = logs.filter((l) => eligible(l) && keep(l) && !isSelected(l)).map((l) => l.id);
    const remove = logs.filter((l) => isSelected(l) && !keep(l)).map((l) => l.id);
    if (add.length || remove.length) change.mutate({ add, remove });
  };

  return (
    <Card className="shadow-sm border-brand-light-blue/50">
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="text-lg font-semibold text-gray-900">
              {run.isHistorical
                ? `${who ? `${who}: ` : ''}marking hours through ${formatDayKey(run.periodEnd)} as paid ${formatShortDay(run.payday)}`
                : `Payroll in progress${who ? ` for ${who}` : ''}: ${formatPeriod(run.periodStart, run.periodEnd)}`}
            </CardTitle>
            <div className="text-sm text-gray-600 mt-1">
              {run.isHistorical
                ? 'Check every entry that was already paid on that date; leave the exceptions unchecked.'
                : `Payday ${formatShortDay(run.payday)} · funds expected ${formatShortDay(run.fundsExpectedOn)} · started ${formatInstant(run.createdAt)}${run.createdByName ? ` by ${run.createdByName}` : ''}`}
            </div>
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="text-gray-500 hover:text-red-600"
            disabled={discard.isPending}
            onClick={() => {
              if (window.confirm('Start over? Nothing is approved, and the hours go back to unpaid.')) discard.mutate();
            }}
          >
            Start over
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter entries">
          {FILTERS.filter(([f]) => !(run.isHistorical && f === 'earlier')).map(([f, label]) => (
            <Button
              key={f}
              size="sm"
              variant={filter === f ? 'default' : 'outline'}
              onClick={() => setFilter(f)}
              aria-pressed={filter === f}
            >
              {label}
            </Button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-gray-700">Everyone, all eligible entries (not just what's shown):</span>
          <Button size="sm" variant="outline" disabled={change.isPending} onClick={() => select(allLogs, true)}>
            Select all
          </Button>
          <Button size="sm" variant="outline" disabled={change.isPending} onClick={() => select(allLogs, false)}>
            Clear all
          </Button>
          <span className="mx-1 text-gray-300">|</span>
          <Button size="sm" variant="outline" onClick={() => setOpen(people.map((p) => p.userId))}>
            Expand all
          </Button>
          <Button size="sm" variant="outline" onClick={() => setOpen([])}>
            Collapse all
          </Button>
        </div>

        {people.length === 0 && (
          <div className="py-6 text-center text-gray-500">No outstanding entries.</div>
        )}

        <Accordion type="multiple" value={open} onValueChange={setOpen}>
          {people.map((person) => {
            const personSelected = person.logs.filter(isSelected);
            const sel = splitMinutes(personSelected, run.periodStart);
            const outstanding = person.logs.filter(eligible);
            const earlier = outstanding.filter(isEarlier);
            const earlierMinutes = earlier.reduce((s, l) => s + l.minutes, 0);
            const shown = person.logs.filter(visible);
            return (
              <AccordionItem key={person.userId} value={person.userId}>
                <AccordionTrigger className="gap-3 text-left hover:no-underline">
                  <span className="flex flex-1 flex-wrap items-center justify-between gap-2 pr-2">
                    <span className="font-medium text-gray-900">{person.name}</span>
                    <span className="text-sm text-gray-700">
                      {person.logs.length === 0
                        ? 'No outstanding hours'
                        : `${decimalHours(sel.total)} h selected of ${decimalHours(outstanding.reduce((s, l) => s + l.minutes, 0))} h`}
                    </span>
                  </span>
                </AccordionTrigger>
                <AccordionContent className="space-y-3">
                  {earlier.length > 0 && (
                    <button
                      type="button"
                      className="text-sm text-amber-900 bg-amber-50 border border-amber-300 rounded px-2 py-1 hover:bg-amber-100"
                      onClick={() => setFilter('earlier')}
                    >
                      {decimalHours(earlierMinutes)} outstanding hours from earlier pay periods across{' '}
                      {earlier.length} {earlier.length === 1 ? 'entry' : 'entries'}: show only these
                    </button>
                  )}
                  {person.logs.length > 0 && (
                    <div className="flex flex-wrap gap-2 text-sm">
                      <Button size="sm" variant="outline" disabled={change.isPending} onClick={() => select(person.logs, true)}>
                        Select all for {person.name.split(' ')[0]}
                      </Button>
                      {!run.isHistorical && (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={change.isPending}
                            onClick={() => selectOnly(person.logs, (l) => !isEarlier(l))}
                          >
                            This period only
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={change.isPending}
                            onClick={() => selectOnly(person.logs, isEarlier)}
                          >
                            Earlier periods only
                          </Button>
                        </>
                      )}
                      <Button size="sm" variant="outline" disabled={change.isPending} onClick={() => select(person.logs, false)}>
                        Clear
                      </Button>
                    </div>
                  )}
                  {shown.length === 0 && person.logs.length > 0 && (
                    <div className="text-sm text-gray-500">No entries match this filter.</div>
                  )}
                  <ul className="divide-y divide-gray-100">
                    {shown.map((log) => {
                      const checked = isSelected(log);
                      const addedLate =
                        !run.isHistorical && log.createdAt && log.createdAt > run.createdAt;
                      return (
                        <li key={log.id} className="py-2 flex items-start gap-3">
                          <Checkbox
                            className="mt-1"
                            checked={checked}
                            disabled={!eligible(log) || change.isPending}
                            aria-label={`Include ${formatDayKey(log.workDate)} entry`}
                            onCheckedChange={(on) => change.mutate(on ? { add: [log.id] } : { remove: [log.id] })}
                          />
                          <div className="flex-1 min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2 text-sm">
                              <span className="font-medium text-gray-900 whitespace-nowrap">
                                {formatShortDay(log.workDate)}
                              </span>
                              <span className="text-brand-orange font-medium">
                                {formatMinutesAsHours(log.minutes)}
                              </span>
                              {log.payHoldNote ? (
                                <PayStatusBadge status="on_hold" holdNote={log.payHoldNote} />
                              ) : checked ? (
                                <PayStatusBadge status="in_draft" />
                              ) : (
                                <PayStatusBadge
                                  status="outstanding"
                                  earlierPeriod={isEarlier(log)}
                                  payPeriod={periodContaining(log.workDate, DEFAULT_PAY_SCHEDULE)}
                                />
                              )}
                              {checked && isEarlier(log) && (() => {
                                // In this payroll: just say which pay period it's from
                                const p = periodContaining(log.workDate, DEFAULT_PAY_SCHEDULE);
                                return (
                                  <span className="text-sm text-amber-900">
                                    · from the {formatPeriod(p.start, p.end)} pay period
                                  </span>
                                );
                              })()}
                              {addedLate && (
                                <span className="text-sm text-gray-600">· added after this draft started</span>
                              )}
                              {log.enteredByName && (
                                <span className="text-sm text-gray-600">· entered by {log.enteredByName}</span>
                              )}
                            </div>
                            <div className="text-sm text-gray-800 break-words">{log.description}</div>
                          </div>
                          {/* Actions, styled as buttons so they don't read as a status */}
                          {log.payHoldNote ? (
                            <Button
                              size="sm"
                              variant="outline"
                              className="shrink-0"
                              disabled={hold.isPending}
                              onClick={() => hold.mutate({ logId: log.id, note: null })}
                            >
                              Clear hold
                            </Button>
                          ) : (
                            <Button
                              size="sm"
                              variant="outline"
                              className="shrink-0 text-gray-600"
                              title="Keep this entry out of payroll until a question about it is answered"
                              onClick={() => setHoldFor(log.id)}
                            >
                              Put on hold…
                            </Button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </AccordionContent>
              </AccordionItem>
            );
          })}
        </Accordion>

        <div className="sticky bottom-0 bg-white border-t border-gray-200 pt-3 flex flex-wrap items-center justify-between gap-3">
          <div className="text-sm text-gray-800">
            <span className="font-semibold">{decimalHours(selectedSplit.total)} h selected</span> for{' '}
            {selectedPeople} {selectedPeople === 1 ? 'person' : 'people'}
            {!run.isHistorical &&
              ` (${decimalHours(selectedSplit.period)} h this period, ${decimalHours(selectedSplit.backlog)} h earlier periods)`}
          </div>
          <Button
            className="bg-brand-orange hover:bg-brand-orange-dark text-white"
            disabled={selected.length === 0 || syncing}
            onClick={() => setApproveOpen(true)}
          >
            {query.isError ? 'Reload to approve' : syncing ? 'Updating…' : run.isHistorical ? 'Record as paid…' : 'Finalize timesheet…'}
          </Button>
        </div>
      </CardContent>

      {approveOpen && (
        <ApproveDialog
          detail={data}
          includesOwn={includesOwn}
          selectedMinutes={selectedSplit.total}
          selectedPeople={selectedPeople}
          syncing={syncing}
          onClose={() => setApproveOpen(false)}
        />
      )}
      {holdFor !== null && (
        <HoldDialog
          pending={hold.isPending}
          onClose={() => setHoldFor(null)}
          onSave={(note) => hold.mutate({ logId: holdFor, note })}
        />
      )}
    </Card>
  );
}

function HoldDialog({
  pending,
  onClose,
  onSave,
}: {
  pending: boolean;
  onClose: () => void;
  onSave: (note: string) => void;
}) {
  const [note, setNote] = useState('');
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Put this entry on hold</DialogTitle>
          <DialogDescription>
            It stays unpaid and out of payroll until you clear the hold. The person sees the
            note on their own log.
          </DialogDescription>
        </DialogHeader>
        <Textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="What needs clarifying?"
          rows={3}
        />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!note.trim() || pending} onClick={() => onSave(note.trim())}>
            Put on hold
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ApproveDialog({
  detail,
  includesOwn,
  selectedMinutes,
  selectedPeople,
  syncing,
  onClose,
}: {
  detail: RunDetail;
  includesOwn: boolean;
  selectedMinutes: number;
  selectedPeople: number;
  /** The draft is refreshing; its totals may be about to change. */
  syncing: boolean;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const { run } = detail;
  const [note, setNote] = useState('');
  const [sendTo, setSendTo] = useState('');
  const approve = useMutation({
    mutationFn: async () =>
      (await apiRequest('POST', `${KEY}/runs/${run.id}/approve`, {
        note: note.trim() || undefined,
        sendTo: run.isHistorical ? [] : parseEmails(sendTo),
        markPaid: true,
      })) as { sent: { success: boolean; error?: string } | null },
    onSuccess: (result) => {
      onClose();
      invalidateAll();
      if (result.sent && !result.sent.success) {
        toast({
          title: 'Approved, but the report was not delivered',
          description: `${result.sent.error ?? ''} Open it in Timesheet history and use "Retry delivery".`,
          variant: 'destructive',
        });
      } else {
        toast({
          title: run.isHistorical ? 'Recorded as paid' : 'Timesheet finalized and marked paid',
          description: result.sent?.success ? `Sent to ${sendTo}.` : undefined,
        });
      }
    },
    onError: (err: any) =>
      toast({ title: 'Could not approve', description: err?.message, variant: 'destructive' }),
  });
  const emails = parseEmails(sendTo);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{run.isHistorical ? 'Record these as paid?' : 'Finalize this timesheet?'}</DialogTitle>
          <DialogDescription>
            {decimalHours(selectedMinutes)} hours for {selectedPeople}{' '}
            {selectedPeople === 1 ? 'person' : 'people'}.{' '}
            {run.isHistorical
              ? `They'll show as paid on ${formatShortDay(run.payday)} and be locked.`
              : 'The selected entries will be marked paid. You can download the hours-only CSV from payroll history.'}
          </DialogDescription>
        </DialogHeader>
        {includesOwn && !run.isHistorical && (
          <div className="text-sm rounded border border-amber-300 bg-amber-50 text-amber-900 p-2" role="note">
            This includes your own hours. That's allowed; the run's history will note it.
          </div>
        )}
        <label className="block text-sm font-medium text-gray-700">
          Note (optional, included in the report)
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} />
        </label>
        {!run.isHistorical && (
          <label className="block text-sm font-medium text-gray-700">
            Email the report to (leave blank to send later)
            <Input
              value={sendTo}
              onChange={(e) => setSendTo(e.target.value)}
              placeholder="name@example.org"
            />
          </label>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            className="bg-brand-orange hover:bg-brand-orange-dark text-white"
            disabled={approve.isPending || syncing}
            onClick={() => approve.mutate()}
          >
            {approve.isPending
              ? 'Working...'
              : run.isHistorical
                ? 'Record as paid'
                : emails.length
                  ? 'Finalize & email'
                  : 'Finalize and mark paid'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Approved runs

function RunDetailView({ runId, overview }: { runId: number; overview: Overview }) {
  const { toast } = useToast();
  const query = useQuery({
    queryKey: [KEY, 'run', runId],
    queryFn: async () => (await apiRequest('GET', `${KEY}/runs/${runId}`)) as RunDetail,
  });
  const [sendTo, setSendTo] = useState<string | null>(null);
  const [actualDate, setActualDate] = useState<string | null>(null);
  const [source, setSource] = useState('');
  const [issueFor, setIssueFor] = useState<Line | null>(null);
  const [showHistory, setShowHistory] = useState(false);

  const send = useMutation({
    mutationFn: async (body: { to: string[]; resend?: boolean }) =>
      apiRequest('POST', `${KEY}/runs/${runId}/send`, body),
    onSuccess: () => {
      invalidateAll();
      toast({ title: 'Report delivered' });
    },
    onError: (err: any) => {
      invalidateAll(); // the failed attempt is now on the run
      toast({ title: 'Report not delivered', description: err?.message, variant: 'destructive' });
    },
  });
  const reopen = useMutation({
    mutationFn: async () => apiRequest('POST', `${KEY}/runs/${runId}/reopen`),
    onSuccess: () => invalidateAll(),
    onError: (err: any) =>
      toast({ title: 'Could not reopen', description: err?.message, variant: 'destructive' }),
  });
  // Hours marked paid before the app: undo puts them back to not paid
  const undoPaid = useMutation({
    mutationFn: async () => apiRequest('DELETE', `${KEY}/runs/${runId}`),
    onSuccess: () => {
      invalidateAll();
      toast({ title: 'Undone: those hours are back to not paid' });
    },
    onError: (err: any) =>
      toast({ title: 'Could not undo', description: err?.message, variant: 'destructive' }),
  });
  // An approval that stopped partway (approved, but its snapshot never saved)
  const finishApproval = useMutation({
    mutationFn: async () => apiRequest('POST', `${KEY}/runs/${runId}/approve`, {}),
    onSuccess: () => invalidateAll(),
    onError: (err: any) =>
      toast({ title: 'Could not finish the approval', description: err?.message, variant: 'destructive' }),
  });
  const recordLine = useMutation({
    mutationFn: async (body: { lineId: number; status: string; date?: string; note?: string }) =>
      apiRequest('POST', `${KEY}/runs/${runId}/lines/${body.lineId}`, {
        ...body,
        source: source.trim() || undefined,
      }),
    onSuccess: () => {
      setIssueFor(null);
      invalidateAll();
    },
    onError: (err: any) =>
      toast({ title: 'Could not save', description: err?.message, variant: 'destructive' }),
  });
  const recordAll = useMutation({
    mutationFn: async (body: { status: 'initiated' | 'paid'; date: string }) =>
      apiRequest('POST', `${KEY}/runs/${runId}/confirm-all`, {
        ...body,
        source: source.trim() || undefined,
      }),
    onSuccess: () => invalidateAll(),
    onError: (err: any) =>
      toast({ title: 'Could not save', description: err?.message, variant: 'destructive' }),
  });

  const data = query.data;
  if (query.isError) return <p role="alert">{query.error.message}</p>;
  if (query.isLoading || !data) return <div className="text-gray-500">Loading...</div>;
  const { run, lines, people, events } = data;
  // Recipients whose latest attempt failed (including addresses typed in at
  // approval): a retry goes to exactly them.
  const undelivered = data.undelivered ?? [];
  const deliveryFailed = undelivered.length > 0;
  // Default to failed recipients when retrying, or use the previous recipients.
  const recipients =
    sendTo ??
    (deliveryFailed
      ? undelivered.map((u) => u.recipient)
      : parseEmails(run.sentTo || '')
    ).join(', ');
  const date = actualDate ?? run.payday;
  const anyStarted = lines.some((l) => l.status === 'initiated' || l.status === 'paid');
  // Approved with no people: the approval was interrupted before it saved
  const unfinished = run.status !== 'draft' && lines.length === 0;
  // Payroll staff can record payments too, saying where the information came from
  const canRecord = (overview.canConfirm || overview.canPrepare) && !run.isHistorical;
  const needsSource = !overview.canConfirm;
  const sourceMissing = needsSource && !source.trim();
  const nameOf = (userId: string | null) =>
    lines.find((l) => l.userId === userId)?.personName ?? '';

  return (
    <div className="space-y-4">
      <div className="text-sm text-gray-700 space-y-1">
        {!run.isHistorical && (
          <div>
            Scheduled payday {formatShortDay(run.payday)} · funds expected{' '}
            {formatShortDay(run.fundsExpectedOn)}
          </div>
        )}
        <div>
          Approved {formatInstant(run.approvedAt)}
          {run.approvedByName ? ` by ${run.approvedByName}` : ''}
          {!run.isHistorical &&
            (run.sentAt
              ? ` · report delivered ${formatInstant(run.sentAt)} to ${run.sentTo}`
              : ' · report not delivered yet')}
        </div>
        {run.note && <div>Note: {run.note}</div>}
      </div>

      {unfinished && (
        <div className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 space-y-2" role="alert">
          <div>
            This approval didn't finish saving (nothing has been sent or marked paid). If it was
            approved more than a couple of minutes ago, finish it or reopen it as a draft.
          </div>
          {overview.canPrepare && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={finishApproval.isPending} onClick={() => finishApproval.mutate()}>
                Finish approval
              </Button>
              <Button size="sm" variant="outline" disabled={reopen.isPending} onClick={() => reopen.mutate()}>
                Reopen as draft
              </Button>
            </div>
          )}
        </div>
      )}

      {deliveryFailed && (
        <div className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800" role="alert">
          ⚠ The report has not reached {undelivered.length === 1 ? 'this recipient' : 'these recipients'}:
          <ul className="mt-1 list-disc pl-5">
            {undelivered.map((u) => (
              <li key={u.recipient}>
                {u.recipient} (failed {formatInstant(u.at)}){u.error ? `: ${u.error.replace(/^To [^:]+: /, '')}` : ''}
              </li>
            ))}
          </ul>
        </div>
      )}

      {overview.canPrepare && !run.isHistorical && (
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-sm font-medium text-gray-700 flex-1 min-w-64">
            Email the report to
            <Input value={recipients} onChange={(e) => setSendTo(e.target.value)} />
          </label>
          <Button
            variant="outline"
            disabled={send.isPending || parseEmails(recipients).length === 0}
            onClick={() => {
              // A retry only goes to recipients who haven't received it yet.
              if (deliveryFailed) return send.mutate({ to: parseEmails(recipients) });
              if (
                run.sentAt &&
                !window.confirm(`This report was already delivered to ${run.sentTo}. Send another copy?`)
              )
                return;
              send.mutate({ to: parseEmails(recipients), resend: !!run.sentAt });
            }}
          >
            {send.isPending
              ? 'Sending...'
              : deliveryFailed
                ? 'Retry delivery'
                : run.sentAt
                  ? 'Send again'
                  : 'Send report'}
          </Button>
        </div>
      )}

      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-gray-600 border-b">
            <th className="py-1 pr-2 font-medium">Person</th>
            <th className="py-1 px-2 font-medium text-right">Period h</th>
            <th className="py-1 px-2 font-medium text-right">Earlier h</th>
            <th className="py-1 px-2 font-medium text-right">Total h</th>
            <th className="py-1 pl-2 font-medium">Payment</th>
          </tr>
        </thead>
        <tbody>
          {lines
            .slice()
            .sort((a, b) => a.personName.localeCompare(b.personName))
            .map((line) => (
              <tr key={line.id} className="border-b border-gray-100 align-top">
                <td className="py-2 pr-2">{line.personName}</td>
                <td className="py-2 px-2 text-right tabular-nums">{decimalHours(line.periodMinutes)}</td>
                <td className="py-2 px-2 text-right tabular-nums">
                  {line.backlogMinutes ? decimalHours(line.backlogMinutes) : '–'}
                </td>
                <td className="py-2 px-2 text-right tabular-nums font-medium">
                  {decimalHours(line.periodMinutes + line.backlogMinutes)}
                </td>
                <td className="py-2 pl-2 space-y-1">
                  {line.status === 'issue' ? (
                    <div>
                      <PayStatusBadge status="issue" />
                      <div className="text-sm text-red-800">{line.issueNote}</div>
                    </div>
                  ) : (
                    <PayStatusBadge
                      status={
                        line.status === 'paid'
                          ? 'paid'
                          : line.status === 'initiated'
                            ? 'initiated'
                            : run.status === 'sent' || run.status === 'initiated'
                              ? 'sent'
                              : 'approved'
                      }
                      paidOn={line.paidOn}
                      initiatedOn={line.initiatedOn}
                    />
                  )}
                  {line.status === 'paid' && line.initiatedOn && line.initiatedOn !== line.paidOn && (
                    <div className="text-sm text-gray-600">Initiated {formatShortDay(line.initiatedOn)}</div>
                  )}
                  {canRecord && (
                    <div className="flex flex-wrap gap-1">
                      {line.status !== 'initiated' && line.status !== 'paid' && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={recordLine.isPending || sourceMissing}
                          onClick={() => recordLine.mutate({ lineId: line.id, status: 'initiated', date })}
                        >
                          Initiated {formatShortDay(date, false)}
                        </Button>
                      )}
                      {line.status !== 'paid' && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={recordLine.isPending || sourceMissing}
                          onClick={() => recordLine.mutate({ lineId: line.id, status: 'paid', date })}
                        >
                          Paid {formatShortDay(date, false)}
                        </Button>
                      )}
                      {line.status !== 'issue' && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={sourceMissing}
                          onClick={() => setIssueFor(line)}
                        >
                          Flag issue
                        </Button>
                      )}
                      {line.status !== 'pending' && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={recordLine.isPending || sourceMissing}
                          onClick={() => {
                            if (window.confirm(`Clear ${line.personName}'s payment record back to not started?`))
                              recordLine.mutate({ lineId: line.id, status: 'pending' });
                          }}
                        >
                          Reset
                        </Button>
                      )}
                    </div>
                  )}
                </td>
              </tr>
            ))}
        </tbody>
      </table>

      {canRecord && (
        <div className="rounded border border-gray-200 p-3 space-y-2">
          <div className="text-sm font-medium text-gray-900">
            {run.status === 'paid' ? 'Correct a payment record' : 'Record payments'}
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-sm font-medium text-gray-700">
              Actual date
              <Input type="date" value={date} onChange={(e) => setActualDate(e.target.value)} />
            </label>
            {needsSource && (
              <label className="text-sm font-medium text-gray-700 flex-1 min-w-64">
                Source (required)
                <Input
                  value={source}
                  onChange={(e) => setSource(e.target.value)}
                  placeholder="e.g. per Noel's email, Dec 20"
                />
              </label>
            )}
          </div>
          {run.status !== 'paid' && (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={recordAll.isPending || sourceMissing}
                onClick={() => recordAll.mutate({ status: 'initiated', date })}
              >
                Mark everyone not started as initiated
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={recordAll.isPending || sourceMissing}
                onClick={() => recordAll.mutate({ status: 'paid', date })}
              >
                Mark everyone not yet paid as paid
              </Button>
            </div>
          )}
          <p className="text-sm text-gray-600">
            People flagged with an issue are left alone by the "everyone" buttons. Every change is
            recorded with your name{needsSource ? ' and the source' : ''}.
          </p>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          onClick={() =>
            downloadCsv(
              `pay-run-${run.id}-${run.periodStart}-to-${run.periodEnd}.csv`,
              buildPayRunCsv(people, run.periodStart)
            )
          }
        >
          Download CSV
        </Button>
        {overview.canPrepare && run.isHistorical && (
          <Button
            variant="ghost"
            className="text-gray-600"
            disabled={undoPaid.isPending}
            onClick={() => {
              if (window.confirm('Undo this? These hours go back to not paid, and this record is removed.'))
                undoPaid.mutate();
            }}
          >
            Undo (back to not paid)
          </Button>
        )}
        {overview.canPrepare && !run.isHistorical && !anyStarted && (
          <Button
            variant="ghost"
            className="text-gray-600"
            disabled={reopen.isPending}
            onClick={() => {
              if (window.confirm('Reopen this payroll so it can be changed? Its hours unlock until it is approved again.'))
                reopen.mutate();
            }}
          >
            Reopen
          </Button>
        )}
        <Button variant="ghost" onClick={() => setShowHistory((v) => !v)}>
          {showHistory ? 'Hide history' : `History (${events.length})`}
        </Button>
      </div>

      {showHistory && (
        <ul className="text-sm divide-y divide-gray-100 border rounded">
          {events.map((e) => (
            <li key={e.id} className="p-2 flex flex-wrap gap-x-2">
              <span className="text-gray-600 whitespace-nowrap">{formatInstant(e.createdAt)}</span>
              <span className={`font-medium ${e.action === 'report_failed' ? 'text-red-700' : 'text-gray-900'}`}>
                {EVENT_LABEL[e.action] ?? e.action}
              </span>
              {e.userId && <span>· {nameOf(e.userId)}</span>}
              {e.effectiveOn && <span>· {formatShortDay(e.effectiveOn)}</span>}
              {e.actorName && <span className="text-gray-600">· by {e.actorName}</span>}
              {e.note && <span className="basis-full text-gray-700">{e.note}</span>}
            </li>
          ))}
        </ul>
      )}

      <Accordion type="multiple">
        {people.map((person) => (
          <AccordionItem key={person.userId} value={person.userId}>
            <AccordionTrigger className="text-left hover:no-underline">
              <span className="text-sm">
                {person.name}: {person.logs.length} {person.logs.length === 1 ? 'entry' : 'entries'}
              </span>
            </AccordionTrigger>
            <AccordionContent>
              <ul className="divide-y divide-gray-100">
                {person.logs.map((log) => (
                  <li key={log.id} className="py-2 text-sm flex flex-wrap gap-2">
                    <span className="font-medium whitespace-nowrap">{formatShortDay(log.workDate)}</span>
                    <span className="text-brand-orange">{formatMinutesAsHours(log.minutes)}</span>
                    {/* A neutral tag: these hours are in this run, not outstanding */}
                    {!run.isHistorical && log.workDate < run.periodStart && (
                      <span className="text-sm text-gray-600">· from an earlier period</span>
                    )}
                    <span className="text-gray-800 break-words basis-full">{log.description}</span>
                  </li>
                ))}
              </ul>
            </AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>

      {issueFor && (
        <IssueDialog
          line={issueFor}
          pending={recordLine.isPending}
          onClose={() => setIssueFor(null)}
          onSave={(note) => recordLine.mutate({ lineId: issueFor.id, status: 'issue', note })}
        />
      )}
    </div>
  );
}

function IssueDialog({
  line,
  pending,
  onClose,
  onSave,
}: {
  line: Line;
  pending: boolean;
  onClose: () => void;
  onSave: (note: string) => void;
}) {
  const [note, setNote] = useState(line.issueNote ?? '');
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Payment issue for {line.personName}</DialogTitle>
          <DialogDescription>
            E.g. delayed, returned or failed. This payroll stays open until it's resolved.
          </DialogDescription>
        </DialogHeader>
        <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!note.trim() || pending} onClick={() => onSave(note.trim())}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
