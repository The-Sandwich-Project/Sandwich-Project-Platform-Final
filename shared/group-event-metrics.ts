/**
 * Group-event totals for Grant Metrics ("Completed group events",
 * "Unique organizations", "Sandwiches from Group Events", "Average Event
 * Output"), counted one event = one count with the same pairing as the Event
 * Impact Reports page (shared/event-impact-pairing.ts):
 *
 *   - an event request paired with a group collection counts once, with the
 *     collection's actual count (never its estimate as well);
 *   - an event request with no paired collection counts its own count
 *     (actual if recorded on the request, else the estimate);
 *   - group entries in collections that pair with no event request count as
 *     their own events, one per group, with that group's count.
 *
 * Every event counted is also in the event total, so the average divides like
 * by like.
 */

import {
  NON_HAPPENING_EVENT_STATUSES,
  eventDayKey,
  pairEventsWithCollections,
  sumGroupEntries,
  toDayKey,
  toImpactCollection,
  type PairableEvent,
} from './event-impact-pairing';
import { getReportableSandwichCount, type SandwichCountFields } from './sandwich-count-utils';

export interface GroupEventPeriod {
  /** First day included, YYYY-MM-DD. */
  startDay: string;
  /** First day after the period, YYYY-MM-DD. */
  endDayExclusive: string;
}

export interface GroupEventMetrics {
  totalEvents: number;
  totalSandwiches: number;
  uniqueOrganizations: number;
  avgSandwichesPerEvent: number;
  /** Event requests counted (paired or not). */
  eventRequestEvents: number;
  /** Of those, how many use a collection's actual count. */
  eventsWithCollectionCount: number;
  /** Groups from collections that matched no event request. */
  collectionOnlyEvents: number;
}

type GroupEventRequest = PairableEvent & SandwichCountFields & { organizationName?: string | null };

type RawCollection = Parameters<typeof toImpactCollection>[0];

/** Calendar or fiscal (July–June, named by the year it starts) year as a day range. */
export function yearPeriod(year: number, yearType: 'fiscal' | 'calendar'): GroupEventPeriod {
  return yearType === 'fiscal'
    ? { startDay: `${year}-07-01`, endDayExclusive: `${year + 1}-07-01` }
    : { startDay: `${year}-01-01`, endDayExclusive: `${year + 1}-01-01` };
}

export function computeGroupEventMetrics(
  eventRequests: GroupEventRequest[],
  collections: RawCollection[],
  period: GroupEventPeriod | null,
): GroupEventMetrics {
  const inPeriod = (day: string | null) =>
    day !== null && (!period || (day >= period.startDay && day < period.endDayExclusive));

  // Pair across all dates, then keep what falls in the period, so a drop-off
  // logged just after the period still replaces its event's estimate.
  const groupCollections = collections
    .map((c) => toImpactCollection(c))
    .filter((c) => sumGroupEntries(c.groups) > 0);
  // Requests that didn't happen are left out before pairing, so a collection
  // linked to one isn't claimed by it and lost: it stays as its own row.
  const happeningEvents = eventRequests.filter(
    (e) => !(e.status && NON_HAPPENING_EVENT_STATUSES.includes(e.status)),
  );
  const pairing = pairEventsWithCollections(happeningEvents, groupCollections);

  let totalSandwiches = 0;
  let eventRequestEvents = 0;
  let eventsWithCollectionCount = 0;
  let collectionOnlyEvents = 0;
  const organizations = new Set<string>();

  happeningEvents.forEach((e) => {
    if (!inPeriod(eventDayKey(e))) return;
    const match = pairing.matchesByEventId.get(e.id);
    // Completed events, plus any event whose drop-off is in the collections
    // log (it happened even if its status hasn't been moved to completed).
    if (e.status !== 'completed' && !match) return;
    eventRequestEvents++;
    if (match) eventsWithCollectionCount++;
    totalSandwiches += match
      ? match.actualCount
      : getReportableSandwichCount(e, { ignoreSuspiciousEstimatedCounts: true });
    const name = e.organizationName?.trim();
    if (name) organizations.add(name);
  });

  pairing.standalone.forEach((s) => {
    if (!inPeriod(toDayKey(s.collection.collectionDate))) return;
    s.groups.forEach((g) => {
      if (g.count <= 0) return;
      collectionOnlyEvents++;
      totalSandwiches += g.count;
      const name = g.name.trim();
      if (name) organizations.add(name);
    });
  });

  const totalEvents = eventRequestEvents + collectionOnlyEvents;
  return {
    totalEvents,
    totalSandwiches,
    uniqueOrganizations: organizations.size,
    avgSandwichesPerEvent: totalEvents > 0 ? Math.round(totalSandwiches / totalEvents) : 0,
    eventRequestEvents,
    eventsWithCollectionCount,
    collectionOnlyEvents,
  };
}
