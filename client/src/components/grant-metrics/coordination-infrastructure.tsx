import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { calculateTotalSandwiches, parseCollectionDate } from '@/lib/analytics-utils';
import type { AnalyticsCollectionsResponse } from '@/hooks/useCollectionsData';

const intake = [
  ['Jan', 70], ['Feb', 63], ['Mar', 61], ['Apr', 40], ['May', 27], ['Jun', 46],
  ['Jul', 37], ['Aug', 30], ['Sep', 52], ['Oct', 49], ['Nov', 57],
] as const;

const cohort = {
  total: 532,
  recordedNonEvents: 28,
  documentedRepeatAttempts: 126,
  repeatedAttemptsOnCancelledOrDeclined: 38,
  outcomes: [
    { label: 'Completed', count: 353, color: '#176261' },
    { label: 'Cancelled or declined', count: 72, color: '#a33152' },
    { label: 'Other statuses (including non-events)', count: 107, color: '#64748b' },
  ],
};

const fiscalYear = {
  period: 'July 2025–June 2026',
  sandwiches: 518732,
  records: 639,
  completed: 464,
  activeRecipients: 43,
};

export function CoordinationInfrastructure({
  collections,
}: {
  collections: AnalyticsCollectionsResponse['collections'] | undefined;
}) {
  const [copyStatus, setCopyStatus] = useState('');
  const [showText, setShowText] = useState(false);
  const monthlyCounts = intake.map(([, count]) => count);
  const monthlyTotal = monthlyCounts.reduce((sum, count) => sum + count, 0);
  const median = [...monthlyCounts].sort((a, b) => a - b)[Math.floor(intake.length / 2)];
  const peak = Math.max(...monthlyCounts);
  const periodStart = new Date(2025, 6, 1);
  const periodEnd = new Date(2026, 6, 1);
  const feedCoversFiscalYear = collections?.some(({ collectionDate }) =>
    parseCollectionDate(collectionDate) >= periodEnd,
  );
  const fiscalCollections = feedCoversFiscalYear ? collections?.filter(({ collectionDate }) => {
    const date = parseCollectionDate(collectionDate);
    return date >= periodStart && date < periodEnd;
  }) : undefined;
  const sandwichTotal = fiscalCollections?.length
    ? fiscalCollections.reduce((sum, collection) => sum + calculateTotalSandwiches(collection), 0)
    : undefined;
  const output = (sandwichTotal ?? fiscalYear.sandwiches).toLocaleString();

  const grantParagraphs = [
    {
      title: 'General operating support',
      text: `The Sandwich Project logged ${output} sandwiches from July 2025 through June 2026. Volunteers make the food, and operating support keeps intake, collection reporting and recipient coordination running. Funding this work helps protect the level of food assistance the community already relies on.`,
    },
    {
      title: 'Dedicated event coordination',
      text: `The Sandwich Project responds to every legitimate event inquiry as standard practice. From January through November 2026, TSP recorded ${monthlyTotal} intake records. The app documents repeated outreach on at least ${cohort.documentedRepeatAttempts} records, including ${cohort.repeatedAttemptsOnCancelledOrDeclined} requests that were later cancelled or declined. Dedicated coordination helps TSP respond consistently, guide groups through preparation and keep event plans current.`,
    },
    {
      title: 'Transportation coordination',
      text: 'From September 2025 through December 2026, audit records showed changes to existing pickup times on 79 event records and changes to driver assignment lists on 17. Transportation coordination helps volunteers and recipient partners adjust when event plans change. Support would help confirm drivers, communicate revised pickups and match handoffs to recipient needs.',
    },
    {
      title: 'Technology support',
      text: 'The Sandwich Project uses its platform to track requests, record outreach, coordinate drivers and recipients, and report food collections. Audit history documented changes to previously entered scheduled dates on 56 event records. Systems support helps keep those records and reporting tools reliable so coordinators and volunteers can work from current information.',
    },
  ];

  async function copyParagraph(title: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopyStatus(`Copied ${title.toLowerCase()} paragraph.`);
    } catch {
      setShowText(true);
      setCopyStatus('Select and copy the paragraph text below.');
    }
  }

  return (
    <section id="capacity" aria-labelledby="coordination-heading" className="mb-8 overflow-hidden rounded-xl border border-[#236383]/25 bg-white shadow-lg print:shadow-none">
      <header className="bg-[#17485c] px-5 py-7 text-white sm:px-8 print:bg-white print:text-black">
        <h2 id="coordination-heading" className="text-2xl font-bold text-white sm:text-3xl print:text-black">The Infrastructure Behind Every Sandwich</h2>
        <p className="mt-2 max-w-3xl text-sm leading-relaxed sm:text-base">
          Volunteers turn community contributions into food assistance. Coordinators turn interest into workable plans, keep those plans current, and connect collections with recipient organizations. Operating support helps sustain that work and the service it makes possible.
        </p>
      </header>

      <div className="divide-y divide-slate-200 px-5 sm:px-8">
        <article className="grid gap-5 py-6 md:grid-cols-2 print:break-inside-avoid">
          <div>
            <h3 className="text-lg font-bold text-[#17485c]">Mobilizing community participation</h3>
            <p className="mt-2 text-sm leading-relaxed text-slate-700">
              From January through November 2026, TSP recorded {monthlyTotal} requests, with a median of {median} per month. TSP’s standard practice is to respond to every legitimate inquiry. Coordinators answer questions, share preparation guidance and help groups plan events. The app documents repeated outreach on at least {cohort.documentedRepeatAttempts} intake records. Calls, emails and texts can involve additional work beyond what is logged.
            </p>
          </div>
          <figure aria-label="Monthly event request records, January through November 2026">
            <figcaption className="mb-2 text-sm font-semibold text-slate-800">Incoming request records · Jan–Nov 2026</figcaption>
            <div className="grid grid-cols-6 gap-2 sm:grid-cols-11">
              {intake.map(([month, count]) => (
                <div key={month} className="flex min-w-0 flex-col items-center justify-end gap-1 text-sm">
                  <span className="font-semibold tabular-nums">{count}</span>
                  <div aria-hidden="true" className="w-full max-w-8 rounded-t-sm bg-[#236383] print:border print:border-slate-500" style={{ height: count / peak * 68 }} />
                  <span>{month}</span>
                </div>
              ))}
            </div>
          </figure>
        </article>

        <article className="grid gap-5 py-6 md:grid-cols-2 print:break-inside-avoid">
          <div>
            <h3 className="text-lg font-bold text-[#17485c]">Managing an ongoing coordination pipeline</h3>
            <p className="mt-2 text-sm leading-relaxed text-slate-700">
              New inquiries enter alongside requests already in progress and events approaching their scheduled date. By December 9, {cohort.outcomes[1].count} January–November requests had been cancelled or declined. At least {cohort.repeatedAttemptsOnCancelledOrDeclined} involved multiple documented outreach attempts. These requests create work even when an event yields no sandwiches.
            </p>
          </div>
          <figure>
            <figcaption className="mb-2 text-sm font-semibold text-slate-800">Status of {cohort.total} Jan–Nov 2026 requests · Dec 9 snapshot</figcaption>
            <div aria-hidden="true" className="flex h-3 overflow-hidden rounded-full">
              {cohort.outcomes.map(({ label, count, color }) => (
                <div key={label} style={{ width: `${count / cohort.total * 100}%`, backgroundColor: color }} />
              ))}
            </div>
            <ul className="mt-3 space-y-1 text-sm text-slate-700">
              {cohort.outcomes.map(({ label, count }) => <li key={label}><strong>{count}</strong> {label.toLowerCase()}</li>)}
            </ul>
          </figure>
        </article>

        <article className="py-6 print:break-inside-avoid">
          <h3 className="text-lg font-bold text-[#17485c]">Coordinating interconnected logistics</h3>
          <p className="mt-2 text-sm leading-relaxed text-slate-700">
            A change in date or sandwich quantity can affect who is available to drive, when a pickup is possible, and which recipient can use the food. From September 2025 through December 2026, audit history showed changes to previously recorded pickup times on <strong>79</strong> event records and scheduled dates on <strong>56</strong>. This is evidence of revised plans and may include corrections or automated updates.
          </p>
          <ol aria-label="Logistics responsibilities" className="mt-4 grid gap-2 text-sm sm:grid-cols-3">
            <li className="rounded-md bg-slate-100 px-3 py-2"><strong>Confirm the event</strong><p>Set the date, address and expected quantity.</p></li>
            <li className="rounded-md bg-slate-100 px-3 py-2"><strong>Arrange the pickup</strong><p>Match the pickup window with driver availability.</p></li>
            <li className="rounded-md bg-slate-100 px-3 py-2"><strong>Coordinate the handoff</strong><p>Match the contribution with recipient needs.</p></li>
          </ol>
        </article>

        <article className="py-6 print:break-inside-avoid">
          <h3 className="text-lg font-bold text-[#17485c]">Sustaining large-scale volunteer-powered food assistance</h3>
          <p className="mt-2 text-sm leading-relaxed text-slate-700">
            Collection reporting brings together contributions across sites and groups. Event coordination and software help organizers keep their plans current, and transportation coordination connects food with recipient needs. TSP had {fiscalYear.activeRecipients} recipients marked active in the December 2026 snapshot. Funding these responsibilities helps protect existing service.
          </p>
          <div className="mt-4 rounded-lg border border-slate-200 p-4 text-sm">
            <p className="font-semibold text-slate-800">{fiscalYear.period} · Complete fiscal year</p>
            <p className="text-sm text-slate-600">{sandwichTotal === undefined ? 'December 9, 2026 Replit snapshot' : 'Live collection totals · Event count from December 9, 2026 snapshot'}</p>
            <dl className="mt-3 grid gap-3 sm:grid-cols-3">
              <div><dt>Sandwiches logged</dt><dd className="text-xl font-bold tabular-nums">{output}</dd></div>
              <div><dt>Collection records</dt><dd className="text-xl font-bold tabular-nums">{(fiscalCollections?.length || fiscalYear.records).toLocaleString()}</dd></div>
              <div><dt>Completed event records</dt><dd className="text-xl font-bold tabular-nums">{fiscalYear.completed}</dd></div>
            </dl>
          </div>
        </article>

        <article className="py-6">
          <h3 className="text-lg font-bold text-[#17485c]">Grant language</h3>
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            {grantParagraphs.map(({ title, text }) => (
              <div key={title} className="rounded-lg border border-slate-200 p-4 print:break-inside-avoid">
                <h4 className="font-semibold text-slate-900">{title}</h4>
                <p className="mt-2 text-sm leading-relaxed text-slate-700 select-text">{text}</p>
                <Button type="button" variant="outline" size="sm" className="mt-3 print:hidden" aria-label={`Copy ${title.toLowerCase()} paragraph`} onClick={() => copyParagraph(title, text)}>Copy paragraph</Button>
                {showText && <textarea className="mt-2 w-full rounded border p-2 text-sm print:hidden" aria-label={title} readOnly value={text} onFocus={(event) => event.target.select()} />}
              </div>
            ))}
          </div>
          <p className="mt-2 min-h-5 text-sm text-slate-700 print:hidden" role="status">{copyStatus}</p>
          <details className="mt-3 rounded-lg border border-slate-200 p-4 text-sm text-slate-700">
            <summary className="cursor-pointer font-semibold text-slate-900">Methodology and data limitations</summary>
            <div className="mt-2 space-y-2">
              <p>The request and audit figures come from Replit exports dated December 9, 2026. This section uses its labeled periods independently of the page filters. Intake groups non-deleted requests by creation date and uses status at export. Four Jan–Nov records were flagged as backdated. The intake chart includes {cohort.recordedNonEvents} records marked as non-events, leaving {cohort.total - cohort.recordedNonEvents} in the inquiry baseline after that exclusion. This is a status-based estimate of legitimate inquiries. Other statuses also include ongoing requests. A historical active caseload requires a reliable sequence of status changes.</p>
              <p>TSP confirmed its practice of responding to every legitimate inquiry. The repeat-attempt count is a documented minimum across intake records. Missing communication or toolkit entries reflect limits in what the app captures. The response practice applies at the organizational level, and the export cannot verify every individual interaction. Cancelled and declined outcomes reflect status at export. The audit comparison counts distinct records per field with two populated values, and requires a different calendar date for scheduled dates.</p>
              <p>The fiscal snapshot uses the shared sandwich-count calculation on live collection rows when the feed extends beyond June 2026. Otherwise it uses the verified December 9 Replit figures. Completed events are the December 9 snapshot count, grouped by service date with desired date as fallback. Recorded collections, completed statuses, and planned assignments alone cannot establish confirmed deliveries or staff hours.</p>
            </div>
          </details>
        </article>
      </div>
    </section>
  );
}
