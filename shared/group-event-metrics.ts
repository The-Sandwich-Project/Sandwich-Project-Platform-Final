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

export function getGroupEventActivity(
  eventRequests: GroupEventRequest[],
  collections: RawCollection[],
): GroupEventActivity[] {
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

  const activity: GroupEventActivity[] = [];
  happeningEvents.forEach((event) => {
    const day = eventDayKey(event);
    const match = pairing.matchesByEventId.get(event.id);
    if (!day || (event.status !== 'completed' && !match)) return;
    activity.push({
      day,
      organization: event.organizationName?.trim() || '',
      sandwiches: match?.actualCount ??
        getReportableSandwichCount(event, { ignoreSuspiciousEstimatedCounts: true }),
      source: match ? 'paired' : 'request',
      completed: event.status === 'completed',
    });
  });

  pairing.standalone.forEach(({ collection, groups }) => {
    const day = toDayKey(collection.collectionDate);
    if (!day) return;
    groups.forEach((group) => {
      if (group.count <= 0) return;
      activity.push({
        day,
        organization: group.name.trim(),
        sandwiches: group.count,
        source: 'collection',
        completed: false,
      });
    });
  });
  return activity;
}

export interface GroupEventActivity {
  day: string;
  organization: string;
  sandwiches: number;
  source: 'paired' | 'request' | 'collection';
  completed: boolean;
}

export function computeGroupEventMetrics(
  eventRequests: GroupEventRequest[],
  collections: RawCollection[],
  period: GroupEventPeriod | null,
): GroupEventMetrics {
  const rows = getGroupEventActivity(eventRequests, collections).filter(({ day }) =>
    !period || (day >= period.startDay && day < period.endDayExclusive)
  );
  const totalSandwiches = rows.reduce((sum, row) => sum + row.sandwiches, 0);
  const eventsWithCollectionCount = rows.filter(row => row.source === 'paired').length;
  const collectionOnlyEvents = rows.filter(row => row.source === 'collection').length;
  const eventRequestEvents = rows.length - collectionOnlyEvents;
  const organizations = new Set(rows.map(row => row.organization).filter(Boolean));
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
