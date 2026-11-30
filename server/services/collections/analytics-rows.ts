import type { SandwichCollection } from '@shared/schema';

/**
 * The fields of a sandwich collection that the Analytics tabs read: dates,
 * hosts, individual counts (with the type breakdown) and the group entries
 * (new JSON column plus the legacy group1/group2 columns, which old rows still
 * use). Everything else on the row (who entered it, when, audit and
 * soft-delete fields, the event link) is dropped.
 */
export type AnalyticsCollectionRow = Pick<
  SandwichCollection,
  | 'id'
  | 'collectionDate'
  | 'hostName'
  | 'individualSandwiches'
  | 'individualDeli'
  | 'individualTurkey'
  | 'individualHam'
  | 'individualPbj'
  | 'individualGeneric'
  | 'group1Name'
  | 'group1Count'
  | 'group2Name'
  | 'group2Count'
  | 'groupCollections'
>;

export function toAnalyticsRow(c: SandwichCollection): AnalyticsCollectionRow {
  return {
    id: c.id,
    collectionDate: c.collectionDate,
    hostName: c.hostName,
    individualSandwiches: c.individualSandwiches,
    individualDeli: c.individualDeli,
    individualTurkey: c.individualTurkey,
    individualHam: c.individualHam,
    individualPbj: c.individualPbj,
    individualGeneric: c.individualGeneric,
    group1Name: c.group1Name,
    group1Count: c.group1Count,
    group2Name: c.group2Name,
    group2Count: c.group2Count,
    groupCollections: c.groupCollections,
  };
}
