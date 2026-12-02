/**
 * Data preparation for the Event Impact Reports page.
 *
 * The page reports on group events. It combines two sources:
 *   - event requests (what was planned: org, category, status, estimate), and
 *   - group entries in the collections log (what was actually collected).
 *
 * The collections log is the source of truth for sandwich counts, so when a
 * group entry belongs to an event request, the event's count comes from the
 * log and the entry is NOT reported again as its own row. Most group entries
 * were typed into the collections log without an event link, so they are
 * matched to an event request by organization name and date. Only entries
 * that match no event request become their own "collection only" row.
 *
 * Kept free of React so it can be unit tested.
 */
import { getReportableSandwichCount } from '@shared/sandwich-count-utils';
import { getEffectiveEventDate } from '@shared/event-validation-utils';
import { parseEventDate } from './date-utils';

// ---------------------------------------------------------------------------
// Date ranges
// ---------------------------------------------------------------------------

/**
 * Start and end (inclusive, local time) of a time preset. Weeks run Sunday to
 * Saturday. Every date is built fresh from (year, month, day) so a range never
 * inherits the day-of-month of `now` (setting day 35 on a December date is how
 * "This Week" used to run to Jan 4).
 */
export function getImpactDateRange(preset: string, now: Date = new Date()): { start: Date; end: Date } {
  const y = now.getFullYear();
  const m = now.getMonth();
  const d = now.getDate();
  const startOfDay = (year: number, month: number, day: number) => new Date(year, month, day, 0, 0, 0, 0);
  const endOfDay = (year: number, month: number, day: number) => new Date(year, month, day, 23, 59, 59, 999);

  switch (preset) {
    case 'this-week':
    case 'last-week': {
      const offset = preset === 'last-week' ? 7 : 0;
      const sunday = d - now.getDay() - offset;
      return { start: startOfDay(y, m, sunday), end: endOfDay(y, m, sunday + 6) };
    }
    case 'this-month':
      return { start: startOfDay(y, m, 1), end: endOfDay(y, m + 1, 0) };
    case 'last-month':
      return { start: startOfDay(y, m - 1, 1), end: endOfDay(y, m, 0) };
    case 'this-quarter': {
      const q = Math.floor(m / 3) * 3;
      return { start: startOfDay(y, q, 1), end: endOfDay(y, q + 3, 0) };
    }
    case 'last-quarter': {
      const q = Math.floor(m / 3) * 3 - 3; // -3 rolls back into last year
      return { start: startOfDay(y, q, 1), end: endOfDay(y, q + 3, 0) };
    }
    case 'this-year':
      return { start: startOfDay(y, 0, 1), end: endOfDay(y, 11, 31) };
    case 'last-year':
      return { start: startOfDay(y - 1, 0, 1), end: endOfDay(y - 1, 11, 31) };
    case 'all-time':
      return { start: startOfDay(2000, 0, 1), end: endOfDay(2100, 11, 31) };
    default:
      return { start: startOfDay(y, m - 1, d), end: endOfDay(y, m, d) };
  }
}

// ---------------------------------------------------------------------------
// Organization names
// ---------------------------------------------------------------------------

const NAME_NOISE_WORDS = new Set(['the', 'inc', 'llc', 'llp', 'ltd', 'co', 'corp', 'corporation', 'company', 'pc']);

/** Lowercase, "&" → "and", punctuation and corporate suffixes dropped. */
export function normalizeOrgName(name: string | null | undefined): string {
  if (!name) return '';
  return name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((w) => w && !NAME_NOISE_WORDS.has(w))
    .join(' ');
}

/**
 * Same organization? Exact after normalizing, or one name is a whole-word run
 * inside the other ("Etz Chaim" / "Congregation Etz Chaim",
 * "Workday" / "Workday Atlanta Office"). Very short names only match exactly.
 */
export function orgNamesMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const na = normalizeOrgName(a);
  const nb = normalizeOrgName(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const [short, long] = na.length <= nb.length ? [na, nb] : [nb, na];
  if (short.length < 4) return false;
  return ` ${long} `.includes(` ${short} `);
}

/**
 * Test or placeholder rows ("Test", "Test Event", "asdf", "TBD", "Sample Org").
 * Deliberately narrow: whole words only, so "Contest Hall" or
 * "Testament Church" are kept.
 */
export function isPlaceholderOrgName(name: string | null | undefined): boolean {
  if (!name) return false;
  const n = name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!n) return false;
  if (/^(test|testing|sample|demo|placeholder|dummy|fake|asdf\w*|qwerty|tbd|tba|n a|na|none|null|undefined|x+|abc|foo|bar)$/.test(n)) {
    return true;
  }
  return /(^|\s)(test|testing|dummy|placeholder)(\s|$)/.test(n);
}

