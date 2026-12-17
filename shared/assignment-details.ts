/**
 * Keeps an event's assignment id lists and their details maps naming the same
 * people. The arrays and maps both stay (see docs/event-assignments.md); this
 * only makes every write leave them consistent.
 *
 * Screens read the details maps (driverDetails / speakerDetails /
 * volunteerDetails) as the source of truth whenever one exists
 * (client/src/lib/assignment-utils.ts, shared/driver-coverage.ts), and fall
 * back to the assigned*Ids arrays only when the map is missing. Several writers
 * change only the array (Volunteer Hub approvals, role changes and removals;
 * any PATCH that sends just the array), so a person could be on the list but
 * hidden on the event card, or removed but still shown. Production on
 * 2026-12-16: 19 events have a speaker in the list who is missing from the map.
 *
 * The rule, applied when an array changes and its map is not sent with it:
 *  - someone added to the array gets an entry in the map ({} if new);
 *  - someone removed from the array loses their entry, unless they're on the
 *    tentative list (tentative people keep their notes in the same map, as the
 *    client's rebuildDetailsForSelection does);
 *  - a missing map stays missing (readers then use the array, which is right).
 * Nothing else changes: tentative lists, the van driver and counts are left as
 * they are, and entries for people the change didn't touch are kept.
 */

export type AssignmentRole = 'driver' | 'speaker' | 'volunteer';

export const ASSIGNMENT_FIELDS = {
  driver: { ids: 'assignedDriverIds', tentative: 'tentativeDriverIds', details: 'driverDetails' },
  speaker: { ids: 'assignedSpeakerIds', tentative: 'tentativeSpeakerIds', details: 'speakerDetails' },
  volunteer: { ids: 'assignedVolunteerIds', tentative: 'tentativeVolunteerIds', details: 'volunteerDetails' },
} as const;

export const ASSIGNMENT_ROLES = Object.keys(ASSIGNMENT_FIELDS) as AssignmentRole[];

type IdsField = (typeof ASSIGNMENT_FIELDS)[AssignmentRole]['ids'];
type DetailsField = (typeof ASSIGNMENT_FIELDS)[AssignmentRole]['details'];

/** Reads an id list stored as a JS array or a Postgres array string ("{a,b}"). */
function readIds(value: unknown): string[] {
  if (!value) return [];
  if (Array.isArray(value)) return value.filter((v) => v !== null && v !== undefined).map(String);
  if (typeof value !== 'string') return [];
  const cleaned = value.replace(/^{|}$/g, '');
  if (!cleaned) return [];
  return (cleaned.match(/"[^"]*"|[^",]+/g) || []).map((s) => s.replace(/"/g, '').trim()).filter(Boolean);
}

/** A details map as an object, or null when there isn't a usable one. */
export function parseDetailsMap(details: unknown): Record<string, unknown> | null {
  let value = details;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/**
 * Removes blank ids and exact repeats from a list being saved. Doesn't trim:
 * a stored id with spaces may be a details key as-is. Returns the input when
 * nothing changes (so callers can tell).
 */
export function cleanIdList<T>(ids: T): T {
  if (!Array.isArray(ids)) return ids;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    if (id === null || id === undefined) continue;
    const s = String(id);
    if (!s.trim() || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return (out.length === ids.length ? ids : out) as T;
}

/**
 * The details map after an id list changed from `beforeIds` to `afterIds`, or
 * undefined when the map needs no change (or there is no map).
 */
export function detailsAfterIdChange(
  details: unknown,
  beforeIds: unknown,
  afterIds: unknown,
  tentativeIds: unknown
): Record<string, unknown> | undefined {
  const map = parseDetailsMap(details);
  if (!map) return undefined;
  const before = new Set(readIds(beforeIds));
  const after = new Set(readIds(afterIds));
  const tentative = new Set(readIds(tentativeIds));

  const next: Record<string, unknown> = { ...map };
  let changed = false;
  for (const id of Array.from(after)) {
    if (!before.has(id) && !(id in next)) {
      next[id] = {};
      changed = true;
    }
  }
  for (const id of Array.from(before)) {
    if (!after.has(id) && !tentative.has(id) && id in next) {
      delete next[id];
      changed = true;
    }
  }
  return changed ? next : undefined;
}

/**
 * For a write that sets some assigned*Ids arrays: the details maps to write
 * with it so they keep matching. Skips any role whose map the write already
 * sets. `event` is the row as it was before the write.
 */
export function detailsPatchForIdChanges(
  event: Partial<Record<string, unknown>> | null | undefined,
  updates: Partial<Record<string, unknown>>
): Partial<Record<DetailsField, Record<string, unknown>>> {
  const out: Partial<Record<DetailsField, Record<string, unknown>>> = {};
  if (!event) return out;
  for (const role of ASSIGNMENT_ROLES) {
    const f = ASSIGNMENT_FIELDS[role];
    if (updates[f.ids] === undefined || updates[f.details] !== undefined) continue;
    const tentative = updates[f.tentative] !== undefined ? updates[f.tentative] : event[f.tentative];
    const next = detailsAfterIdChange(event[f.details], event[f.ids], updates[f.ids], tentative);
    if (next) out[f.details] = next;
  }
  return out;
}

/** True when a write sets any assigned*Ids array without its details map. */
export function touchesAssignmentIdsOnly(updates: Partial<Record<string, unknown>>): boolean {
  return ASSIGNMENT_ROLES.some((role) => {
    const f = ASSIGNMENT_FIELDS[role];
    return updates[f.ids] !== undefined && updates[f.details] === undefined;
  });
}

export type { IdsField, DetailsField };
