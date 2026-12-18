/**
 * Checks on sandwich collection entries, shared by the server and the forms.
 *
 * The collections log is the source of every sandwich total, so two kinds of
 * mistakes matter:
 *   - a negative count, which quietly subtracts from the totals, and
 *   - the same collection logged twice (production had two: one entered twice
 *     37 seconds apart, one 4 days apart), which double-counts it.
 */

/** The 409 response code when a new entry looks like one already logged. */
export const DUPLICATE_COLLECTION_CODE = 'POSSIBLE_DUPLICATE_COLLECTION';

export interface CollectionLike {
  collectionDate?: string | null;
  hostName?: string | null;
  individualSandwiches?: number | null;
  groupCollections?: unknown;
}

const COUNT_FIELDS = [
  'individualSandwiches',
  'individualDeli',
  'individualTurkey',
  'individualHam',
  'individualPbj',
  'individualGeneric',
  'group1Count',
  'group2Count',
] as const;

/**
 * The first count in `data` that is negative or not a whole number, or null if
 * there's none. Only fields that are present are checked, so it works for
 * partial edits too. Blank values are fine.
 */
export function invalidCollectionCount(data: Record<string, unknown>): string | null {
  const bad = (v: unknown) => v !== null && v !== undefined && v !== '' && (typeof v !== 'number' || !Number.isInteger(v) || v < 0);
  for (const field of COUNT_FIELDS) {
    if (field in data && bad(data[field])) return field;
  }
  const groups = data.groupCollections;
  if (Array.isArray(groups)) {
    for (const g of groups) {
      if (g && typeof g === 'object') {
        for (const key of ['count', 'deli', 'turkey', 'ham', 'pbj', 'generic']) {
          if (bad((g as Record<string, unknown>)[key])) return `groupCollections.${key}`;
        }
      }
    }
  }
  return null;
}

/** The date part of a stored collection date ('2026-05-20' or '2026-05-20T...'). */
function dateKey(value: string | null | undefined): string {
  return (value ?? '').trim().slice(0, 10);
}

function groupsKey(groups: unknown): string {
  // Some importers pass the groups as a JSON string.
  if (typeof groups === 'string') {
    try {
      groups = JSON.parse(groups);
    } catch {
      return '';
    }
  }
  if (!Array.isArray(groups)) return '';
  return groups
    .map((g) => {
      const name = typeof g?.name === 'string' ? g.name.trim().toLowerCase() : '';
      const count = Number(g?.count) || 0;
      return `${name}:${count}`;
    })
    .sort()
    .join('|');
}

/**
 * True when two entries are the same collection: same day, same host, same
 * individual count and the same groups with the same counts. Anything left
 * blank on either side makes them different, so this never blocks a real entry
 * with no host or date.
 */
export function isLikelyDuplicateCollection(a: CollectionLike, b: CollectionLike): boolean {
  const dayA = dateKey(a.collectionDate);
  const hostA = (a.hostName ?? '').trim().toLowerCase();
  if (!dayA || !hostA) return false;
  if (dayA !== dateKey(b.collectionDate)) return false;
  if (hostA !== (b.hostName ?? '').trim().toLowerCase()) return false;
  if ((Number(a.individualSandwiches) || 0) !== (Number(b.individualSandwiches) || 0)) return false;
  return groupsKey(a.groupCollections) === groupsKey(b.groupCollections);
}

/** Total sandwiches in one entry: individual plus every group. */
export function collectionEntryTotal(c: CollectionLike): number {
  const groups = Array.isArray(c.groupCollections) ? c.groupCollections : [];
  return (Number(c.individualSandwiches) || 0) + groups.reduce((sum: number, g: any) => sum + (Number(g?.count) || 0), 0);
}