// ---------------------------------------------------------------------------
// Addresses → region
// ---------------------------------------------------------------------------

const STATE_ZIP = /\b([A-Z]{2}|georgia)\b\.?\s*(\d{5}(-\d{4})?)?\s*$/i;
const ZIP_ONLY = /^\d{5}(-\d{4})?$/;
const COUNTRY = /^(usa|us|united states( of america)?)$/i;
const STREETISH = /^\d|\b(st|street|rd|road|ave|avenue|blvd|boulevard|dr|drive|ln|lane|way|pkwy|parkway|hwy|highway|ct|court|cir|circle|pl|place|suite|ste|ne|nw|se|sw)\b\.?$/i;

function titleCase(s: string): string {
  return s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

/**
 * City from a free-text address, or 'Unknown'. Handles
 * "123 Main St, Atlanta, GA 30301", "123 Main St, Atlanta GA 30301",
 * "Atlanta, GA" and "Decatur". Never returns a street line.
 */
export function extractRegion(address: string | null | undefined): string {
  if (!address) return 'Unknown';
  const parts = address
    .split(/[,\n]/)
    .map((p) => p.trim())
    .filter((p) => p && !COUNTRY.test(p) && !ZIP_ONLY.test(p));

  // Walk from the end: the city is the last part that isn't a state/zip or a street line.
  for (let i = parts.length - 1; i >= 0; i--) {
    let part = parts[i];
    const stateMatch = part.match(STATE_ZIP);
    if (stateMatch) {
      part = part.slice(0, stateMatch.index).trim();
      if (!part) continue; // the part was only "GA 30301"
    }
    part = part.replace(/\d+/g, '').trim();
    if (part.length < 2) continue;
    if (STREETISH.test(parts[i]) && i < parts.length - 1) continue;
    if (/^\d/.test(parts[i])) continue; // "123 Main St"
    return titleCase(part);
  }
  return 'Unknown';
}

// ---------------------------------------------------------------------------
// Merging event requests with collection-log group entries
// ---------------------------------------------------------------------------

/** One group's line in a collections-log row (from /api/sandwich-collections/unlinked-groups). */
export interface GroupCollectionEntry {
  id: string;
  collectionId: number;
  groupIndex?: number;
  /** How many groups the collections-log row holds (its event link is per row, not per group). */
  groupsInCollection?: number;
  eventRequestId?: number | null;
  collectionDate: string;
  organizationName: string;
  department?: string | null;
  count: number;
  deli?: number;
  turkey?: number;
  ham?: number;
  pbj?: number;
  generic?: number;
  hostName?: string | null;
}

export type SandwichTypeTotals = { deli: number; turkey: number; ham: number; pbj: number; generic: number };

export type SandwichCountSource = 'collection' | 'event_actual' | 'estimate' | 'none';

export const EXCLUDED_REPORT_STATUSES = ['cancelled', 'declined', 'non_event'];

/** How far apart (days) an event and an unlinked collection entry can be and still be matched. */
export const MATCH_WINDOW_DAYS = 7;

function dayNumber(value: string | Date | null | undefined): number | null {
  const d = parseEventDate(value as any);
  if (!d) return null;
  return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000);
}

/**
 * Can a collection entry for department `b` belong to an event for department
 * `a`? Yes when either side names no department (most entries don't), or the
 * names match; no when both are named and differ.
 */
export function departmentsCompatible(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!normalizeOrgName(a) || !normalizeOrgName(b)) return true;
  return orgNamesMatch(a, b);
}

