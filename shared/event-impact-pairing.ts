/**
 * One group event = one count.
 *
 * Reports that combine event requests (estimated sandwich counts) with the
 * collections log (actual counts) must not list the same event twice. This
 * module pairs each collection's group entries with the event request they
 * belong to, so a report can show one row per event:
 *
 *   - the event has a final count (a paired collection) → use only that;
 *   - otherwise → use the event request's estimate;
 *   - collections that pair with nothing stay as their own rows.
 *
 * Pairing order:
 *   1. The real link, `sandwich_collections.event_request_id`. Every
 *      collection linked to the same event is summed (several linked
 *      collections are also reported in `duplicateCollections`).
 *   2. Only for collections with no link: a group entry pairs with an event
 *      request when the group name and the organization name are the same
 *      after normalization (case, punctuation, "&", "The", LLP/Inc/...) AND
 *      the collection date is the event's date AND exactly one such event
 *      exists. Events that already have a linked collection, and cancelled /
 *      declined / non-event requests, are never paired this way. Anything
 *      ambiguous stays unpaired.
 *   3. Group entries still unpaired after step 2 get a date window: same name,
 *      collection logged within NAME_DATE_WINDOW_DAYS of the event (before or
 *      after: drop-offs are often logged a few days late, and event dates are
 *      sometimes off by a day or two). Only into events still without any
 *      paired collection, same status rules. The group goes to the closest such
 *      event; a tie leaves it unpaired. Each event takes at most one group this
 *      way (the closest; a tie leaves both unpaired), since two drop-offs days
 *      apart under one name are more likely two events than one.
 *
 * Pure functions only, shared by the Event Impact Reports page and the
 * server-side impact report / AI chat so they count the same way.
 */

export interface ImpactGroupEntry {
  name: string;
  count: number;
  /** Optional type breakdown from the collection log (not used for pairing). */
  deli?: number;
  turkey?: number;
  ham?: number;
  pbj?: number;
  generic?: number;
}

export interface ImpactCollection {
  collectionId: number;
  /** YYYY-MM-DD (sandwich_collections.collection_date) */
  collectionDate: string | null;
  eventRequestId: number | null;
  hostName?: string | null;
  groups: ImpactGroupEntry[];
}

export interface PairableEvent {
  id: number;
  organizationName?: string | null;
  status?: string | null;
  scheduledEventDate?: unknown;
  desiredEventDate?: unknown;
}

export type PairingMethod = 'link' | 'name_date' | 'name_near_date';

/** How many days apart a collection and its event may be for step 3 pairing. */
export const NAME_DATE_WINDOW_DAYS = 7;

export interface EventCollectionMatch {
  eventRequestId: number;
  matchedBy: PairingMethod;
  /** Sum of the paired group entries: the event's final count. */
  actualCount: number;
  collectionIds: number[];
  /** The group entries counted for this event (for type breakdowns). */
  groups: ImpactGroupEntry[];
}

export interface StandaloneCollection {
  collection: ImpactCollection;
  /** Group entries left after pairing (all of them when nothing paired). */
  groups: ImpactGroupEntry[];
  count: number;
  /** Set when the collection links to an event request that doesn't exist. */
  orphanedEventRequestId: number | null;
}

export interface DuplicateCollectionWarning {
  eventRequestId: number;
  matchedBy: PairingMethod;
  collections: ImpactCollection[];
}

export interface PairingResult {
  matchesByEventId: Map<number, EventCollectionMatch>;
  standalone: StandaloneCollection[];
  duplicateCollections: DuplicateCollectionWarning[];
  orphanedCollections: { eventRequestId: number; collection: ImpactCollection }[];
}

/** Event requests that didn't / won't happen. Never paired by name+date. */
export const NON_HAPPENING_EVENT_STATUSES = ['cancelled', 'declined', 'non_event'];

const TRAILING_SUFFIXES = new Set([
  'llp', 'llc', 'lp', 'pllc', 'pc', 'inc', 'incorporated', 'co', 'corp',
  'corporation', 'company', 'ltd',
]);

