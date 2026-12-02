import { toImpactGroupEntries } from '../impact-group-entries';

const row = (over: Record<string, any>) => ({
  id: 1,
  collectionDate: '2026-11-15',
  hostName: 'Groups',
  groupCollections: [],
  group1Name: null,
  group1Count: null,
  group2Name: null,
  group2Count: null,
  eventRequestId: null,
  deletedAt: null,
  ...over,
}) as any;

describe('toImpactGroupEntries', () => {
  it('returns one entry per group with its own name, count and types', () => {
    const entries = toImpactGroupEntries([
      row({
        groupCollections: [
          { name: 'Workday', count: 900, deli: 900 },
          { name: 'Etz Chaim', department: 'Youth', count: 300 },
        ],
      }),
    ]);
    expect(entries.map((e) => [e.organizationName, e.count, e.groupIndex, e.groupsInCollection])).toEqual([
      ['Workday', 900, 0, 2],
      ['Etz Chaim', 300, 1, 2],
    ]);
    expect(entries[0].deli).toBe(900);
    expect(entries[1].department).toBe('Youth');
  });

  it('counts zero-count groups when telling the client how many groups the row has', () => {
    const entries = toImpactGroupEntries([
      row({
        eventRequestId: 77,
        groupCollections: [
          { name: 'Group A', count: 0 },
          { name: 'Group B', count: 900 },
        ],
      }),
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ organizationName: 'Group B', groupIndex: 1, groupsInCollection: 2, eventRequestId: 77 });
  });

  it('does not revive legacy counts when the row uses the JSONB column', () => {
    const entries = toImpactGroupEntries([
      row({ groupCollections: [{ name: 'Workday', count: 0 }], group1Name: 'Old', group1Count: 500 }),
    ]);
    expect(entries).toEqual([]);
  });

  it('reads legacy group1/group2 columns for rows without JSONB groups', () => {
    const entries = toImpactGroupEntries([
      row({ group1Name: 'Cooper Holdings', group1Count: 1200, group2Name: 'Spare', group2Count: 0 }),
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ organizationName: 'Cooper Holdings', count: 1200, groupsInCollection: 2 });
  });

  it('skips soft-deleted rows', () => {
    expect(toImpactGroupEntries([row({ deletedAt: new Date(), groupCollections: [{ name: 'X', count: 5 }] })])).toEqual([]);
  });
});
