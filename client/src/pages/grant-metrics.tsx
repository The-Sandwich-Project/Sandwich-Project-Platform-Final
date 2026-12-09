import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowDownRight, ArrowRight, Copy, Printer } from 'lucide-react';
import type { EventRequest, Host, Recipient } from '@shared/schema';
import { getGroupEventActivity } from '@shared/group-event-metrics';
import { eventDayKey, toDayKey } from '@shared/event-impact-pairing';
import {
  SANDWICHES_PER_ACTIVE_VOLUNTEER_HOUR,
  VOLUNTEER_ENGAGEMENT_METHODOLOGY_NOTE,
  roundEngagementsForDisplay,
} from '@shared/volunteer-engagement-metrics';
import { Button } from '@/components/ui/button';
import { PageBreadcrumbs } from '@/components/page-breadcrumbs';
import { FloatingAIChat } from '@/components/floating-ai-chat';
import { useActivityTracker } from '@/hooks/useActivityTracker';
import { useAnalyticsCollections } from '@/hooks/useCollectionsData';
import { useToast } from '@/hooks/use-toast';
import {
  addDays, DELI_INGREDIENT_BASELINE, easternDay, FOUNDING_YEAR, inReport, participation, production,
  recipientNetwork, recordedCollections, reportPeriod, reportYear, VOLUNTEER_BENCHMARK, type YearType,
} from '@/lib/grant-report';
import './grant-metrics.css';

const links = [
  ['need', 'Community need'], ['history', 'Track record'], ['participation', 'Participation'],
  ['model', 'Operating model'], ['network', 'Recipient network'], ['capacity', 'Funding case'],
  ['reporting', 'Reporting'], ['writing', 'Grant writing'], ['method', 'Methodology'],
];

const format = (value: number | null | undefined) => value == null ? 'Unavailable' : value.toLocaleString('en-US', { maximumFractionDigits: 0 });
const money = (value: number) => '$' + format(value);
const dateLabel = (value: string) => new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium', timeZone: 'UTC',
}).format(new Date(value + 'T00:00:00Z'));

async function fetchRows<T>(path: string): Promise<T[]> {
  const response = await fetch(path, { credentials: 'include' });
  if (!response.ok) throw new Error('Could not load report source');
  const rows: unknown = await response.json();
  if (!Array.isArray(rows)) throw new Error('Unexpected report source format');
  return rows;
}

function Section({ id, label, title, children }: { id: string; label: string; title: string; children: ReactNode }) {
  return <section id={id} className="grant-section" aria-labelledby={id + '-heading'}>
    <div className="grant-label">{label}</div>
    <h2 id={id + '-heading'}>{title}</h2>
    {children}
  </section>;
}

function Measures({ items }: { items: Array<[ReactNode, string]> }) {
  return <dl className="grant-measures">{items.map(([value, label]) => <div key={label}>
    <dt>{label}</dt><dd>{value}</dd>
  </div>)}</dl>;
}

function DataTable({ caption, headers, rows }: { caption: string; headers: string[]; rows: ReactNode[][] }) {
  return <div className="grant-table-wrap"><table>
    <caption>{caption}</caption>
    <thead><tr>{headers.map(header => <th scope="col" key={header}>{header}</th>)}</tr></thead>
    <tbody>{rows.map(([label, ...cells]) => <tr key={String(label)}>
      <th scope="row">{label}</th>{cells.map((cell, i) => <td key={i}>{cell}</td>)}
    </tr>)}</tbody>
  </table></div>;
}

function CopyText({ title, children }: { title: string; children: string }) {
  const { toast } = useToast();
  async function copy() {
    try {
      await navigator.clipboard.writeText(children);
      toast({ title: 'Grant language copied' });
    } catch {
      toast({ title: 'Clipboard unavailable', description: 'Select the paragraph to copy it manually.' });
    }
  }
  return <aside className="grant-copy">
    <div><h3>{title}</h3><Button type="button" size="sm" variant="outline" className="grant-screen" onClick={copy} aria-label={'Copy ' + title}><Copy size={15} /> Copy</Button></div>
    <p>{children}</p>
  </aside>;
}