/** Normalize an organization / group name for exact comparison. */
export function normalizeOrgNameForMatch(name: string | null | undefined): string {
  if (!name) return '';
  const words = name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words[0] === 'the' && words.length > 1) words.shift();
  while (words.length > 1 && TRAILING_SUFFIXES.has(words[words.length - 1])) {
    words.pop();
  }
  return words.join(' ');
}

/**
 * Calendar day (YYYY-MM-DD) of a date-only value. Event dates are stored as
 * UTC midnight timestamps, so the UTC day is the event's day; never convert
 * them to local time here.
 */
export function toDayKey(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  }
  if (typeof value !== 'string') return null;
  const iso = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const us = value.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (us) return `${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}`;
  return null;
}

function toCount(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Group entries of a raw sandwich_collections row: the group_collections JSONB
 * array, or the legacy group1/group2 columns when that array is empty.
 */
export function getCollectionGroupEntries(collection: {
  groupCollections?: unknown;
  group1Name?: string | null;
  group1Count?: number | null;
  group2Name?: string | null;
  group2Count?: number | null;
}): ImpactGroupEntry[] {
  let raw = collection.groupCollections;
  // Some rows hold the JSONB array as a JSON string.
  if (typeof raw === 'string' && raw.trim() !== '') {
    try {
      raw = JSON.parse(raw);
    } catch {
      raw = [];
    }
  }
  const jsonGroups = Array.isArray(raw) ? raw : [];
  if (jsonGroups.length > 0) {
    return jsonGroups.map((g: any) => {
      const entry: ImpactGroupEntry = {
        name: String(g?.name ?? g?.groupName ?? '').trim(),
        count: toCount(g?.count) || toCount(g?.sandwichCount),
      };
      for (const type of ['deli', 'turkey', 'ham', 'pbj', 'generic'] as const) {
        const qty = toCount(g?.[type]);
        if (qty) entry[type] = qty;
      }
      return entry;
    });
  }
  const legacy: ImpactGroupEntry[] = [];
  if (collection.group1Name || toCount(collection.group1Count)) {
    legacy.push({ name: (collection.group1Name || '').trim(), count: toCount(collection.group1Count) });
  }
  if (collection.group2Name || toCount(collection.group2Count)) {
    legacy.push({ name: (collection.group2Name || '').trim(), count: toCount(collection.group2Count) });
  }
  return legacy;
}

export function sumGroupEntries(groups: ImpactGroupEntry[]): number {
  return groups.reduce((sum, g) => sum + toCount(g.count), 0);
}

/** Convert a raw sandwich_collections row into the pairing input. */
export function toImpactCollection(collection: {
  id: number;
  collectionDate?: string | null;
  eventRequestId?: number | null;
  hostName?: string | null;
  groupCollections?: unknown;
  group1Name?: string | null;
  group1Count?: number | null;
  group2Name?: string | null;
  group2Count?: number | null;
}): ImpactCollection {
  return {
    collectionId: collection.id,
    collectionDate: collection.collectionDate ?? null,
    eventRequestId: collection.eventRequestId ?? null,
    hostName: collection.hostName ?? null,
    groups: getCollectionGroupEntries(collection),
  };
}

export function eventDayKey(event: PairableEvent): string | null {
  return toDayKey(event.scheduledEventDate ?? event.desiredEventDate ?? null);
}

/** Whole days since the epoch for a YYYY-MM-DD key, for day differences. */
function dayKeyToNumber(key: string | null): number | null {
  if (!key) return null;
  const [y, m, d] = key.split('-').map(Number);
  const ms = Date.UTC(y, m - 1, d);
  return Number.isNaN(ms) ? null : Math.round(ms / 86_400_000);
}

/** The single item with the smallest distance, or null when none or a tie. */
function pickUniqueClosest<T extends { distance: number }>(items: T[]): T | null {
  if (items.length === 0) return null;
  const min = Math.min(...items.map((i) => i.distance));
  const closest = items.filter((i) => i.distance === min);
  return closest.length === 1 ? closest[0] : null;
}

export function pairEventsWithCollections(
  events: PairableEvent[],
  collections: ImpactCollection[],
): PairingResult {
  const eventsById = new Map<number, PairableEvent>();
  events.forEach((e) => eventsById.set(e.id, e));

  const matchesByEventId = new Map<number, EventCollectionMatch>();
  const standalone: StandaloneCollection[] = [];
  const duplicateCollections: DuplicateCollectionWarning[] = [];
  const orphanedCollections: PairingResult['orphanedCollections'] = [];

  // 1. Real links.
  const linkedByEventId = new Map<number, ImpactCollection[]>();
  const unlinked: ImpactCollection[] = [];
  collections.forEach((c) => {
    if (c.eventRequestId) {
      const list = linkedByEventId.get(c.eventRequestId) || [];
      list.push(c);
      linkedByEventId.set(c.eventRequestId, list);
    } else {
      unlinked.push(c);
    }
  });

  linkedByEventId.forEach((list, eventRequestId) => {
    if (list.length > 1) {
      duplicateCollections.push({ eventRequestId, matchedBy: 'link', collections: list });
    }
    if (!eventsById.has(eventRequestId)) {
      // Linked to an event request that isn't in the list: keep each one as
      // its own row so its sandwiches aren't lost.
      list.forEach((collection) => {
        orphanedCollections.push({ eventRequestId, collection });
        standalone.push({
          collection,
          groups: collection.groups,
          count: sumGroupEntries(collection.groups),
          orphanedEventRequestId: eventRequestId,
        });
      });
      return;
    }
    matchesByEventId.set(eventRequestId, {
      eventRequestId,
      matchedBy: 'link',
      actualCount: list.reduce((sum, c) => sum + sumGroupEntries(c.groups), 0),
      collectionIds: list.map((c) => c.collectionId),
      groups: list.flatMap((c) => c.groups),
    });
  });

  // 2. Name + same day, only for collections with no link, only into events
  //    without a linked collection, only when exactly one event fits.
  const candidatesByKey = new Map<string, number[]>();
  events.forEach((e) => {
    if (matchesByEventId.has(e.id)) return;
    if (e.status && NON_HAPPENING_EVENT_STATUSES.includes(e.status)) return;
    const day = eventDayKey(e);
    const name = normalizeOrgNameForMatch(e.organizationName);
    if (!day || !name) return;
    const key = `${day}|${name}`;
    const list = candidatesByKey.get(key) || [];
    list.push(e.id);
    candidatesByKey.set(key, list);
  });

  const nameMatched = new Map<number, { count: number; collections: ImpactCollection[]; groups: ImpactGroupEntry[] }>();
  // Groups not paired yet, per collection (in collection order), for step 3.
  const leftovers: { collection: ImpactCollection; groups: ImpactGroupEntry[] }[] = [];
  unlinked.forEach((collection) => {
    const day = toDayKey(collection.collectionDate);
    const remaining: ImpactGroupEntry[] = [];
    collection.groups.forEach((group) => {
      const name = normalizeOrgNameForMatch(group.name);
      const candidates = day && name && group.count > 0 ? candidatesByKey.get(`${day}|${name}`) : undefined;
      if (candidates && candidates.length === 1) {
        const eventId = candidates[0];
        const entry = nameMatched.get(eventId) || { count: 0, collections: [], groups: [] };
        entry.count += group.count;
        entry.collections.push(collection);
        entry.groups.push(group);
        nameMatched.set(eventId, entry);
      } else {
        remaining.push(group);
      }
    });
    leftovers.push({ collection, groups: remaining });
  });

  nameMatched.forEach(({ count, collections: matched, groups }, eventRequestId) => {
    if (matched.length > 1) {
      duplicateCollections.push({ eventRequestId, matchedBy: 'name_date', collections: matched });
    }
    matchesByEventId.set(eventRequestId, {
      eventRequestId,
      matchedBy: 'name_date',
      actualCount: count,
      collectionIds: Array.from(new Set(matched.map((c) => c.collectionId))),
      groups,
    });
  });

  // 3. Name + nearby day, for groups still unpaired, into events still unpaired.
  const windowCandidatesByName = new Map<string, { id: number; dayNumber: number }[]>();
  events.forEach((e) => {
    if (matchesByEventId.has(e.id)) return;
    if (e.status && NON_HAPPENING_EVENT_STATUSES.includes(e.status)) return;
    const dayNumber = dayKeyToNumber(eventDayKey(e));
    const name = normalizeOrgNameForMatch(e.organizationName);
    if (dayNumber === null || !name) return;
    const list = windowCandidatesByName.get(name) || [];
    list.push({ id: e.id, dayNumber });
    windowCandidatesByName.set(name, list);
  });

  // Each group's closest event (unique), then each event's closest group (unique).
  type Proposal = { collection: ImpactCollection; group: ImpactGroupEntry; distance: number };
  const proposalsByEventId = new Map<number, Proposal[]>();
  leftovers.forEach(({ collection, groups }) => {
    const dayNumber = dayKeyToNumber(toDayKey(collection.collectionDate));
    if (dayNumber === null) return;
    groups.forEach((group) => {
      const name = normalizeOrgNameForMatch(group.name);
      const candidates = name && group.count > 0 ? windowCandidatesByName.get(name) : undefined;
      if (!candidates) return;
      const closest = pickUniqueClosest(
        candidates
          .map((c) => ({ id: c.id, distance: Math.abs(c.dayNumber - dayNumber) }))
          .filter((c) => c.distance <= NAME_DATE_WINDOW_DAYS),
      );
      if (!closest) return;
      const list = proposalsByEventId.get(closest.id) || [];
      list.push({ collection, group, distance: closest.distance });
      proposalsByEventId.set(closest.id, list);
    });
  });

  const windowPaired = new Set<ImpactGroupEntry>();
  proposalsByEventId.forEach((proposals, eventRequestId) => {
    const best = pickUniqueClosest(proposals);
    if (!best) return;
    windowPaired.add(best.group);
    matchesByEventId.set(eventRequestId, {
      eventRequestId,
      matchedBy: 'name_near_date',
      actualCount: best.group.count,
      collectionIds: [best.collection.collectionId],
      groups: [best.group],
    });
  });

  leftovers.forEach(({ collection, groups }) => {
    const remaining = groups.filter((g) => !windowPaired.has(g));
    const remainingCount = sumGroupEntries(remaining);
    if (remainingCount > 0) {
      standalone.push({ collection, groups: remaining, count: remainingCount, orphanedEventRequestId: null });
    }
  });

  return { matchesByEventId, standalone, duplicateCollections, orphanedCollections };
}

/**
 * Keep only what belongs to a report period, after pairing across all dates.
 *
 * Pair first, then filter: a collection logged a few days after the period
 * ends still pairs with its event inside the period (the event counts the
 * collection's actual count), and a collection logged inside the period for
 * an event outside it is counted with that event, not as a separate row here.
 * This is what the Event Impact Reports page does; the server reports use it
 * so all three agree at period boundaries.
 *
 * An event belongs to the period by its own date (the caller passes the ids);
 * an unpaired collection belongs by its collection date, `[startDay, endDayExclusive)`.
 */
export function restrictPairingToPeriod(
  result: PairingResult,
  eventIdsInPeriod: Set<number>,
  startDay: string,
  endDayExclusive: string,
): PairingResult {
  const collectionInPeriod = (c: ImpactCollection) => {
    const day = toDayKey(c.collectionDate);
    return day !== null && day >= startDay && day < endDayExclusive;
  };
  const matchesByEventId = new Map<number, EventCollectionMatch>();
  result.matchesByEventId.forEach((match, id) => {
    if (eventIdsInPeriod.has(id)) matchesByEventId.set(id, match);
  });
  return {
    matchesByEventId,
    standalone: result.standalone.filter((s) => collectionInPeriod(s.collection)),
    duplicateCollections: result.duplicateCollections.filter((d) => eventIdsInPeriod.has(d.eventRequestId)),
    orphanedCollections: result.orphanedCollections.filter((o) => collectionInPeriod(o.collection)),
  };
}
