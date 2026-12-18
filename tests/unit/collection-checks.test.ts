import {
  collectionEntryTotal,
  invalidCollectionCount,
  isLikelyDuplicateCollection,
} from '../../shared/collection-checks';
import { insertSandwichCollectionSchema } from '../../shared/schema';

describe('invalidCollectionCount', () => {
  it('flags negative or fractional counts, including inside groups', () => {
    expect(invalidCollectionCount({ individualSandwiches: -3 })).toBe('individualSandwiches');
    expect(invalidCollectionCount({ individualSandwiches: 12.5 })).toBe('individualSandwiches');
    expect(invalidCollectionCount({ group1Count: -1 })).toBe('group1Count');
    expect(invalidCollectionCount({ groupCollections: [{ name: 'A', count: -10 }] })).toBe('groupCollections.count');
  });

  it('accepts zero, blanks and fields that are not being edited', () => {
    expect(invalidCollectionCount({ individualSandwiches: 0, individualPbj: null, group1Count: '' })).toBeNull();
    expect(invalidCollectionCount({ hostName: 'Flowery Branch' })).toBeNull();
    expect(invalidCollectionCount({ groupCollections: [{ name: 'A', count: 40, deli: 40 }] })).toBeNull();
  });
});

describe('insertSandwichCollectionSchema', () => {
  it('refuses a negative individual count', () => {
    const base = { collectionDate: '2026-02-18', hostName: 'Groups' };
    expect(insertSandwichCollectionSchema.safeParse({ ...base, individualSandwiches: -3 }).success).toBe(false);
    expect(insertSandwichCollectionSchema.safeParse({ ...base, individualSandwiches: 125 }).success).toBe(true);
  });
});

describe('isLikelyDuplicateCollection', () => {
  const entry = {
    collectionDate: '2026-05-20',
    hostName: 'Flowery Branch',
    individualSandwiches: 125,
    groupCollections: [],
  };

  it('matches the same host, day and counts (case, spacing and group order ignored)', () => {
    expect(isLikelyDuplicateCollection(entry, { ...entry, hostName: ' flowery branch ' })).toBe(true);
    expect(isLikelyDuplicateCollection(entry, { ...entry, collectionDate: '2026-05-20T00:00:00.000Z' })).toBe(true);
    const groups = { ...entry, individualSandwiches: 0, groupCollections: [{ name: 'Canterbury Court', count: 640 }, { name: 'Oak', count: 10 }] };
    expect(isLikelyDuplicateCollection(groups, { ...groups, groupCollections: [{ name: 'oak', count: 10 }, { name: 'Canterbury Court', count: 640 }] })).toBe(true);
  });

  it('a different day, host or count is a different collection', () => {
    expect(isLikelyDuplicateCollection(entry, { ...entry, collectionDate: '2026-05-27' })).toBe(false);
    expect(isLikelyDuplicateCollection(entry, { ...entry, hostName: 'Alpharetta' })).toBe(false);
    expect(isLikelyDuplicateCollection(entry, { ...entry, individualSandwiches: 126 })).toBe(false);
    expect(isLikelyDuplicateCollection(entry, { ...entry, groupCollections: [{ name: 'Scouts', count: 20 }] })).toBe(false);
  });

  it('never matches when the day or host is blank', () => {
    expect(isLikelyDuplicateCollection({ ...entry, hostName: '' }, { ...entry, hostName: '' })).toBe(false);
    expect(isLikelyDuplicateCollection({ ...entry, collectionDate: '' }, { ...entry, collectionDate: '' })).toBe(false);
  });
});

describe('collectionEntryTotal', () => {
  it('adds individual and group counts', () => {
    expect(collectionEntryTotal({ individualSandwiches: 100, groupCollections: [{ count: 40 }, { count: 2 }] })).toBe(142);
  });
});

describe('isLikelyDuplicateCollection with groups sent as JSON text', () => {
  it('treats a JSON string of groups the same as the array', () => {
    const groups = [{ name: 'Scouts', count: 40 }];
    expect(
      isLikelyDuplicateCollection(
        { collectionDate: '2026-05-20', hostName: 'Flowery Branch', individualSandwiches: 125, groupCollections: JSON.stringify(groups) },
        { collectionDate: '2026-05-20', hostName: 'Flowery Branch', individualSandwiches: 125, groupCollections: groups },
      ),
    ).toBe(true);
  });
});

describe('isLikelyDuplicateCollection with legacy group fields', () => {
  const legacy = { collectionDate: '2026-02-10', hostName: 'Canterbury Court', individualSandwiches: 100, groupCollections: [], group1Count: 40, group2Count: 0 };

  it('matches a legacy row re-entered with the groups list', () => {
    expect(
      isLikelyDuplicateCollection(
        { collectionDate: '2026-02-10', hostName: 'Canterbury Court', individualSandwiches: 100, groupCollections: [{ name: 'Scouts', count: 40 }] },
        legacy,
      ),
    ).toBe(true);
  });

  it('does not match when the legacy group counts differ', () => {
    expect(isLikelyDuplicateCollection({ ...legacy, groupCollections: '[]', group1Count: 55 }, legacy)).toBe(false);
    expect(isLikelyDuplicateCollection({ ...legacy, group1Count: null }, legacy)).toBe(false);
  });

  it('counts legacy groups in the entry total', () => {
    expect(collectionEntryTotal(legacy)).toBe(140);
  });
});