function unavailable(query: { isLoading: boolean }) {
  return query.isLoading ? 'Loading…' : 'Unavailable';
}

const modelNarrative = 'The Sandwich Project mobilizes individuals and groups to supply sandwich ingredients and prepare sandwiches. The organization coordinates collection, transportation and distribution through recipient organizations. Funding that supports these responsibilities helps turn community contributions into a recurring food assistance service.';

export default function GrantMetrics() {
  const { trackView } = useActivityTracker();
  const [yearType, setYearType] = useState<YearType>(() => localStorage.getItem('grantMetricsYearType') === 'calendar' ? 'calendar' : 'fiscal');
  const [year, setYear] = useState('');
  const [quarter, setQuarter] = useState('');
  const [priority, setPriority] = useState('operations');
  const asOf = easternDay(new Date());

  useEffect(() => {
    trackView('Analytics', 'Analytics', 'Grant Metrics', 'User accessed grant metrics page');
  }, [trackView]);
  useEffect(() => { localStorage.setItem('grantMetricsYearType', yearType); }, [yearType]);

  const collections = useAnalyticsCollections({ staleTime: 30_000, refetchOnMount: 'always' });
  const events = useQuery({ queryKey: ['/api/event-requests'], queryFn: () => fetchRows<EventRequest>('/api/event-requests'), staleTime: 60_000 });
  const recipients = useQuery({ queryKey: ['/api/recipients'], queryFn: () => fetchRows<Recipient>('/api/recipients'), staleTime: 60_000 });
  const hosts = useQuery({ queryKey: ['/api/hosts'], queryFn: () => fetchRows<Host>('/api/hosts'), staleTime: 60_000 });

  const collectionData = collections.data?.collections;
  const rows = useMemo(() => recordedCollections(collectionData ?? []), [collectionData]);
  const activity = useMemo(() => events.data && collectionData ? getGroupEventActivity(events.data, collectionData) : undefined, [events.data, collectionData]);
  const network = useMemo(() => recipientNetwork(recipients.data ?? [], hosts.data ?? []), [recipients.data, hosts.data]);
  const period = year ? reportPeriod(Number(year), yearType, Number(quarter)) : null;
  const periodEnd = period ? addDays(period.endDayExclusive, -1) : asOf;
  const periodLabel = period ? dateLabel(period.startDay) + ' – ' + dateLabel(periodEnd) : 'Lifetime through ' + dateLabel(asOf);
  const periodStatus = !period ? '' : period.startDay > asOf ? 'Future period' :
    period.endDayExclusive > asOf ? 'In progress through ' + dateLabel(asOf) :
    period.startDay < '2021-01-01' ? 'Closed period · startup coverage' : 'Closed period';
  const lifetime = collectionData ? production(rows, null, asOf) : undefined;
  const selected = collectionData ? production(rows, period, asOf) : undefined;
  const allParticipation = activity ? participation(activity, null, asOf) : undefined;
  const selectedParticipation = activity ? participation(activity, period, asOf) : undefined;

  const years = [...new Set([
    reportYear(asOf, yearType),
    ...rows.filter(row => row.day <= asOf).map(row => reportYear(row.day, yearType)),
    ...(events.data ?? []).flatMap(row => {
      const day = eventDayKey(row);
      return day && day <= asOf ? [reportYear(day, yearType)] : [];
    }),
  ])].sort((a, b) => b - a);

  const currentYear = reportYear(asOf, 'calendar');
  const annual = lifetime ? Array.from({ length: currentYear - FOUNDING_YEAR + 1 }, (_, offset) => {
    const calendarYear = FOUNDING_YEAR + offset;
    const range = reportPeriod(calendarYear, 'calendar');
    return {
      year: calendarYear,
      ...production(rows, range, asOf),
      events: activity ? participation(activity, range, asOf).events : null,
    };
  }) : [];
  const established = annual.filter(row => row.year >= 2022 && row.year < currentYear);
  const first = established[0];
  const latest = established[established.length - 1];
  const prior = established[established.length - 2];
  const trendText = latest?.total && prior?.total && latest.total !== prior.total
    ? `Recorded output ${latest.total > prior.total ? 'rose' : 'fell'} by ${format(Math.abs(latest.total - prior.total))} sandwiches between ${prior.year} and ${latest.year}. The collection log records the change in volume.`
    : '';
  const chartYears = annual.filter(row => row.year > FOUNDING_YEAR && row.year < currentYear && row.rows > 0);
  const strongYears = first && latest && established.length >= 2 && established.every(row => row.total >= 400_000);
  const historyText = strongYears
    ? `From ${first.year} through ${latest.year}, The Sandwich Project recorded at least 400,000 sandwiches in every completed calendar year, totaling ${format(established.reduce((sum, row) => sum + row.total, 0))} sandwiches. The sustained volume shows that community-led production continued at substantial scale beyond the pandemic response and gives funders a track record for evaluating investments in service continuity.`
    : 'The Sandwich Project began in 2020 in response to the pandemic. Startup records and completed calendar years show how the network developed. Annual production and weeks with collections help grant reviewers assess the scale and consistency of that service.';
  const needText = recipients.data && network.covered > 0
    ? `Current planning records show a combined weekly minimum of ${format(network.minimum)} sandwiches across ${format(network.covered)} active weekly-priority recipient organizations with numeric plans. That baseline helps The Sandwich Project plan recurring collections, transportation and distribution with partners already serving their communities. Actual demand and delivery can vary by week.`
    : 'Recurring recipient plans give The Sandwich Project a basis for maintaining collection and transportation capacity beyond any single campaign or event. The planning baseline requires active weekly-priority partners with recorded quantities.';
  const engagementText = allParticipation && allParticipation.organizations > 0
    ? `Across available records, ${format(allParticipation.repeat)} of ${format(allParticipation.organizations)} named organizations appear at least twice, including ${format(allParticipation.multiyear)} recorded in multiple calendar years. Returning groups give The Sandwich Project an established base for organizing future service opportunities. Event scheduling, preparation guidance and delivery planning help turn that participation into food assistance.`
    : 'Group events give businesses, schools, faith communities and civic groups a structured way to contribute food and labor. Scheduling, preparation guidance and delivery planning help turn interest in service into usable food contributions.';
  const scopedText = selected && selected.rows > 0
    ? `For ${periodLabel.toLowerCase().startsWith('lifetime') ? 'the lifetime reporting scope through ' + dateLabel(asOf) : periodLabel}${period && periodStatus.startsWith('In progress') ? ' (recorded through ' + dateLabel(asOf) + ')' : ''}, The Sandwich Project logged ${format(selected.total)} sandwiches across ${format(selected.weeks.size)} collection weeks. Organized groups accounted for ${format(selected.group)} sandwiches, and individual or household collections accounted for ${format(selected.individual)}. These figures describe production recorded in the collection log.`
    : null;
  const resourcesText = selected && selected.total > 0
    ? `For ${period ? periodLabel : 'lifetime activity through ' + dateLabel(asOf)}${period && periodStatus.startsWith('In progress') ? ' (recorded through ' + dateLabel(asOf) + ')' : ''}, recorded production corresponds to approximately ${format(selected.estimate.activeVolunteerHours)} active sandwich-making hours and ${money(selected.combined)} in modeled ingredients and labor. The ingredient estimate uses a deli-equivalent baseline and the labor estimate uses Independent Sector’s ${VOLUNTEER_BENCHMARK.year} national benchmark. These are estimates of donated resources, separate from accounting revenue and subject to funder-specific rules for matching contributions.`
    : 'Households and groups contribute ingredients and sandwich-making labor. Organizational funding supports the work of mobilizing and coordinating these contributions.';

  const cases = {
    hunger: { label: 'Hunger relief', title: 'Support a recurring supply of food', text: needText, evidence: '#need', evidenceLabel: 'Weekly planning baseline and coverage' },
    operations: { label: 'General operations and capacity', title: 'Protect the reliability of volunteer-powered service', text: modelNarrative + ' Dedicated coordination would provide consistent coverage for scheduling, partner communication and follow-up as staff and volunteer availability changes.', evidence: '#capacity', evidenceLabel: 'Group activity and coordination workload' },
    logistics: { label: 'Transportation and logistics', title: 'Move perishable food reliably between sites and partners', text: 'Routing, cold storage and transportation capacity support timely hand-offs between dispersed collection sites and recipients. A logistics proposal can connect today’s network footprint to a specific transport or storage requirement.', evidence: '#network', evidenceLabel: 'Host-directory regions and recipient geography' },
    technology: { label: 'Technology and systems', title: 'Maintain the systems behind coordination and reporting', text: 'The Sandwich Project’s internal platform tracks collections, events and partner information. Funding for hosting, software maintenance and secure integrations would support continuity for staff and volunteers who rely on these records to coordinate service and prepare reports.', evidence: '#reporting', evidenceLabel: 'Recorded activity and reporting definitions' },
    volunteers: { label: 'Volunteerism, corporate and school service', title: 'Make community service repeatable', text: engagementText, evidence: '#participation', evidenceLabel: 'Repeat participation and event activity' },
    partners: { label: 'Community partnerships', title: 'Work through organizations already serving local communities', text: 'The Sandwich Project’s recipient relationships connect volunteer production to organizations with local distribution practices and knowledge of the people they serve. This structure allows The Sandwich Project to focus on organizing supply and transportation while partners connect food with their communities.', evidence: '#network', evidenceLabel: 'Active recipient organizations and focus areas' },
  };
  const fundingCase = cases[priority as keyof typeof cases] ?? cases.operations;

  useEffect(() => {
    let closed: HTMLDetailsElement[] = [];
    const openDetails = () => {
      closed = Array.from(document.querySelectorAll<HTMLDetailsElement>('.grant-report details:not([open])'));
      closed.forEach(detail => { detail.open = true; });
    };
    const restoreDetails = () => {
      closed.forEach(detail => { detail.open = false; });
      closed = [];
    };
    window.addEventListener('beforeprint', openDetails);
    window.addEventListener('afterprint', restoreDetails);
    return () => {
      window.removeEventListener('beforeprint', openDetails);
      window.removeEventListener('afterprint', restoreDetails);
      restoreDetails();
    };
  }, []);

  return <div className="grant-page">
    <div className="grant-screen"><PageBreadcrumbs segments={[{ label: 'Analytics & Reports' }, { label: 'Grant Metrics' }]} /></div>
    <article className="grant-report">
      <header className="grant-hero">
        <div className="grant-hero-top">
          <span>The Sandwich Project</span>
          <Button type="button" variant="outline" className="grant-screen grant-export" onClick={() => window.print()}><Printer size={16} /> Export PDF</Button>
        </div>
        <h1>Grant Metrics &amp; Impact Showcase</h1>
        <p>{modelNarrative}</p>
        <Measures items={[
          [lifetime ? format(lifetime.total) : unavailable(collections), 'Lifetime sandwiches recorded'],
          [lifetime ? format(lifetime.weeks.size) : unavailable(collections), 'Lifetime weeks with collections'],
          [recipients.data ? format(network.active) : unavailable(recipients), 'Current active recipient records'],
          [hosts.data ? format(network.activeHostDirectoryRegions) : unavailable(hosts), 'Active host-directory regions'],
        ]} />
      </header>
      <div className="grant-layout">
        <nav aria-label="On this page" className="grant-nav grant-screen">
          <strong>On this page</strong>
          {links.map(([id, label]) => <a href={'#' + id} key={id}>{label}</a>)}
        </nav>
        <div className="grant-content">
          <Section id="need" label="Current recipient plans" title="Weekly commitments give collections an ongoing purpose">
            <p>{needText}</p>
            {recipients.data && <Measures items={[
              [network.covered ? format(network.minimum) : 'Unavailable', 'Estimated weekly minimum'],
              [`${format(network.covered)} of ${format(network.weekly)}`, 'Weekly-priority records with quantities'],
              [format(network.extras), 'Active recipients listed for surplus'],
            ]} />}
            {!recipients.data && <p role="status">Recipient planning records are {unavailable(recipients).toLowerCase()}.</p>}
            <p>Partners listed for surplus or with room within their planned ranges can provide additional distribution options. Availability depends on the week. Planning quantities describe the intended baseline for covered partners. Fulfillment and unmet demand require separate delivery and recipient evidence.</p>
            <details><summary>How the baseline is calculated</summary>
              <p>We sum the lower end of planned sandwich-type ranges for active weekly-priority recipients, using the existing recipient estimate fields when a type breakdown is absent. The combined upper end of those same plans is {network.covered ? format(network.upperPlan) : 'unavailable'}. This scope excludes nonweekly and unspecified schedules{recipients.data ? ` (${format(network.unspecified)} active records have no cadence)` : ''}. The current snapshot has no historical match to the selected report.</p>
            </details>
          </Section>

          <Section id="history" label="Calendar-year collection records" title={strongYears ? 'From pandemic response to sustained annual production' : 'A track record built one collection week at a time'}>
            <p>{historyText}</p>
            {trendText && <p>{trendText}</p>}
            {annual.length > 0 ? <>
              <div className="grant-chart" aria-hidden="true">{chartYears.map(row => <div key={row.year}>
                <span>{row.year}</span>
                <div><i style={{ width: `${100 * row.total / Math.max(1, ...chartYears.map(item => item.total))}%` }} /></div>
                <b>{format(row.total)}</b>
              </div>)}</div>
              <details open><summary>Annual production and activity</summary>
                <DataTable caption="Calendar-year records" headers={['Year', 'Sandwiches', 'Collection weeks', 'Group activities', 'Period']}
                  rows={annual.map(row => [row.year, row.rows ? format(row.total) : 'No records', format(row.weeks.size), format(row.events),
                    row.year === currentYear ? 'Through ' + dateLabel(asOf) : row.year === FOUNDING_YEAR ? 'Partial startup year' : row.year === 2021 ? 'Early expansion' : 'Closed calendar year'])} />
              </details>
            </> : <p role="status">Collection records are {unavailable(collections).toLowerCase()}.</p>}
            <p className="grant-note">Weeks are Friday through Thursday and count when recorded output is positive. Weeks crossing calendar boundaries can be counted in both years. Annual totals use the collection dates.</p>
          </Section>

          <Section id="participation" label="Lifetime event and collection records" title="Returning groups help sustain community participation">
            <p>{engagementText}</p>
            {allParticipation ? <>
              <Measures items={[
                [format(allParticipation.organizations), 'Named organizations in available records'],
                [format(allParticipation.repeat), 'Organizations appearing multiple times'],
                [format(allParticipation.multiyear), 'Organizations appearing across calendar years'],
              ]} />
              <details><summary>How group activities are counted</summary>
                <p>{format(allParticipation.events)} deduplicated activities include {format(allParticipation.completed)} event requests marked complete and {format(allParticipation.fromCollectionsOnly)} collection-only group entries. An event request with a matching drop-off counts once. Named organizations are grouped by normalized name. Incomplete histories, aliases and unnamed records limit coverage.</p>
              </details>
            </> : <p role="status">Participation totals require access to both event requests and collection records.</p>}
          </Section>

          <Section id="model" label="Resource leverage" title="Volunteers supply the food and labor. TSP connects them to recurring service.">
            <ol className="grant-flow">
              <li><h3>Community contributions</h3><p>Ingredients, sandwich-making labor, volunteer hosts and drivers, and service activities organized by community groups.</p><ArrowRight aria-hidden="true" /></li>
              <li><h3>TSP coordination</h3><p>Collection sites, event scheduling, recipient relationships, routing, technology and operational support.</p><ArrowRight aria-hidden="true" /></li>
              <li><h3>Community food assistance</h3><p>Recurring collections and distribution through recipient organizations serving communities across the Atlanta area.</p></li>
            </ol>
            <p>Food and sandwich-making time enter the network through community contributions. Coordinating the timing, handling and destination of those contributions lets TSP use organizational funding to support the work that makes repeated collections possible.</p>
            {lifetime && lifetime.total > 0 && <Measures items={[
              [money(lifetime.ingredients), 'Lifetime deli-equivalent ingredient estimate'],
              [money(lifetime.labor), 'Lifetime active sandwich-making labor estimate'],
              [money(lifetime.combined), 'Lifetime combined estimate'],
            ]} />}
            <p className="grant-note">Grant writers can reproduce these estimates using the <a href="#method">assumptions and sources</a> below. The reporting section applies the same methods to the chosen period.</p>
          </Section>

          <Section id="network" label="Current directory snapshot" title="Recipient organizations connect collections to local communities">
            <p>Working with established organizations lets TSP coordinate supply around partners that already know their communities and have their own distribution practices. The geographic spread also matters for logistics. Collection and recipient locations determine where volunteers need reliable hand-offs and transport.</p>
            <details><summary>Geographic footprint and recipient focus areas</summary>
              {recipients.data && <DataTable caption="Active recipients by region" headers={['Region', 'Records']}
                rows={[...network.recipientRegions].sort((a, b) => b[1] - a[1]).map(([name, count]) => [name, format(count)])} />}
              {hosts.data && <DataTable caption="Active host-directory region records by geographic area" headers={['Geographic area', 'Region records']}
                rows={[...network.hostDirectoryGeography].sort((a, b) => b[1] - a[1]).map(([name, count]) => [name, format(count)])} />}
              {recipients.data && <DataTable caption="Active recipient organizations by focus area" headers={['Focus area', 'Records']}
                rows={[...network.focus].sort((a, b) => b[1] - a[1]).map(([name, count]) => [name, format(count)])} />}
              {(!recipients.data || !hosts.data) && <p>Some directory details are unavailable.</p>}
              <p>Geographic areas come from directory coordinates. Host coordinates describe region records. Each host-directory region can include multiple collection addresses. Focus areas describe recipient organizations and can overlap. Individual demographics and unique people served require separate evidence.</p>
            </details>
          </Section>

          <Section id="capacity" label="Organizational capacity" title="Reliable volunteer service depends on reliable coordination">
            <p>{latest?.events != null ? `The platform records ${format(latest.events)} group activities in ${latest.year}, the latest closed calendar year. ` : ''}Each organized event can involve scheduling, preparation guidance, transportation, recipient matching and follow-up. Collection volume measures food output, while event activity helps show how often coordination is needed. Neither directly measures staff time.</p>
            <div className="grant-funding">
              <div><h3>Paid coordination</h3><p>Dedicated staffing would provide consistent coverage for scheduling, communication and hand-offs and reduce reliance on individual availability for recurring tasks.</p></div>
              <div><h3>Transportation and food handling</h3><p>Route planning, refrigerated storage and transportation support timely movement of perishable food across the network. Funding can address specific capacity needs in this process.</p></div>
              <div><h3>Technology and continuity</h3><p>The internal platform supports coordination, communication, tracking and reporting. Maintenance, hosting, security and integration work would help keep these functions available as the network and its reporting needs evolve.</p></div>
            </div>
            <p>These investments would help protect existing collection and distribution capacity. Proposals for expansion can specify the additional routes, events or recurring responsibilities the investment would support.</p>
          </Section>

          <Section id="reporting" label="Selected-period impact" title="Build a report for the period your grant requires">
            <div className="grant-filters grant-screen">
              <label>Year basis<select value={yearType} onChange={event => { setYearType(event.target.value as YearType); setYear(''); setQuarter(''); }}>
                <option value="fiscal">Fiscal (July–June)</option><option value="calendar">Calendar (January–December)</option>
              </select></label>
              <label>Report year<select value={year} onChange={event => { setYear(event.target.value); setQuarter(''); }}>
                <option value="">Lifetime</option>{years.map(option => <option value={option} key={option}>{yearType === 'fiscal' ? `FY ${option}–${option + 1}` : option}</option>)}
              </select></label>
              <label>Quarter<select value={quarter} disabled={!year} onChange={event => setQuarter(event.target.value)}>
                <option value="">Full year</option>{[1, 2, 3, 4].map(option => <option key={option} value={option}>Q{option}</option>)}
              </select></label>
            </div>
            <p className="grant-period" aria-live="polite">{periodLabel}{periodStatus ? ' · ' + periodStatus : ''}</p>
            {selected && selected.rows > 0 ? <p>Recorded sandwiches and weeks describe service volume. The group and individual split shows where production came from. Event records add evidence about participation and the activities TSP coordinates.</p> :
              <p role="status">{selected ? 'No collection records for this period.' : `Collection records are ${unavailable(collections).toLowerCase()}.`}</p>}
            <DataTable caption="Selected-period measures" headers={['Measure', 'Value']} rows={[
              ['Recorded sandwiches', format(selected?.total)],
              ['Weeks with positive collections', format(selected?.weeks.size)],
              ['Group / individual and household sandwiches', selected ? format(selected.group) + ' / ' + format(selected.individual) : 'Unavailable'],
              ['Group activities / requests marked complete', selectedParticipation ? format(selectedParticipation.events) + ' / ' + format(selectedParticipation.completed) : 'Unavailable'],
              ['Named organizations / repeat within scope', selectedParticipation ? format(selectedParticipation.organizations) + ' / ' + format(selectedParticipation.repeat) : 'Unavailable'],
              ...(period ? [['First seen / returning in prior available records', selectedParticipation ? format(selectedParticipation.organizations - selectedParticipation.returning) + ' / ' + format(selectedParticipation.returning) : 'Unavailable']] : []),
              ['Average / median output per collection-backed activity', selectedParticipation?.recordedOutputs ? format(selectedParticipation.average) + ' / ' + format(selectedParticipation.median) : 'Unavailable'],
              ['Deli-equivalent ingredient estimate', selected ? money(selected.ingredients) : 'Unavailable'],
              ['Estimated active sandwich-making hours', format(selected?.estimate.activeVolunteerHours)],
              [`Estimated labor value (${VOLUNTEER_BENCHMARK.year} benchmark)`, selected ? money(selected.labor) : 'Unavailable'],
              ['Estimated combined ingredients and labor', selected ? money(selected.combined) : 'Unavailable'],
              ['Estimated participation instances', selected ? format(roundEngagementsForDisplay(selected.estimate.centralEngagements)) : 'Unavailable'],
            ]} />
            {scopedText && <CopyText title="Selected-period impact paragraph">{scopedText}</CopyText>}
            {selected && selected.total > 0 && <CopyText title="Selected-period resource contribution paragraph">{resourcesText}</CopyText>}
          </Section>

          <Section id="writing" label="Grant writing" title="Choose evidence that supports your funding request">
            <p>Start with the funding purpose, then use the relevant evidence and reporting period to support the request.</p>
            <label className="grant-priority grant-screen">Funding priority<select value={priority} onChange={event => setPriority(event.target.value)}>
              {Object.entries(cases).map(([key, item]) => <option key={key} value={key}>{item.label}</option>)}
            </select></label>
            <CopyText title={fundingCase.title}>{fundingCase.text}</CopyText>
            <p><a href={fundingCase.evidence}>Supporting evidence · {fundingCase.evidenceLabel} <ArrowDownRight size={16} aria-hidden="true" /></a></p>
            <details className="grant-extra-copy"><summary>Additional grant-ready paragraphs</summary>
              <CopyText title="Organizational overview">{modelNarrative}</CopyText>
              <CopyText title="Organizational track record">{historyText}</CopyText>
              <CopyText title="Community need">{needText}</CopyText>
              <CopyText title="Community engagement">{engagementText}</CopyText>
              <CopyText title="Recipient partnerships">{cases.partners.text}</CopyText>
              <CopyText title="Paid operational capacity">{cases.operations.text}</CopyText>
              <CopyText title="Technology funding">{cases.technology.text}</CopyText>
              <CopyText title="Logistics funding">{cases.logistics.text}</CopyText>
            </details>
          </Section>

          <Section id="method" label="Sources and definitions" title="Trace the figures back to the records and assumptions">
            <details><summary>Production records and dates</summary>
              <p>Recorded output comes from dated, non-deleted sandwich collection records. Each collection ID is counted once. Totals sum individual counts and structured group counts, with legacy group columns used when structured counts are absent. They measure logged production. Confirmed delivery, consumption, unique individuals served and changes in food insecurity require separate evidence.</p>
              <p>Calendar years begin January 1. Fiscal years begin July 1 and are named by their starting year. Ranges include their first and last day, and in-progress totals use records dated through {dateLabel(asOf)} in Eastern time. A closed period describes the date boundary. Record coverage may vary.</p>
              {collectionData && rows.length < collectionData.length && <p>{format(collectionData.length - rows.length)} source rows were excluded as duplicate IDs or undated or invalid records.</p>}
            </details>
            <details><summary>Event participation and output</summary>
              <p>Event activity pairs event requests with collection entries by explicit link or organization and date using the Event Impact Reports logic. Pairing is performed across the available history before applying the period. Completed requests and requests backed by recorded group output count once on their event dates. Unmatched positive group entries count on their collection dates. Participation figures rely on normalized names and available event history. First seen describes the earliest appearance in those records.</p>
              <p>Event average and median use only collection-backed activity. Recorded group production always comes from the collection log by collection date. A request estimate never enters that production total. This distinction matters when a drop-off and its event fall in different reporting periods.</p>
            </details>
            <details><summary>Recipient and host-directory sources</summary>
              <p>Current counts use active recipient organizations and active host-directory region records. Individual collection locations are recorded separately on host contacts. The weekly baseline is a calculation of current plans with numeric quantities. Surplus listings describe potential distribution options. Historical partner status, region coverage beyond geocoded records, and individual demographics cannot be inferred from these fields.</p>
            </details>
            <details><summary>Ingredients, sandwich-making labor and participation estimates</summary>
              <p>Ingredients use TSP’s manually maintained {money(DELI_INGREDIENT_BASELINE)} deli-equivalent grocery baseline for bread, cheese, deli meat and a sandwich bag. PB&amp;J uses lower-cost ingredients. Historical type records are incomplete, so applying one deli rate across mixed production can overstate ingredient value.</p>
              <p>Divide recorded sandwiches by {SANDWICHES_PER_ACTIVE_VOLUNTEER_HOUR} sandwiches per active hour. Multiply modeled hours by ${VOLUNTEER_BENCHMARK.hourlyRate.toFixed(2)} per hour, the <a href={VOLUNTEER_BENCHMARK.url}>Independent Sector {VOLUNTEER_BENCHMARK.year} national benchmark</a>. The same benchmark applies to each historical period. The combined figure adds these two estimates. Transportation, hosting, preparation, sorting, distribution, technology and administration sit outside this calculation.</p>
              <p>{VOLUNTEER_ENGAGEMENT_METHODOLOGY_NOTE}</p>
              <p>These modeled contributions are separate from cash revenue and audited accounting values. Review each funder’s matching rules before citing them as match.</p>
            </details>
          </Section>
        </div>
      </div>
    </article>
    <div className="grant-screen">
      <FloatingAIChat contextType="collections" title="Grant Metrics Assistant" subtitle="Ask about impact metrics and data"
        contextData={{
          currentView: 'grant-metrics',
          filters: {
            yearType,
            selectedYear: year || 'all',
            selectedQuarter: quarter || 'all',
            reportingPeriod: periodLabel,
            asOf,
          },
          summaryStats: {
            totalCollections: selected?.rows,
            totalSandwiches: selected?.total,
            uniqueGroups: selectedParticipation?.organizations,
            currentActiveHostDirectoryRegions: hosts.data ? network.activeHostDirectoryRegions : undefined,
            currentActiveRecipients: recipients.data ? network.active : undefined,
          },
        }}
        getFullContext={() => ({
          rawData: (collectionData ?? []).filter(row => {
            const day = toDayKey(row.collectionDate);
            return day !== null && inReport(day, period, asOf);
          }),
        })}
        suggestedQuestions={['What are our key impact metrics?', 'What do the group participation records show?', 'What metrics can I use for grants?']} />
    </div>
  </div>;
}
