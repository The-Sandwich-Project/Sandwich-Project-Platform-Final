import type { SandwichCollection } from '@shared/schema';

/**
 * One group's line in a collections-log row, as the Event Impact Reports page
 * reads it (GET /api/sandwich-collections/unlinked-groups). The page ties each
 * entry to its event request (stored link, or org name + date) so a group is
 * never counted both as an estimate on the event and as a separate row.
 */
export interface ImpactGroupEntry {
  id: string;
  collectionId: number;
  groupIndex: number;
  /** How many groups the row holds, zero-count ones included. Its event link is per row. */
  groupsInCollection: number;
  eventRequestId: number | null;
  collectionDate: string;
  organizationName: string;
  department: string | null;
  count: number;
  deli: number;
  turkey: number;
  ham: number;
  pbj: number;
  generic: number;
  hostName: string;
}

type CollectionLike = Pick<
  SandwichCollection,
  | 'id'
  | 'collectionDate'
  | 'hostName'
  | 'groupCollections'
  | 'group1Name'
  | 'group1Count'
  | 'group2Name'
  | 'group2Count'
  | 'eventRequestId'
  | 'deletedAt'
>;

const toCount = (value: unknown) => Number(value) || 0;

/**
 * Every group with sandwiches in the collections log, one entry per group.
 * A row that uses the JSONB `groupCollections` column is described by it
 * alone; the legacy group1/group2 columns are read only for rows with no JSONB
 * groups, so stale legacy counts aren't revived when every JSONB group is 0.
 */
export function toImpactGroupEntries(collections: CollectionLike[]): ImpactGroupEntry[] {
  return collections.flatMap((collection) => {
    if (collection.deletedAt) return [];

    const jsonGroups = Array.isArray(collection.groupCollections) ? (collection.groupCollections as any[]) : [];
    // The full group list, before zero-count groups are dropped: its size
    // decides whether the row's single event link can apply to a group
    // without checking names (a row with A = 0 and B = 900 has two groups).
    const allGroups: any[] =
      jsonGroups.length > 0
        ? jsonGroups
        : [
            { name: collection.group1Name, count: collection.group1Count },
            { name: collection.group2Name, count: collection.group2Count },
          ].filter((g) => (g.name && String(g.name).trim()) || toCount(g.count) > 0);

    return allGroups
      .map((group, index) => ({ group, index }))
      .filter(({ group }) => toCount(group?.count) > 0)
      .map(({ group, index }) => ({
        id: `collection-${collection.id}-${index}`,
        collectionId: collection.id,
        groupIndex: index,
        groupsInCollection: allGroups.length,
        eventRequestId: group.eventRequestId ?? collection.eventRequestId ?? null,
        collectionDate: collection.collectionDate,
        organizationName: (group.name && String(group.name).trim()) || collection.hostName,
        department: group.department ?? null,
        count: toCount(group.count),
        deli: toCount(group.deli),
        turkey: toCount(group.turkey),
        ham: toCount(group.ham),
        pbj: toCount(group.pbj),
        generic: toCount(group.generic),
        hostName: collection.hostName,
      }));
  });
}