function compareRank(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

function emptyTypes(): SandwichTypeTotals {
  return { deli: 0, turkey: 0, ham: 0, pbj: 0, generic: 0 };
}

function addEntryTypes(totals: SandwichTypeTotals, e: GroupCollectionEntry) {
  totals.deli += e.deli || 0;
  totals.turkey += e.turkey || 0;
  totals.ham += e.ham || 0;
  totals.pbj += e.pbj || 0;
  totals.generic += e.generic || 0;
}

function addEventTypes(totals: SandwichTypeTotals, event: any) {
  const list = event?.actualSandwichTypes;
  if (!Array.isArray(list)) return;
  list.forEach((st: { type?: string; quantity?: number }) => {
    const type = (st?.type || '').toLowerCase();
    const qty = Number(st?.quantity) || 0;
    if (type.includes('deli')) totals.deli += qty;
    else if (type.includes('turkey')) totals.turkey += qty;
    else if (type.includes('ham')) totals.ham += qty;
    else if (type.includes('pbj') || type.includes('peanut')) totals.pbj += qty;
    else totals.generic += qty;
  });
}

export interface ImpactReportRow {
  [key: string]: any;
  id: number | string;
  organizationName: string | null;
  organizationCategory: string | null;
  status: string;
  /** Calendar date this row is reported on (date-only field, as the API sends it). */
  reportDate: string | Date | null;
  /** Sandwiches counted for this row. */
  sandwiches: number;
  sandwichSource: SandwichCountSource;
  /** The event request's estimate, for reference (never added to `sandwiches` when a count exists). */
  estimatedSandwiches: number;
  sandwichTypes: SandwichTypeTotals;
  /** Collection-log entries counted in this row. */
  collectionEntries: GroupCollectionEntry[];
  isFromCollection: boolean;
  /** For event rows: how the collection entries were tied to it. */
  collectionMatch?: 'linked' | 'matched';
}

export interface MergeResult {
  rows: ImpactReportRow[];
  /** Collection entries tied to an event by name + date (no event link stored). */
  matchedByName: Array<{ entry: GroupCollectionEntry; eventId: number }>;
  /** Collection entries whose stored event link points at a deleted event. */
  orphaned: GroupCollectionEntry[];
  /** Events that have more than one collection entry counted. */
  multipleEntries: Array<{ eventId: number; entries: GroupCollectionEntry[] }>;
}

/**
 * Combine event requests with collection-log group entries without counting
 * any group twice. Rows are not date- or status-filtered here.
 */
export function mergeEventsWithCollections(eventRequests: any[], entries: GroupCollectionEntry[]): MergeResult {
  const events = Array.isArray(eventRequests) ? eventRequests : [];
  const eventsById = new Map<number, any>();
  events.forEach((e) => eventsById.set(e.id, e));

  const entriesByEvent = new Map<number, GroupCollectionEntry[]>();
  const matchTypeByEvent = new Map<number, 'linked' | 'matched'>();
  const attach = (eventId: number, entry: GroupCollectionEntry, how: 'linked' | 'matched') => {
    const list = entriesByEvent.get(eventId) || [];
    list.push(entry);
    entriesByEvent.set(eventId, list);
    if (how === 'linked' || !matchTypeByEvent.has(eventId)) matchTypeByEvent.set(eventId, how);
  };

  // Candidate events for name matching, with their day number. Placeholder
  // (test) events are never matched, so a real collection can't vanish into one.
  const candidates = events
    .filter((e) => !EXCLUDED_REPORT_STATUSES.includes(e.status) && !isPlaceholderOrgName(e.organizationName))
    .map((e) => ({ event: e, day: dayNumber(getEffectiveEventDate(e)) }))
    .filter((c) => c.day !== null) as Array<{ event: any; day: number }>;

  const standalone: GroupCollectionEntry[] = [];
  const orphaned: GroupCollectionEntry[] = [];
  const matchedByName: MergeResult['matchedByName'] = [];

  // Pass 1: placeholders and stored event links. Done for every entry before
  // any name/date matching, so events that already have their own linked
  // entry are known to be taken when automatic matches are ranked.
  const toMatch: GroupCollectionEntry[] = [];
  (Array.isArray(entries) ? entries : []).forEach((entry) => {
    if (!entry || !(Number(entry.count) > 0)) return;

    // A test/placeholder entry ("Test Workday") stays its own row so the page
    // leaves it out, instead of being matched onto a real event.
    if (isPlaceholderOrgName(entry.organizationName)) {
      standalone.push(entry);
      return;
    }

    if (entry.eventRequestId) {
      const linked = eventsById.get(entry.eventRequestId);
      if (!linked) {
        orphaned.push(entry);
      } else if (
        (entry.groupsInCollection ?? 1) <= 1 ||
        (orgNamesMatch(linked.organizationName, entry.organizationName) &&
          departmentsCompatible(linked.department, entry.department))
      ) {
        // The row's event link covers this group. When a row holds several
        // groups, only the group named like the linked event (and from a
        // compatible department) uses the link; the others are matched by
        // name below like any unlinked entry.
        attach(entry.eventRequestId, entry, 'linked');
        return;
      }
    }
    toMatch.push(entry);
  });

  // Pass 2: entries without a usable link, matched by org name + date.
  toMatch.forEach((entry) => {
    const entryDay = dayNumber(entry.collectionDate);
    // Best candidate: closest date, then same department named on both, then
    // an event with no collection attached yet, then completed over not.
    let best: { event: any; rank: number[] } | null = null;
    if (entryDay !== null) {
      for (const c of candidates) {
        const distance = Math.abs(c.day - entryDay);
        if (distance > MATCH_WINDOW_DAYS) continue;
        if (!orgNamesMatch(c.event.organizationName, entry.organizationName)) continue;
        if (!departmentsCompatible(c.event.department, entry.department)) continue;
        const rank = [
          distance,
          c.event.department && entry.department ? 0 : 1,
          entriesByEvent.has(c.event.id) ? 1 : 0,
          c.event.status === 'completed' ? 0 : 1,
        ];
        if (!best || compareRank(rank, best.rank) < 0) best = { event: c.event, rank };
      }
    }
    if (best) {
      attach(best.event.id, entry, 'matched');
      matchedByName.push({ entry, eventId: best.event.id });
    } else {
      standalone.push(entry);
    }
  });

  // Category lookup for collection-only rows: the most recent event request with the same org.
  const categoryForName = (name: string): string | null => {
    let found: { category: string; day: number } | null = null;
    for (const e of events) {
      if (!e.organizationCategory || !orgNamesMatch(e.organizationName, name)) continue;
      const day = dayNumber(getEffectiveEventDate(e)) ?? 0;
      if (!found || day > found.day) found = { category: e.organizationCategory, day };
    }
    return found?.category ?? null;
  };

  const multipleEntries: MergeResult['multipleEntries'] = [];

  const eventRows: ImpactReportRow[] = events.map((event) => {
    const attached = entriesByEvent.get(event.id) || [];
    const estimated = getReportableSandwichCount(
      {
        estimatedSandwichCount: event.estimatedSandwichCount,
        estimatedSandwichCountMin: event.estimatedSandwichCountMin,
        estimatedSandwichCountMax: event.estimatedSandwichCountMax,
      },
      { ignoreSuspiciousEstimatedCounts: true },
    );
    const eventActual = Number(event.actualSandwichCount) > 0 ? Number(event.actualSandwichCount) : 0;
    const types = emptyTypes();

    let sandwiches: number;
    let source: SandwichCountSource;
    if (attached.length > 0) {
      sandwiches = attached.reduce((sum, e) => sum + (Number(e.count) || 0), 0);
      source = 'collection';
      attached.forEach((e) => addEntryTypes(types, e));
      // Entries logged with a count only: keep the event's own type breakdown
      if (Object.values(types).every((v) => v === 0)) addEventTypes(types, event);
      if (attached.length > 1) multipleEntries.push({ eventId: event.id, entries: attached });
    } else if (eventActual > 0) {
      sandwiches = eventActual;
      source = 'event_actual';
      addEventTypes(types, event);
    } else if (estimated > 0) {
      sandwiches = estimated;
      source = 'estimate';
    } else {
      sandwiches = 0;
      source = 'none';
    }

    return {
      ...event,
      reportDate: getEffectiveEventDate(event),
      sandwiches,
      sandwichSource: source,
      estimatedSandwiches: estimated,
      sandwichTypes: types,
      collectionEntries: attached,
      isFromCollection: false,
      collectionMatch: attached.length > 0 ? matchTypeByEvent.get(event.id) : undefined,
      hasCollectionData: attached.length > 0,
    };
  });

  const collectionRows: ImpactReportRow[] = standalone.map((entry) => {
    const types = emptyTypes();
    addEntryTypes(types, entry);
    return {
      id: entry.id,
      collectionId: entry.collectionId,
      organizationName: entry.organizationName || entry.hostName || null,
      department: entry.department ?? null,
      organizationCategory: categoryForName(entry.organizationName),
      status: 'completed',
      reportDate: entry.collectionDate,
      scheduledEventDate: entry.collectionDate,
      collectionDate: entry.collectionDate,
      sandwiches: Number(entry.count) || 0,
      sandwichSource: 'collection',
      estimatedSandwiches: 0,
      actualSandwichCount: Number(entry.count) || 0,
      sandwichTypes: types,
      collectionEntries: [entry],
      isFromCollection: true,
      isOrphaned: orphaned.includes(entry),
      hostName: entry.hostName ?? null,
    };
  });

  return { rows: [...eventRows, ...collectionRows], matchedByName, orphaned, multipleEntries };
}

/** True when the row's report date falls inside [start, end]. Uses the calendar day, not UTC midnight. */
export function isRowInRange(row: { reportDate: string | Date | null }, start: Date, end: Date): boolean {
  const d = parseEventDate(row.reportDate as any);
  if (!d) return false;
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12);
  const s = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 0);
  const e = new Date(end.getFullYear(), end.getMonth(), end.getDate(), 23, 59, 59, 999);
  return day >= s && day <= e;
}
